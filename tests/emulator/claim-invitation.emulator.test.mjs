/**
 * Claiming an invitation right after verifying the address, against the REAL
 * Firestore emulator (incident 2026-12-20: an invited Telemarketing member
 * verified her email, signed in and got «Missing or insufficient permissions»
 * while Equipo kept showing her as «Invitado»).
 *
 * Firebase Auth's `user.reload()` updates `user.emailVerified` on the client
 * but NOT the cached ID token, whose `email_verified` claim stays `false`
 * until the token is refreshed (up to an hour). The Rules read the TOKEN, so
 * the invitation lookup was refused. The fix refreshes the token before the
 * lookup (lib/firebase/membership.ts → ensureFreshVerifiedToken).
 *
 * Run with:
 *   pnpm exec firebase emulators:exec --only firestore --project demo-royal-sales-ia \
 *     "node --test tests/emulator/claim-invitation.emulator.test.mjs"
 * (needs @firebase/rules-unit-testing available to node; not in package.json.)
 */
import test from "node:test"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"
import { initializeTestEnvironment, assertFails, assertSucceeds } from "@firebase/rules-unit-testing"
import {
  collection, doc, getDoc, getDocs, limit, query, setDoc, where, writeBatch, serverTimestamp,
} from "firebase/firestore"

const root = join(dirname(fileURLToPath(import.meta.url)), "../..")
const WS = "ws-impact"
const EMAIL = "invitada@example.com"
const UID = "auth-invitada"
const PROFILE = "u-invitada"

let env

test.before(async () => {
  env = await initializeTestEnvironment({
    projectId: "royal-sales-ia-claim",
    firestore: { rules: readFileSync(join(root, "firestore.rules"), "utf8") },
  })
})
test.after(async () => { await env?.cleanup() })
test.beforeEach(async () => {
  await env.clearFirestore()
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore()
    await setDoc(doc(db, "workspaces", WS), {
      name: "Impact", plan: "pro", status: "active", createdAt: "2026-01-01T00:00:00Z",
      seats: { client_admin: [], manager: [], sales_rep: [PROFILE] },
    })
    await setDoc(doc(db, "users", PROFILE), {
      workspaceId: WS, name: "Invitada", email: EMAIL, role: "sales_rep",
      status: "invited", authUid: null, avatarColor: "#000", createdAt: "2026-01-01T00:00:00Z",
    })
  })
})

const asInvitee = (verified) =>
  env.authenticatedContext(UID, { email: EMAIL, email_verified: verified }).firestore()

/** Exactly the query findInvitation() runs. */
const lookup = (db) =>
  getDocs(query(collection(db, "users"),
    where("email", "==", EMAIL), where("authUid", "==", null), where("status", "==", "invited"), limit(1)))

/** Exactly the batch claimInvitation() commits. */
function claim(db) {
  const batch = writeBatch(db)
  batch.set(doc(db, "memberships", UID), {
    workspaceId: WS, role: "sales_rep", userId: PROFILE, email: EMAIL, createdAt: "2026-12-20T00:00:00Z",
  })
  batch.update(doc(db, "users", PROFILE), { authUid: UID, status: "active", updatedAt: serverTimestamp() })
  return batch.commit()
}

test("stale token (email_verified=false): the invitation lookup is refused — the incident", async () => {
  await assertFails(lookup(asInvitee(false)))
  await assertFails(claim(asInvitee(false)))
})

test("fresh token (email_verified=true): lookup + claim succeed and the workspace loads", async () => {
  const db = asInvitee(true)
  await assertSucceeds(lookup(db))
  await assertSucceeds(claim(db))
  await assertSucceeds(getDoc(doc(db, "memberships", UID)))
  await assertSucceeds(getDoc(doc(db, "workspaces", WS)))
  await assertSucceeds(getDoc(doc(db, "users", PROFILE)))
})

test("a revoked invitation still cannot be claimed, even with a fresh token", async () => {
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore()
    await setDoc(doc(db, "users", PROFILE), { status: "inactive" }, { merge: true })
    await setDoc(doc(db, "workspaces", WS), { seats: { client_admin: [], manager: [], sales_rep: [] } }, { merge: true })
  })
  await assertFails(claim(asInvitee(true)))
})
