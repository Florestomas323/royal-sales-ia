import { getAdminDb } from "@/lib/firebase/admin"
import { sendEmail } from "@/lib/email/send"
import {
  STATS_COLLECTION, assetsCol, readStats, refreshJob, removeAssetDoc, statsRef,
} from "./assets"
import {
  CANCELLED_PURGE_DAYS, daysLeft, dueNotice, isCancelledWorkspace, purgeIsDue, workspacePrefix,
} from "./policy"
import { deletePrivate, listPrivateUrls } from "./storage"
import type { ContentAssetDoc } from "./types"

/**
 * Daily cleanup and notices — SERVER ONLY, run by the Vercel Cron in
 * vercel.json through /api/cron/content-assets.
 *
 * Per workspace known to `contentAssetStats`:
 *  1. Cancelled (suspended or deleted) workspace: the first run records
 *     `cancelledSince`; after 30 days every blob under its prefix and every
 *     asset document is deleted. A reactivated workspace clears the mark.
 *  2. Jobs still processing are advanced (or failed + refunded on timeout).
 *  3. Temporary references past `deleteAfter`, and generated images past
 *     `expiresAt` that are not favorites, are deleted (blob + document). The
 *     native Blob TTL normally got there first; this keeps Firestore in step
 *     and is the backstop if a TTL change ever failed.
 *  4. Generated images crossing 7, 3 or 1 days left produce ONE digest email
 *     per workspace to its Distribuidores and Asistentes (best effort; the
 *     app shows the same warning in Content Lab regardless).
 *
 * Every step is idempotent, so a re-run or an overlapping run is harmless.
 */

const MAX_JOBS_PER_WORKSPACE = 20
const FAILED_KEEP_MS = 30 * 24 * 60 * 60 * 1000

export interface CleanupReport {
  workspaces: number
  jobsRefreshed: number
  expiredDeleted: number
  referencesDeleted: number
  noticesSent: number
  markedCancelled: number
  purgedWorkspaces: number
  errors: number
}

export async function runDailyCleanup(opts: { appUrl: string }, now = new Date()): Promise<CleanupReport> {
  const db = getAdminDb()
  const report: CleanupReport = {
    workspaces: 0, jobsRefreshed: 0, expiredDeleted: 0, referencesDeleted: 0,
    noticesSent: 0, markedCancelled: 0, purgedWorkspaces: 0, errors: 0,
  }
  const statsSnap = await db.collection(STATS_COLLECTION).limit(2000).get()

  for (const s of statsSnap.docs) {
    const workspaceId = s.id
    report.workspaces += 1
    try {
      const stats = readStats(s.data(), workspaceId, now)
      const wsSnap = await db.collection("workspaces").doc(workspaceId).get()
      const cancelled = isCancelledWorkspace({ exists: wsSnap.exists, status: wsSnap.exists ? wsSnap.data()?.status : undefined })

      if (cancelled) {
        if (!stats.cancelledSince) {
          await statsRef(db, workspaceId).set({ ...stats, cancelledSince: now.toISOString() })
          report.markedCancelled += 1
        } else if (purgeIsDue(stats.cancelledSince, now)) {
          await purgeWorkspace(workspaceId)
          report.purgedWorkspaces += 1
        }
        continue
      }
      if (stats.cancelledSince) {
        await statsRef(db, workspaceId).set({ ...stats, cancelledSince: null })
      }

      const assets = await assetsCol(db, workspaceId).orderBy("createdAt", "asc").limit(2000).get()
      const notices: { prompt: string; days: number }[] = []
      let jobs = 0

      for (const a of assets.docs) {
        const doc = a.data() as ContentAssetDoc
        if (doc.workspaceId !== workspaceId) continue

        if (doc.status === "processing") {
          if (jobs < MAX_JOBS_PER_WORKSPACE) {
            jobs += 1
            // No resends from the cron (a 45 s call per job would not fit);
            // a submit past its retry window is failed and refunded here.
            await refreshJob(workspaceId, a.id, now, { resubmit: false })
            report.jobsRefreshed += 1
          }
          continue
        }

        if (doc.kind === "reference") {
          const due = (doc.deleteAfter && Date.parse(doc.deleteAfter) <= now.getTime())
            || (doc.expiresAt && Date.parse(doc.expiresAt) <= now.getTime())
          if (due) {
            if (doc.blobUrl) await deletePrivate([doc.blobUrl]).catch(() => undefined)
            await removeAssetDoc(workspaceId, a.id, now)
            report.referencesDeleted += 1
          }
          continue
        }

        if (doc.kind !== "generated") continue

        if (doc.status === "failed") {
          if (now.getTime() - Date.parse(doc.createdAt) > FAILED_KEEP_MS) await removeAssetDoc(workspaceId, a.id, now)
          continue
        }
        if (doc.favorite || !doc.expiresAt) continue

        if (Date.parse(doc.expiresAt) <= now.getTime()) {
          if (doc.blobUrl) await deletePrivate([doc.blobUrl]).catch(() => undefined)
          await removeAssetDoc(workspaceId, a.id, now)
          report.expiredDeleted += 1
          continue
        }

        const due = dueNotice(daysLeft(doc.expiresAt, now), doc.noticeLevel ?? null)
        if (due !== null) {
          notices.push({ prompt: (doc.prompt ?? "").slice(0, 80), days: due })
          await a.ref.update({ noticeLevel: due })
        }
      }

      if (notices.length > 0) {
        const sent = await sendExpiryDigest(workspaceId, notices, opts.appUrl)
        if (sent) report.noticesSent += 1
      }
    } catch (err) {
      report.errors += 1
      console.error(`[content-cleanup] ws=${workspaceId}:`, err instanceof Error ? err.message : "unknown")
    }
  }
  return report
}

