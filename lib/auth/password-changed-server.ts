import { getAdminApp, getAdminProjectId } from "@/lib/firebase/admin"

/**
 * SERVER ONLY. When did this email's password last change?
 *
 * Asks Firebase Auth (Identity Toolkit `accounts:lookup`, with the service
 * account — not `firebase-admin/auth`, which cannot load on Vercel, see
 * lib/firebase/verify-id-token.ts) for `passwordUpdatedAt`. Firebase updates
 * it when the person completes the reset link, so the login attempt limit can
 * lift a lock as soon as the password was reset.
 *
 * Returns epoch ms, or null when the email has no account or no password
 * (Google only). Throws when Google cannot be reached: the caller then keeps
 * the lock as it was.
 */
const LOOKUP_URL = (projectId: string) =>
  `https://identitytoolkit.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/accounts:lookup`

export async function lookupPasswordUpdatedAt(email: string): Promise<number | null> {
  const credential = getAdminApp().options.credential
  if (!credential) throw new Error("no credential")
  const { access_token } = await credential.getAccessToken()
  const projectId = getAdminProjectId()
  const res = await fetch(LOOKUP_URL(projectId), {
    method: "POST",
    headers: {
      Authorization: `Bearer ${access_token}`,
      "Content-Type": "application/json",
      "X-Goog-User-Project": projectId,
    },
    body: JSON.stringify({ email: [email] }),
    cache: "no-store",
  })
  if (!res.ok) throw new Error(`accounts:lookup ${res.status}`)
  const json = (await res.json().catch(() => ({}))) as { users?: Array<{ passwordUpdatedAt?: unknown }> }
  const raw = json.users?.[0]?.passwordUpdatedAt
  const at = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw) : NaN
  return Number.isFinite(at) && at > 0 ? at : null
}
