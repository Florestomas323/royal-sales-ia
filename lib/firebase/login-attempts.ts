"use client"

import { auth } from "./client"
import type { AttemptStatus } from "@/lib/auth/login-attempts"

/**
 * Browser side of the login attempt limit (see app/api/auth/login-attempts).
 * The count lives on the server, so reloading the page does not reset it.
 *
 * Every helper returns null when the service cannot answer (network, server
 * not configured): the form then signs in as before, with Firebase's own
 * protection, instead of locking everybody out.
 */

interface ApiStatus {
  locked?: boolean
  remaining?: number
  retryAfterSeconds?: number
}

async function call(payload: Record<string, unknown>, idToken?: string): Promise<AttemptStatus | null> {
  try {
    const res = await fetch("/api/auth/login-attempts", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
      },
      body: JSON.stringify(payload),
    })
    if (!res.ok) return null
    const body = (await res.json()) as ApiStatus
    if (body.locked === true && typeof body.retryAfterSeconds === "number") {
      return { locked: true, retryAfterMs: body.retryAfterSeconds * 1000 }
    }
    if (body.locked === false && typeof body.remaining === "number") {
      return { locked: false, remaining: body.remaining }
    }
    return null
  } catch {
    return null
  }
}

/** Before signing in: is this email locked right now? */
export function checkLoginLock(email: string): Promise<AttemptStatus | null> {
  return call({ action: "check", email: email.trim().toLowerCase() })
}

/** After a wrong email/password: count it and get what is left. */
export function reportLoginFailure(email: string): Promise<AttemptStatus | null> {
  return call({ action: "failure", email: email.trim().toLowerCase() })
}

/** After a correct sign-in (with its second factor, if any): reset the count. */
export async function reportLoginSuccess(): Promise<AttemptStatus | null> {
  const idToken = await auth.currentUser?.getIdToken().catch(() => undefined)
  if (!idToken) return null
  return call({ action: "success" }, idToken)
}
