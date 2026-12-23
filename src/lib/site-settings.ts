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
  analytics: { src: string; site: string | undefined } | null;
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

export function readSiteSettings(
  env: Record<string, string | undefined>,
): SiteSettings {
  const src = webAddress(env.ANALYTICS_SRC);
  return {
    termsUrl: webAddress(env.TERMS_URL),
    privacyUrl: webAddress(env.PRIVACY_URL),
    analytics: src ? { src, site: env.ANALYTICS_SITE || undefined } : null,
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
