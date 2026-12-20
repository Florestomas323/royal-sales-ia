/**
 * Makes sure the ID token that Firestore sends carries `email_verified: true`
 * before anything that the Rules gate on it (the invitation lookup and claim).
 *
 * Why this exists (incident 2026-12-20): Firebase Auth's `user.reload()` and a
 * persisted session update `user.emailVerified` on the client, but NOT the
 * cached ID token. Its `email_verified` claim stays `false` until the token is
 * refreshed — up to an hour. The Rules read the TOKEN, so an invited member
 * who had just verified their address got «Missing or insufficient
 * permissions» from the invitation lookup, and the claim never ran (Equipo
 * kept showing them as «Invitado»).
 *
 * Pure on purpose: it only needs the four members of a Firebase `User` it
 * calls, so it can be tested without the SDK.
 */
export interface VerifiableUser {
  emailVerified: boolean
  reload(): Promise<void>
  getIdToken(forceRefresh?: boolean): Promise<string>
  getIdTokenResult(forceRefresh?: boolean): Promise<{ claims: Record<string, unknown> }>
}

/**
 * Returns true when the address is verified AND the token says so.
 *
 * 1. If the client copy says "not verified", reload it once: the person may
 *    have clicked the link in another tab or on another device.
 * 2. If verified but the cached token still says otherwise, force a refresh.
 */
export async function ensureVerifiedSession(user: VerifiableUser): Promise<boolean> {
  if (!user.emailVerified) {
    try {
      await user.reload()
    } catch {
      // Offline or throttled: keep the state we have.
    }
    if (!user.emailVerified) return false
  }
  const current = await user.getIdTokenResult()
  if (current.claims.email_verified === true) return true
  const fresh = await user.getIdTokenResult(true)
  return fresh.claims.email_verified === true
}
