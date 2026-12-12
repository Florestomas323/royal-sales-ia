import { NextResponse } from "next/server"
import { cronAuthorized } from "@/lib/server/cron-auth"
import { runDailyCleanup } from "@/lib/content-lab/images/cleanup"
import { isBlobConfigured } from "@/lib/content-lab/images/storage"

/**
 * GET /api/cron/content-assets — daily cleanup + expiry notices.
 *
 * Scheduled in vercel.json. Vercel Cron calls it with
 * `Authorization: Bearer $CRON_SECRET`; without CRON_SECRET configured the
 * route refuses every call (fail closed), so nobody can trigger mass
 * deletions from the internet.
 */
export const runtime = "nodejs"
export const dynamic = "force-dynamic"
export const maxDuration = 300

export async function GET(request: Request) {
  if (!cronAuthorized(request.headers.get("authorization"), process.env.CRON_SECRET)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 })
  }
  if (!isBlobConfigured()) return NextResponse.json({ error: "storage_not_configured" }, { status: 503 })
  const url = new URL(request.url)
  const appUrl = process.env.APP_URL?.trim() || `${url.protocol}//${url.host}`
  const report = await runDailyCleanup({ appUrl })
  console.info("[content-cleanup]", JSON.stringify(report))
  return NextResponse.json({ ok: true, report })
}
