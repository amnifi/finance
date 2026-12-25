import { connection } from "next/server";

/**
 * Server-only: what an install adds to its own pages. Read while the page is
 * served, never at build time, so one image works for everyone: hence
 * `connection()`, and names without NEXT_PUBLIC_, which Next.js would copy
 * into the build.
 */
export type SiteSettings = {
  /** Terms and privacy pages, linked from sign-in when set. */
  termsUrl: string | null;
  privacyUrl: string | null;
  /** An analytics script for every page; none unless set. */
  analytics: {
    src: string;
    site: string | undefined;
    /**
     * Whether visits are linked to the signed-in account. Only when they can
     * be deleted with it too: see `analytics-forget.ts`.
     */
    linksPeople: boolean;
  } | null;
};

/** An http(s) address, or null: these end up in links and script tags. */
function webAddress(value: string | undefined): string | null {
  if (!value?.trim()) return null;
  try {
    const url = new URL(value.trim());
    return /^https?:$/.test(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

/**
 * Where to delete one person's analytics, on the server the script comes
 * from. Null unless the site and a token of 32 characters or more are set.
 */
export function forgetEndpoint(
  env: Record<string, string | undefined>,
): { url: string; site: string; token: string } | null {
  const src = webAddress(env.ANALYTICS_SRC);
  const site = env.ANALYTICS_SITE;
  const token = env.ANALYTICS_FORGET_TOKEN?.trim();
  if (!src || !site || !token || token.length < 32) return null;
  return { url: new URL("/api/analytics/forget", src).href, site, token };
}

export function readSiteSettings(
  env: Record<string, string | undefined>,
): SiteSettings {
  const src = webAddress(env.ANALYTICS_SRC);
  return {
    termsUrl: webAddress(env.TERMS_URL),
    privacyUrl: webAddress(env.PRIVACY_URL),
    analytics: src
      ? {
          src,
          site: env.ANALYTICS_SITE || undefined,
          linksPeople: forgetEndpoint(env) !== null,
        }
      : null,
  };
}

/**
 * Where /terms and /privacy go: this install's own pages, when it sets them.
 * Other sites, such as a Google consent screen, may link to them here.
 */
export function policyRedirect(
  pathname: string,
  settings: SiteSettings,
): string | null {
  if (pathname === "/terms") return settings.termsUrl;
  if (pathname === "/privacy") return settings.privacyUrl;
  return null;
}

export async function siteSettings(): Promise<SiteSettings> {
  await connection();
  return readSiteSettings(process.env);
}
