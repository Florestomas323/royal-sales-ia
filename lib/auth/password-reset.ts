/**
 * Password recovery — pure decisions, no Firebase import, so they can be
 * tested without a browser.
 *
 * The screen ALWAYS answers with the same neutral message when Firebase
 * accepted the request or said the account does not exist: telling them
 * apart would let anyone find out which emails have an account.
 */

/** Seconds the "send link" button stays disabled after each send. */
export const RESET_COOLDOWN_SECONDS = 60

export type ResetOutcome =
  /** Neutral success: sent, or no such account (never told apart). */
  | "sent"
  | "invalid_email"
  | "rate_limited"
  | "network"
  | "error"

/** Maps the Firebase error code of `sendPasswordResetEmail` (or none) to what the screen says. */
export function resetOutcomeFor(code: string | null): ResetOutcome {
  switch (code) {
    case null:
    case "auth/user-not-found":
    case "auth/user-disabled":
      return "sent"
    case "auth/invalid-email":
    case "auth/missing-email":
      return "invalid_email"
    case "auth/too-many-requests":
      return "rate_limited"
    case "auth/network-request-failed":
      return "network"
    default:
      return "error"
  }
}

/** Continue-URL errors: the link is still sendable without a continue URL. */
export function isContinueUrlError(code: string | null): boolean {
  return (
    code === "auth/unauthorized-continue-uri" ||
    code === "auth/invalid-continue-uri" ||
    code === "auth/missing-continue-uri"
  )
}

/** Whole seconds left before another link may be requested (0 = allowed). */
export function cooldownSecondsLeft(lastSentAtMs: number | null, nowMs: number): number {
  if (lastSentAtMs === null) return 0
  const left = RESET_COOLDOWN_SECONDS - Math.floor((nowMs - lastSentAtMs) / 1000)
  return left > 0 ? left : 0
}
