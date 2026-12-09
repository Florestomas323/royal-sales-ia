"use client"

import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react"
import {
  createUserWithEmailAndPassword,
  GoogleAuthProvider,
  onAuthStateChanged,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut as fbSignOut,
  updateProfile,
  type User,
} from "firebase/auth"
import { auth } from "./client"
import { isContinueUrlError, resetOutcomeFor, type ResetOutcome } from "@/lib/auth/password-reset"

interface AuthContextValue {
  user: User | null
  loading: boolean
  signIn: (email: string, password: string) => Promise<void>
  signUp: (name: string, email: string, password: string) => Promise<void>
  signInWithGoogle: () => Promise<void>
  signOut: () => Promise<void>
  /** Sends the reset link. "sent" also when the account does not exist (no enumeration). */
  sendPasswordReset: (email: string) => Promise<ResetOutcome>
}

async function sendResetLink(email: string): Promise<ResetOutcome> {
  const errorCode = (err: unknown) =>
    typeof (err as { code?: unknown })?.code === "string" ? (err as { code: string }).code : "unknown"
  try {
    // After resetting, Firebase's page offers a button back to the login.
    await sendPasswordResetEmail(auth, email, { url: `${window.location.origin}/login` })
    return "sent"
  } catch (err) {
    const code = errorCode(err)
    // The app's domain may not be in Firebase's authorized list for continue
    // URLs: the link itself is still valid, so send it without the button.
    if (isContinueUrlError(code)) {
      try {
        await sendPasswordResetEmail(auth, email)
        return "sent"
      } catch (retryErr) {
        return resetOutcomeFor(errorCode(retryErr))
      }
    }
    return resetOutcomeFor(code)
  }
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined)

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (u) => {
      setUser(u)
      setLoading(false)
    })
    return () => unsub()
  }, [])

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      loading,
      async signIn(email, password) {
        await signInWithEmailAndPassword(auth, email, password)
      },
      async signUp(name, email, password) {
        const cred = await createUserWithEmailAndPassword(auth, email, password)
        if (name) {
          await updateProfile(cred.user, { displayName: name })
          // Refresh local user so displayName is available immediately.
          setUser({ ...cred.user })
        }
        // Invitations can only be claimed with a verified email (see membership.ts).
        try {
          await sendEmailVerification(cred.user)
        } catch (err) {
          console.warn("[auth] could not send verification email:", err)
        }
      },
      async signInWithGoogle() {
        const provider = new GoogleAuthProvider()
        provider.setCustomParameters({ prompt: "select_account" })
        await signInWithPopup(auth, provider)
      },
      async signOut() {
        await fbSignOut(auth)
      },
      sendPasswordReset: sendResetLink,
    }),
    [user, loading],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth() {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error("useAuth must be used within an AuthProvider")
  return ctx
}
