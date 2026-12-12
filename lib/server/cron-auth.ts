import { timingSafeEqual } from "node:crypto"

/**
 * Vercel Cron authentication — SERVER ONLY.
 *
 * Vercel sends `Authorization: Bearer $CRON_SECRET` to scheduled routes.
 * Fails CLOSED: with no secret configured (or one shorter than 16 chars)
 * every call is refused. Constant-time comparison.
 */
export function cronAuthorized(header: string | null, secret: string | undefined): boolean {
  if (!secret || secret.length < 16 || !header) return false
  const expected = Buffer.from(`Bearer ${secret}`)
  const given = Buffer.from(header)
  return expected.length === given.length && timingSafeEqual(expected, given)
}
