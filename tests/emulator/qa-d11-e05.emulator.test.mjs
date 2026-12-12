/**
 * QA 2026-12-11 — casos D11 y E05 contra el EMULADOR OFICIAL de Firestore.
 *
 * Same scenarios as tests/member-role-rules.test.mjs and
 * tests/lead-type-change.test.mjs, but with the real engine — real
 * transactions, real getAfter(), and the real 1,000-expression limit, which
 * no local evaluator can reproduce to the unit. A failure caused by the limit
 * is printed with its message so it cannot be mistaken for a logic denial.
 *
 * Run (needs Java and the emulator JAR, e.g. in the "Rules emulator" workflow):
 *   pnpm exec tsc -p tsconfig.test.json
 *   pnpm exec firebase emulators:exec --only firestore --project demo-royal-sales-ia \
 *     "node --test tests/emulator/qa-d11-e05.emulator.test.mjs"
 */
import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"
import Module, { createRequire } from "node:module"
import { initializeTestEnvironment, assertFails } from "@firebase/rules-unit-testing"
import {
  collection, doc, getDoc, getDocs, query, runTransaction, serverTimestamp, setDoc, updateDoc, where,
} from "firebase/firestore"

const root = join(dirname(fileURLToPath(import.meta.url)), "../..")
const build = join(root, ".test-build")
const resolveOriginal = Module._resolveFilename
Module._resolveFilename = function (request, ...rest) {
  if (request.startsWith("@/")) {
    for (const candidate of [`${build}/${request.slice(2)}.js`, `${build}/${request.slice(2)}/index.js`]) {
      try { return resolveOriginal.call(this, candidate, ...rest) } catch { /* next */ }
    }
  }
  return resolveOriginal.call(this, request, ...rest)
}
const require = createRequire(import.meta.url)
const { leadTypeChangeFields } = require(join(build, "lib/leads.js"))

const WS = "ws-A"
let env

const LIMIT = "maximum of 1000 expressions"
async function succeeds(promise, label) {
  try {
    await promise
  } catch (err) {
    const msg = String(err?.message ?? err)
    assert.fail(`${label}: ${msg.includes(LIMIT) ? "EXPRESSION LIMIT — " : ""}${msg.slice(0, 400)}`)
  }
}

async function seed({ targetRole = "manager", targetStatus = "active" } = {}) {
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore()
    const seats = { client_admin: ["u-ca"], manager: ["u-mg"], sales_rep: [] }
    seats[targetRole].push("u-x")
    for (const [uid, userId, role] of [["auth-ca", "u-ca", "client_admin"], ["auth-mg", "u-mg", "manager"], ["auth-out", "u-out", "client_admin"]]) {
      const ws = uid === "auth-out" ? "ws-B" : WS
      await setDoc(doc(db, "memberships", uid), { workspaceId: ws, role, userId, email: `${userId}@x.com`, status: "active", createdAt: "2026-01-01T00:00:00Z" })
      await setDoc(doc(db, "users", userId), { workspaceId: ws, role, status: "active", authUid: uid, name: userId, email: `${userId}@x.com`, avatarColor: "#000" })
    }
    const claimed = targetStatus === "active"
    await setDoc(doc(db, "users", "u-x"), {
      workspaceId: WS, role: targetRole, status: targetStatus, authUid: claimed ? "auth-x" : null,
      name: "X", email: "x@x.com", avatarColor: "#000",
    })
    if (claimed) {
      await setDoc(doc(db, "memberships", "auth-x"), { workspaceId: WS, role: targetRole, userId: "u-x", email: "x@x.com", status: "active", createdAt: "2026-01-01T00:00:00Z" })
    }
    await setDoc(doc(db, "workspaces", WS), { name: "APC", status: "active", createdAt: "2026-01-01T00:00:00Z", seats })
  })
}

const asUser = (uid) => env.authenticatedContext(uid, { email: `${uid}@x.com`, email_verified: true }).firestore()

/** The transaction lib/firebase/collections.ts#updateMemberRole commits. */
async function updateMemberRole(db, to, order) {
  const userRef = doc(db, "users", "u-x")
  const wsRef = doc(db, "workspaces", WS)
  const memberships = await getDocs(query(collection(db, "memberships"), where("userId", "==", "u-x"), where("workspaceId", "==", WS)))
  await runTransaction(db, async (tx) => {
    const user = (await tx.get(userRef)).data()
    const seats = (await tx.get(wsRef)).data().seats
    const next = Object.fromEntries(Object.entries(seats).map(([r, ids]) => [r, ids.filter((id) => id !== "u-x")]))
    next[to] = [...next[to], "u-x"]
    const rm = { kind: "remove", role: user.role, userId: "u-x" }
    const add = { kind: "add", role: to, userId: "u-x" }
    tx.update(wsRef, { seats: next, seatOps: order === "remove-first" ? [rm, add] : [add, rm], updatedAt: serverTimestamp() })
    tx.update(userRef, { role: to, updatedAt: serverTimestamp() })
    for (const m of memberships.docs) tx.update(m.ref, { role: to })
  })
}

