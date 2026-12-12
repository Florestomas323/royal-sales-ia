import { initializeApp } from "firebase-admin/app"
import { getFirestore } from "firebase-admin/firestore"
import * as logger from "firebase-functions/logger"
import { beforeUserSignedIn, HttpsError } from "firebase-functions/v2/identity"
import { LOGIN_ATTEMPTS_COLLECTION, blockedMessage, decideSignIn } from "./lock-decision"

/**
 * Identity Platform blocking function — enforces the login lock on the
 * identity server itself, so the lock also applies to sign-ins that skip the
 * web form (Identity Toolkit REST). Decision and limits: ./lock-decision.ts.
 *
 * Requires "Firebase Authentication with Identity Platform" + Blaze. Deploy
 * with `firebase deploy --only functions:auth-blocking` (see functions/README.md);
 * the Firebase CLI registers it as the project's "before sign-in" function.
 *
 * Reads Firestore with the default service account (Admin SDK, same project);
 * it never writes and never logs the email.
 */

initializeApp()
const db = getFirestore()

export const enforceLoginLock = beforeUserSignedIn(
  {
    region: "us-central1",
    memory: "256MiB",
    timeoutSeconds: 7,
    maxInstances: 10,
  },
  async (event) => {
    const user = event.data
    const decision = await decideSignIn(
      {
        email: user?.email ?? null,
        providerId: event.additionalUserInfo?.providerId ?? null,
        tokensValidAfterTime: user?.tokensValidAfterTime ?? null,
      },
      async (docId) => (await db.collection(LOGIN_ATTEMPTS_COLLECTION).doc(docId).get()).data(),
    )

    if (decision.action === "block") {
      logger.warn("login lock enforced", { uid: user?.uid ?? null, minutesLeft: decision.minutesLeft })
      throw new HttpsError("permission-denied", blockedMessage(decision.minutesLeft))
    }
    if (decision.reason === "read_failed") {
      // Fail-open on purpose: a Firestore problem must not lock everybody out.
      logger.error("login lock check failed open", { uid: user?.uid ?? null })
    }
    return
  },
)
