import type { MetadataRoute } from "next";

// Bump when the icons in public/icons change (pnpm icons): a new URL makes
// installed apps and the service worker's static-assets cache fetch them.
const ICON_VERSION = "2";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Finance",
    short_name: "Finance",
    description:
      "Your banks, cards, bills and pay cycles, kept current from the alert emails your bank already sends.",
    // The installed app's identity. Without an id, browsers derive it from
    // start_url, which used to be /app: pinning it keeps existing installs
    // the same app now that it starts on Finance.
    id: "/app",
    start_url: "/app/finance",
    scope: "/",
    display: "standalone",
    background_color: "#0c0c14",
    theme_color: "#0c0c14",
    icons: [
      {
        src: `/icons/icon-192.png?v=${ICON_VERSION}`,
        sizes: "192x192",
        type: "image/png",
      },
      {
        src: `/icons/icon-512.png?v=${ICON_VERSION}`,
        sizes: "512x512",
        type: "image/png",
      },
      {
        src: `/icons/maskable-512.png?v=${ICON_VERSION}`,
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
    ],
  };
}
