import test from "node:test"
import assert from "node:assert/strict"
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join, relative } from "node:path"

/**
 * Fase 2 seguridad — Frente 1. The temporary lead-write diagnostic is gone:
 * `GET /api/diagnostics/lead-write` exposed build/env data without auth and
 * its POST mapped the published Security Rules for any signed-in user.
 * Pinned by source so it cannot come back unnoticed. The Media Buyer
 * diagnostic (`/api/meta/insights/diagnostics`) is a different feature and
 * stays.
 */
const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const read = (p) => readFileSync(join(root, p), "utf8")

const REMOVED = ["app/api/diagnostics", "lib/diagnostics", "components/diagnostics"]

test("the temporary diagnostic folders no longer exist", () => {
  for (const dir of REMOVED) {
    assert.equal(existsSync(join(root, dir)), false, `${dir} must be deleted`)
  }
})

test("the three mount points no longer reference the diagnostic", () => {
  for (const file of ["app/(app)/layout.tsx", "components/leads/leads-live.tsx", "components/leads/edit-lead-dialog.tsx"]) {
    const src = read(file)
    assert.doesNotMatch(src, /DiagOverlay|reportSaveFailure|@\/lib\/diagnostics|@\/components\/diagnostics/, file)
    assert.doesNotMatch(src, /TEMPORARY DIAGNOSTIC/, file)
  }
})

function sourceFiles(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name.startsWith(".")) continue
    const full = join(dir, name)
    if (statSync(full).isDirectory()) sourceFiles(full, out)
    else if (/\.(ts|tsx|mjs|js)$/.test(name)) out.push(full)
  }
  return out
}

test("no source file imports or calls the removed diagnostic", () => {
  const offenders = []
  for (const dir of ["app", "components", "lib", "hooks"]) {
    for (const file of sourceFiles(join(root, dir))) {
      const src = readFileSync(file, "utf8")
      if (/lib\/diagnostics|components\/diagnostics|\/api\/diagnostics\/|rsia-diag-root/.test(src)) {
        offenders.push(relative(root, file))
      }
    }
  }
  assert.deepEqual(offenders, [])
})

test("the Media Buyer diagnostic route is untouched and still present", () => {
  assert.ok(existsSync(join(root, "app/api/meta/insights/diagnostics/route.ts")))
})
