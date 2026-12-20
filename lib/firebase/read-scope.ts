"use client"

import { useCallback, useSyncExternalStore } from "react"
import { useWorkspace } from "./workspace-context"
import { readFilterAfter, shouldFallBack } from "@/lib/workspace-visibility"

/**
 * Shared read scope for every workspace query (leads, counts, appointments,
 * customers). One refused workspace-wide read — the published rules are still
 * the old assigned-only ones — switches ALL hooks of this session to the old
 * shape at once. See lib/workspace-visibility.ts.
 */
let legacyRules = false
const listeners = new Set<() => void>()

function subscribe(cb: () => void) {
  listeners.add(cb)
  return () => listeners.delete(cb)
}

export function useReadScope() {
  const { role, membership } = useWorkspace()
  const userId = membership?.userId ?? null
  const legacy = useSyncExternalStore(subscribe, () => legacyRules, () => false)
  const assignedToId = readFilterAfter(role, userId, legacy)

  /** Call from a query's error handler. True = it was handled by falling back. */
  const handleDenied = useCallback(
    (err: unknown) => {
      if (!shouldFallBack(role, userId, legacyRules, err)) return false
      console.warn("[firestore] workspace-wide read refused; published rules are older — using assigned-only reads")
      legacyRules = true
      for (const l of listeners) l()
      return true
    },
    [role, userId],
  )

  return { assignedToId, handleDenied }
}