/**
 * A project of its OWN. `node --test tests/emulator/*.test.mjs` runs the files
 * in parallel against ONE emulator, and every file clears its project before
 * each test. Sharing "demo-royal-sales-ia" with incident-super-admin made each
 * file wipe the other's seed mid-test (first CI run, 2026-12-12): the caller's
 * membership vanished and reads failed at isSuperAdmin() with an evaluation
 * error — a test collision, not a rules verdict. Every emulator file must use
 * a distinct projectId (tests/emulator-isolation.test.mjs enforces it).
 */
const PROJECT_ID = "demo-royal-sales-ia-qa-d11"

test.before(async () => {
  env = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { rules: readFileSync(join(root, "firestore.rules"), "utf8") },
  })
})
test.after(async () => { await env?.cleanup() })
test.beforeEach(async () => { await env.clearFirestore() })

/* ------------------------------------------------------------------- D11 */

for (const caller of ["auth-ca", "auth-mg"]) {
  for (const targetStatus of ["active", "invited"]) {
    for (const order of ["remove-first", "add-first"]) {
      test(`D11 ${caller}: ${targetStatus} member manager → sales_rep → manager (${order})`, async () => {
        await seed({ targetRole: "manager", targetStatus })
        const db = asUser(caller)
        await succeeds(updateMemberRole(db, "sales_rep", order), "manager → sales_rep")
        await succeeds(updateMemberRole(db, "manager", order), "sales_rep → manager")
        await env.withSecurityRulesDisabled(async (ctx) => {
          const u = (await getDoc(doc(ctx.firestore(), "users", "u-x"))).data()
          assert.equal(u.role, "manager")
          const seats = (await getDoc(doc(ctx.firestore(), "workspaces", WS))).data().seats
          assert.deepEqual(seats.sales_rep, [])
          assert.ok(seats.manager.includes("u-x"))
          if (targetStatus === "active") {
            const m = (await getDoc(doc(ctx.firestore(), "memberships", "auth-x"))).data()
            assert.equal(m.role, "manager")
          }
        })
      })
    }
  }
}

test("D11: an admin of another workspace still cannot change the role", async () => {
  await seed()
  await assertFails(updateMemberRole(asUser("auth-out"), "sales_rep", "remove-first"))
})

/* ------------------------------------------------------------------- E05 */

const lead = {
  workspaceId: WS, name: "María", phone: "+15555550100", email: "", source: "meta",
  campaignId: "", campaignName: "", score: 50, temperature: "warm", stage: "follow_up",
  assignedToId: "u-x", potentialValue: 0, createdAt: "2025-03-01T00:00:00Z",
  lastContactAt: null, nextFollowUpAt: null, nextAction: "", attribution: { platform: "meta" },
  clientId: "", leadType: "sales",
}

test("E05: ventas → reclutamiento → ventas without closing fields", async () => {
  await seed()
  await env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), "leads", "L1"), lead))
  const db = asUser("auth-ca")
  // The former payload: refused (this is the bug).
  await assertFails(updateDoc(doc(db, "leads", "L1"), { leadType: "recruiting", stage: "rec_new", closedValue: null, closedAt: null }))
  await succeeds(updateDoc(doc(db, "leads", "L1"), leadTypeChangeFields(lead, "recruiting")), "→ recruiting")
  const now = { ...lead, leadType: "recruiting", stage: "rec_new" }
  await succeeds(updateDoc(doc(db, "leads", "L1"), leadTypeChangeFields(now, "sales")), "→ sales")
  await env.withSecurityRulesDisabled(async (ctx) => {
    const d = (await getDoc(doc(ctx.firestore(), "leads", "L1"))).data()
    assert.equal(d.leadType, "sales")
    assert.equal(d.stage, "new_lead")
    assert.equal("closedValue" in d, false)
  })
})

test("E05: a won sale changes type clearing its closing data; not clearing it is refused", async () => {
  await seed()
  const won = { ...lead, stage: "sale", closedValue: 5000, closedAt: "2026-11-01T00:00:00Z" }
  await env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), "leads", "L2"), won))
  const db = asUser("auth-mg")
  await assertFails(updateDoc(doc(db, "leads", "L2"), { leadType: "recruiting", stage: "rec_new" }))
  await succeeds(updateDoc(doc(db, "leads", "L2"), leadTypeChangeFields(won, "recruiting")), "won → recruiting")
})