/** Total wipe of a cancelled workspace's Content Lab files and metadata. */
export async function purgeWorkspace(workspaceId: string): Promise<void> {
  const db = getAdminDb()
  const urls = await listPrivateUrls(workspacePrefix(workspaceId))
  await deletePrivate(urls)
  for (;;) {
    const page = await assetsCol(db, workspaceId).limit(400).get()
    if (page.empty) break
    const batch = db.batch()
    for (const d of page.docs) batch.delete(d.ref)
    await batch.commit()
    if (page.size < 400) break
  }
  await statsRef(db, workspaceId).delete()
  console.info(`[content-cleanup] purged ws=${workspaceId} after ${CANCELLED_PURGE_DAYS} days cancelled`)
}

async function sendExpiryDigest(workspaceId: string, notices: { prompt: string; days: number }[], appUrl: string): Promise<boolean> {
  const db = getAdminDb()
  const members = await db.collection("users").where("workspaceId", "==", workspaceId).get()
  const to = members.docs
    .map((d) => d.data() as { email?: string; role?: string; status?: string })
    .filter((u) => (u.role === "client_admin" || u.role === "manager") && u.status !== "inactive" && typeof u.email === "string" && u.email.includes("@"))
    .map((u) => u.email as string)
  if (to.length === 0) return false

  const byDays = [1, 3, 7].map((d) => ({ d, n: notices.filter((x) => x.days === d).length })).filter((x) => x.n > 0)
  const lines = byDays.map(({ d, n }) => `• ${n} ${n === 1 ? "imagen vence" : "imágenes vencen"} en ${d} ${d === 1 ? "día" : "días"}`)
  const link = `${appUrl.replace(/\/$/, "")}/content-lab`
  const text = [
    "Algunas imágenes del Laboratorio de Contenido están por vencer:",
    "",
    ...lines,
    "",
    "Márcalas como Favorito para conservarlas, o descárgalas antes de que se borren.",
    link,
  ].join("\n")
  const html = `<p>Algunas imágenes del Laboratorio de Contenido están por vencer:</p><ul>${byDays
    .map(({ d, n }) => `<li>${n} ${n === 1 ? "imagen vence" : "imágenes vencen"} en ${d} ${d === 1 ? "día" : "días"}</li>`)
    .join("")}</ul><p>Márcalas como <strong>Favorito</strong> para conservarlas, o descárgalas antes de que se borren.</p><p><a href="${link}">Abrir Laboratorio de Contenido</a></p>`
  const res = await sendEmail({ to, subject: "Imágenes por vencer — Royal Sales IA", text, html })
  return res.sent
}
