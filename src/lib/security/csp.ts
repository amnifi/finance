const isDev = process.env.NODE_ENV !== "production";

/**
 * No nonces, so scripts and styles stay at 'self' + 'unsafe-inline' (Next
 * emits inline bootstrap scripts); the policy's value is in everything else:
 * no framing, no plugins, no foreign images or connections.
 *
 * `next.config.ts` sends it with every response. That copy is fixed when the
 * image is built, so for an install with analytics `src/proxy.ts` replaces it
 * on pages with one that also names `analyticsSrc`.
 */
export function contentSecurityPolicy(analyticsSrc?: string) {
  const analytics = analyticsSrc ? ` ${new URL(analyticsSrc).origin}` : "";
  // Cloudflare Turnstile (login and re-authenticate) loads its script from
  // here and draws its challenge in an iframe from the same origin.
  const turnstile = "https://challenges.cloudflare.com";
  return [
    "default-src 'self'",
    `script-src 'self' 'unsafe-inline'${analytics} ${turnstile}${isDev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src 'self'${analytics}`,
    `frame-src 'self' blob: ${turnstile}`,
    "worker-src 'self'",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}
