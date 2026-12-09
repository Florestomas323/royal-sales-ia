import type { UserRole } from "@/types"

/**
 * Multi-factor authentication (TOTP) — pure decisions shared by the browser
 * and the server. No Firebase import here.
 *
 * Project setup (owner, once): upgrade the Firebase project to
 * "Firebase Authentication with Identity Platform" in the console, then
 * enable TOTP from Configuración → Super admin → MFA (POST
 * /api/admin/auth-config). The console has no switch for TOTP.
 */

/** Factor id Firebase uses for TOTP (`TotpMultiFactorGenerator.FACTOR_ID`). */
export const TOTP_FACTOR_ID = "totp"

/** Name shown in the authenticator app next to the account. */
export const TOTP_ISSUER = "Royal Sales IA"

/** Codes from authenticator apps: exactly 6 digits. Spaces are tolerated. */
export function normalizeTotpCode(raw: string): string | null {
  const digits = raw.replace(/\s+/g, "")
  return /^\d{6}$/.test(digits) ? digits : null
}

const ENFORCEABLE: readonly UserRole[] = ["super_admin", "client_admin", "manager", "sales_rep", "viewer"]

/**
 * Roles that MUST sign in with a second factor to use the API, from the
 * server env `MFA_REQUIRED_ROLES` (comma separated, e.g.
 * "super_admin,client_admin"). Empty or unset = enforce nothing, so turning
 * the feature on can never lock anyone out before they enrolled.
 */
export function parseMfaRequiredRoles(raw: string | undefined | null): UserRole[] {
  if (!raw) return []
  const out: UserRole[] = []
  for (const part of raw.split(",")) {
    const role = part.trim() as UserRole
    if (ENFORCEABLE.includes(role) && !out.includes(role)) out.push(role)
  }
  return out
}

/**
 * Whether a verified ID token satisfies the MFA policy for this role.
 * `secondFactor` is the token's `firebase.sign_in_second_factor` claim:
 * present only when the session was opened WITH a second factor.
 */
export function mfaSatisfied(
  role: UserRole,
  secondFactor: string | null | undefined,
  requiredRoles: readonly UserRole[],
): boolean {
  if (!requiredRoles.includes(role)) return true
  return typeof secondFactor === "string" && secondFactor.length > 0
}

/** Spanish message key for the Firebase errors the MFA screens can hit. */
export type MfaErrorKind =
  | "invalid_code"
  | "recent_login"
  | "unverified_email"
  | "not_enabled"
  | "rate_limited"
  | "session_expired"
  | "network"
  | "error"

export function mfaErrorKind(code: string | null | undefined): MfaErrorKind {
  switch (code) {
    case "auth/invalid-verification-code":
    case "auth/missing-code":
      return "invalid_code"
    case "auth/requires-recent-login":
      return "recent_login"
    case "auth/unverified-email":
      return "unverified_email"
    // Project not upgraded to Identity Platform, or TOTP not enabled.
    case "auth/operation-not-allowed":
    case "auth/admin-restricted-operation":
    case "auth/unsupported-first-factor":
      return "not_enabled"
    case "auth/too-many-requests":
      return "rate_limited"
    case "auth/code-expired":
    case "auth/multi-factor-info-not-found":
    case "auth/missing-multi-factor-session":
    case "auth/invalid-multi-factor-session":
      return "session_expired"
    case "auth/network-request-failed":
      return "network"
    default:
      return "error"
  }
}

/**
 * Merges "TOTP enabled" into the project's current MFA config without
 * dropping anything already there (for example an SMS provider): PATCH with
 * updateMask=mfa replaces the whole `mfa` object.
 */
export interface ProjectMfaConfig {
  state?: string
  enabledProviders?: string[]
  providerConfigs?: Array<{ state?: string; totpProviderConfig?: { adjacentIntervals?: number } } & Record<string, unknown>>
  [key: string]: unknown
}

export const TOTP_ADJACENT_INTERVALS = 5

export function withTotpEnabled(current: ProjectMfaConfig | undefined | null): ProjectMfaConfig {
  const base: ProjectMfaConfig = current ? { ...current } : {}
  const others = (base.providerConfigs ?? []).filter((p) => !("totpProviderConfig" in p))
  base.providerConfigs = [
    ...others,
    { state: "ENABLED", totpProviderConfig: { adjacentIntervals: TOTP_ADJACENT_INTERVALS } },
  ]
  return base
}

/** Reads the TOTP state out of a project config (`ENABLED`, `DISABLED` or null). */
export function totpStateOf(current: ProjectMfaConfig | undefined | null): string | null {
  const totp = (current?.providerConfigs ?? []).find((p) => "totpProviderConfig" in p)
  return typeof totp?.state === "string" ? totp.state : null
}
