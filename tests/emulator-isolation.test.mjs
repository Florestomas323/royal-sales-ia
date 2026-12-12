// The emulator suite (`node --test tests/emulator/*.test.mjs`) runs its files
// IN PARALLEL against a single Firestore emulator, and each file clears its
// project before every test. Two files on the same projectId wipe each other's
// seed mid-test, and the failures look like rules denials (CI run of
// 2026-12-12: incident-super-admin and qa-d11-e05 both on
// "demo-royal-sales-ia"). This keeps every file on a project of its own.
import test from "node:test"
import assert from "node:assert/strict"
import { readdirSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"

const dir = join(dirname(fileURLToPath(import.meta.url)), "emulator")

/** The project a file talks to: a literal `projectId`, or its PROJECT_ID constant's value/default. */
function projectsOf(src) {
  const ids = new Set()
  for (const m of src.matchAll(/projectId:\s*["']([^"']+)["']/g)) ids.add(m[1])
  const constant = /const PROJECT_ID\s*=\s*(?:[^"'\n]*\|\|\s*)?["']([^"']+)["']/.exec(src)
  if (constant && /projectId:\s*PROJECT_ID/.test(src)) ids.add(constant[1])
  return [...ids]
}

test("every emulator test file uses its own Firestore project", () => {
  const owner = new Map()
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".test.mjs"))) {
    const ids = projectsOf(readFileSync(join(dir, file), "utf8"))
    assert.ok(ids.length > 0, `${file}: no projectId found`)
    for (const id of ids) {
      assert.ok(!owner.has(id), `${file} and ${owner.get(id)} share the project "${id}"`)
      owner.set(id, file)
    }
  }
})
