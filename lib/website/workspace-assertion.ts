/**
 * Optional workspace assertion for server-to-server integrations (Royal Cita IA).
 *
 * The integration key is still the ONLY credential and the ONLY thing that
 * decides the tenant. This header adds a second, independent check: the caller
 * states which workspace it believes the key belongs to. If a key was pasted
 * into the wrong variable (Alpha's key in Beta's slot), the request is refused
 * before any write instead of landing a lead in another company.
 *
 * - No header → behaviour unchanged (backwards compatible).
 * - Header present and malformed → 400.
 * - Header present and different from the key's workspace → 409, nothing written.
 *
 * The response never reveals the key's real workspace id.
 */
export const EXPECTED_WORKSPACE_HEADER = "x-expected-workspace"

const ID_RE = /^[A-Za-z0-9_-]{1,128}$/

export type WorkspaceAssertion =
  | { ok: true; asserted: boolean }
  | { ok: false; status: 400 | 409; error: "invalid_expected_workspace" | "workspace_mismatch" }

export function checkExpectedWorkspace(headerValue: string | null | undefined, actualWorkspaceId: string): WorkspaceAssertion {
  const expected = (headerValue ?? "").trim()
  if (!expected) return { ok: true, asserted: false }
  if (!ID_RE.test(expected)) return { ok: false, status: 400, error: "invalid_expected_workspace" }
  if (expected !== actualWorkspaceId) return { ok: false, status: 409, error: "workspace_mismatch" }
  return { ok: true, asserted: true }
}
