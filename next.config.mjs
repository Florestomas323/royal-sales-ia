/**
 * Security headers.
 *
 * Enforced now (safe for Google OAuth, Firebase and Meta):
 *  - HSTS, nosniff, Referrer-Policy, Permissions-Policy, X-Frame-Options.
 *  - Cross-Origin-Opener-Policy `same-origin-allow-popups`: Firebase
 *    `signInWithPopup` needs `window.opener` between the app and the Google
 *    popup. Plain `same-origin` would break Google sign-in.
 *
 * Content-Security-Policy ships as REPORT-ONLY first. The browser logs every
 * violation in the console without blocking anything; once a full pass of the
 * app (login with Google and email, Prospectos, Campañas with Meta previews,
 * Content Lab) shows no violations, rename the header to
 * `Content-Security-Policy` to enforce it.
 */
const firebaseAuthDomain =
  process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN || "royal-sales-ia.firebaseapp.com"

const isDev = process.env.NODE_ENV !== "production"

export const contentSecurityPolicy = [
  "default-src 'self'",
  // Next.js inline bootstrap scripts need 'unsafe-inline' until nonces are
  // added. apis.google.com loads the Firebase Auth popup helper.
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""} https://apis.google.com`,
  "style-src 'self' 'unsafe-inline'",
  // Meta ad previews come from fbcdn hosts that change per region.
  "img-src 'self' data: blob: https:",
  "media-src 'self' blob: https:",
  "font-src 'self' data:",
  // Firestore, Identity Toolkit and Secure Token all live on googleapis.com.
  // vercel.com/api/blob receives Content Lab reference uploads (private Blob,
  // one-file client token issued by /api/content-lab/assets/upload).
  `connect-src 'self' https://*.googleapis.com https://apis.google.com https://${firebaseAuthDomain} https://vercel.com`,
  // Firebase Auth runs its helper iframe on the auth domain.
  `frame-src 'self' https://${firebaseAuthDomain} https://accounts.google.com https://apis.google.com`,
  "frame-ancestors 'none'",
  "form-action 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "upgrade-insecure-requests",
].join("; ")

export const securityHeaders = [
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
  },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin-allow-popups" },
  { key: "Content-Security-Policy-Report-Only", value: contentSecurityPolicy },
]

/** @type {import('next').NextConfig} */
const nextConfig = {
  typescript: {
    // Type errors must fail the deploy. The repo is clean; keeping this off
    // meant a broken build could still ship to production.
    ignoreBuildErrors: false,
  },
  images: {
    unoptimized: true,
  },
  // Do not advertise the framework in every response.
  poweredByHeader: false,
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }]
  },
  /**
   * firebase-admin must NOT be bundled by Turbopack.
   *
   * Its dependency chain is firebase-admin → jwks-rsa (CommonJS) → jose 6
   * (ESM-only). When the bundler rewrites those modules, the CJS `require`
   * inside jwks-rsa ends up loading an ES module and Node throws
   * ERR_REQUIRE_ESM at runtime. Marking the package as external makes Node
   * resolve it straight from node_modules, where `require(esm)` is handled
   * natively (Node >= 20.19 / >= 22.12 — see "engines" in package.json).
   *
   * Listing the root package covers its subpaths (firebase-admin/app,
   * /auth, /firestore) and its transitive deps, so jose and jwks-rsa do not
   * need to be listed separately.
   */
  serverExternalPackages: ['firebase-admin'],
}

export default nextConfig
