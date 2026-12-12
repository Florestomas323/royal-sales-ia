import { NextResponse } from "next/server"
import { authenticateRequest } from "@/lib/firebase/server-auth"
import { topUpCredits } from "@/lib/content-lab/images/credits"
import { creditsToMicros } from "@/lib/content-lab/images/catalog"
import { TOP_UP_MAX_MICROS, isSafeId } from "@/lib/content-lab/images/policy"
import { getAdminDb } from "@/lib/firebase/admin"

/**
 * POST /api/content-lab/credits — manual top-up, super_admin ONLY.
 * Body: { workspaceId, credits }  (0 < credits ≤ 2000, 2 decimals)
 *
 * Adds credits to the workspace's CURRENT month. Like the 100-credit allowance, it
 * does not roll over. Each top-up is recorded on the month's document
 * (who, when, how much).
 */
export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export async function POST(request: Request) {
  const auth = await authenticateRequest(request)
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status })
  if (auth.user.membership.role !== "super_admin") return NextResponse.json({ error: "forbidden" }, { status: 403 })

  let body: Record<string, unknown>
  try {
    body = (await request.json()) as Record<string, unknown>
  } catch {
    return NextResponse.json({ error: "invalid_body" }, { status: 400 })
  }
  const workspaceId = typeof body.workspaceId === "string" ? body.workspaceId.trim() : ""
  if (!isSafeId(workspaceId)) return NextResponse.json({ error: "workspace_required" }, { status: 400 })
  const credits = typeof body.credits === "number" ? body.credits : Number.NaN
  const micros = Number.isFinite(credits) ? creditsToMicros(credits) : Number.NaN
  if (!Number.isFinite(micros) || micros <= 0 || micros > TOP_UP_MAX_MICROS) {
    return NextResponse.json({ error: "invalid_amount" }, { status: 400 })
  }
  const ws = await getAdminDb().collection("workspaces").doc(workspaceId).get()
  if (!ws.exists) return NextResponse.json({ error: "workspace_not_found" }, { status: 404 })

  const balance = await topUpCredits(workspaceId, micros, auth.user.membership.userId || auth.user.uid)
  console.info(`[content-credits] top-up ws=${workspaceId} micros=${micros} by=${auth.user.uid}`)
  return NextResponse.json({ ok: true, credits: balance })
}
