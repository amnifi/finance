import Script from "next/script";
import { siteSettings } from "@/lib/site-settings";

/** The install's own analytics script, if it sets one. */
export async function Analytics() {
  const { analytics } = await siteSettings();
  if (!analytics) return null;
  return (
    <Script
      src={analytics.src}
      data-site={analytics.site}
      strategy="afterInteractive"
    />
  );
}
