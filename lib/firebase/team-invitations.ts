/**
 * Client access to POST /api/team/invitation. The server decides who may
 * re-send (it re-reads the caller's membership and the profile); this only
 * carries the Firebase ID token, like the other server-backed helpers.
 */
export type ResendResult =
  | { ok: true; sent: boolean; reason?: string; providerId?: string }
  | { ok: false; error: string }

export async function resendInvitation(userId: string): Promise<ResendResult> {
  const { auth } = await import("./client")
  const token = await auth.currentUser?.getIdToken()
  if (!token) return { ok: false, error: "missing_token" }
  const res = await fetch("/api/team/invitation", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ userId }),
  })
  const body = (await res.json().catch(() => ({}))) as { sent?: boolean; reason?: string; error?: string; providerId?: string }
  if (!res.ok) return { ok: false, error: body.error ?? `http_${res.status}` }
  return {
    ok: true,
    sent: body.sent === true,
    ...(body.reason ? { reason: body.reason } : {}),
    ...(body.providerId ? { providerId: body.providerId } : {}),
  }
}
