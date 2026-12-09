"use client"

import {
  getMultiFactorResolver,
  multiFactor,
  reload,
  TotpMultiFactorGenerator,
  type MultiFactorError,
  type MultiFactorInfo,
  type MultiFactorResolver,
  type TotpSecret,
  type User,
} from "firebase/auth"
import { auth } from "./client"
import { TOTP_FACTOR_ID, TOTP_ISSUER } from "@/lib/auth/mfa"

/**
 * Browser side of TOTP multi-factor authentication (Firebase Authentication
 * with Identity Platform). The secret never leaves the browser except to
 * Firebase; nothing is stored in Firestore.
 */

/* ------------------------------- sign-in -------------------------------- */

export interface MfaChallenge {
  resolver: MultiFactorResolver
  /** The TOTP factor to answer, or null if the account only has other kinds. */
  totpHint: MultiFactorInfo | null
}

/** Turns an `auth/multi-factor-auth-required` error into a challenge to answer. */
export function mfaChallengeFrom(err: unknown): MfaChallenge | null {
  const code = (err as { code?: unknown } | null)?.code
  if (code !== "auth/multi-factor-auth-required") return null
  const resolver = getMultiFactorResolver(auth, err as MultiFactorError)
  const totpHint = resolver.hints.find((h) => h.factorId === TOTP_FACTOR_ID) ?? null
  return { resolver, totpHint }
}

/** Completes sign-in with the 6-digit code. Throws the Firebase error on a wrong code. */
export async function answerMfaChallenge(challenge: MfaChallenge, code: string): Promise<void> {
  if (!challenge.totpHint) throw Object.assign(new Error("no TOTP factor"), { code: "auth/multi-factor-info-not-found" })
  const assertion = TotpMultiFactorGenerator.assertionForSignIn(challenge.totpHint.uid, code)
  await challenge.resolver.resolveSignIn(assertion)
}

/* ------------------------------ enrollment ------------------------------ */

export function enrolledFactors(user: User): MultiFactorInfo[] {
  return multiFactor(user).enrolledFactors
}

export interface PendingTotpEnrollment {
  secret: TotpSecret
  /** Shown to the user to type into the app by hand. */
  secretKey: string
  /** otpauth:// link: on iPhone it opens the Passwords app or an authenticator. */
  otpauthUri: string
}

/** Step 1: generates a secret for this user. Needs a recent sign-in and a verified email. */
export async function startTotpEnrollment(user: User): Promise<PendingTotpEnrollment> {
  const session = await multiFactor(user).getSession()
  const secret = await TotpMultiFactorGenerator.generateSecret(session)
  return {
    secret,
    secretKey: secret.secretKey,
    otpauthUri: secret.generateQrCodeUrl(user.email ?? user.uid, TOTP_ISSUER),
  }
}

/** Step 2: confirms the first code from the app and enrolls the factor. */
export async function finishTotpEnrollment(
  user: User,
  pending: PendingTotpEnrollment,
  code: string,
  displayName: string,
): Promise<void> {
  const assertion = TotpMultiFactorGenerator.assertionForEnrollment(pending.secret, code)
  await multiFactor(user).enroll(assertion, displayName)
  await reload(user)
}

/** Removes a factor. Firebase signs the user out of other sessions afterwards. */
export async function removeFactor(user: User, factor: MultiFactorInfo): Promise<void> {
  await multiFactor(user).unenroll(factor)
  await reload(user).catch(() => {})
}
