/**
 * Cloudflare Turnstile on password sign-in.
 *
 * Both keys are runtime variables, read on the server: the site key reaches
 * the browser as a prop from the page that renders the widget, so changing it
 * needs a restart, not a rebuild (a NEXT_PUBLIC_* key would be inlined into the
 * image at build time). Turnstile is on only when both are set; with either
 * missing, sign-in works without a challenge, which keeps local development
 * and tests free of a Cloudflare dependency.
 *
 * `next dev` (localhost) falls back to Cloudflare's always-pass test keys when
 * neither is set, so the widget shows and the server check runs locally
 * without a Cloudflare account. Set real keys (with localhost added to the
 * widget's hostnames) to exercise a real challenge instead.
 */
export type TurnstileConfig = { siteKey: string; secretKey: string };

/** https://developers.cloudflare.com/turnstile/troubleshooting/testing/ */
export const TURNSTILE_TEST_KEYS: TurnstileConfig = {
  siteKey: "1x00000000000000000000AA",
  secretKey: "1x0000000000000000000000000000000AA",
};

export function turnstileConfig(): TurnstileConfig | null {
  const siteKey = process.env.TURNSTILE_SITE_KEY?.trim();
  const secretKey = process.env.TURNSTILE_SECRET_KEY?.trim();
  if (siteKey && secretKey) return { siteKey, secretKey };
  // Only `next dev`: tests run as "test" and production as "production".
  if (!siteKey && !secretKey && process.env.NODE_ENV === "development") {
    return TURNSTILE_TEST_KEYS;
  }
  return null;
}

/** The public half, for a page to hand to the widget; null when off. */
export function turnstileSiteKey(): string | null {
  return turnstileConfig()?.siteKey ?? null;
}
