import { withSerwist } from "@serwist/turbopack";
import type { NextConfig } from "next";
import { contentSecurityPolicy } from "./src/lib/security/csp";

const isDev = process.env.NODE_ENV !== "production";

const securityHeaders = [
  { key: "Content-Security-Policy", value: contentSecurityPolicy() },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  {
    // Bill capture uses a file input, not getUserMedia; nothing here needs
    // these features.
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=()",
  },
  ...(isDev
    ? []
    : [
        {
          key: "Strict-Transport-Security",
          value: "max-age=63072000; includeSubDomains",
        },
      ]),
];

const nextConfig: NextConfig = {
  /* config options here */
  reactCompiler: true,
  poweredByHeader: false,
  // Statement pages are drawn with a native module, and unpdf finds the fonts
  // a PDF doesn't carry beside the installed pdfjs-dist: neither survives
  // being bundled.
  serverExternalPackages: ["@napi-rs/canvas", "pdfjs-dist", "unpdf"],
  // `next dev` prints every Server Action's arguments by default, which would
  // put a saved statement password in the terminal.
  logging: { serverFunctions: false },
  // `next dev` blocks dev assets and HMR for origins other than localhost.
  // The Cloudflare dev tunnel (docker-compose.dev.yml) serves it on another
  // hostname, so allow that one when set.
  allowedDevOrigins: process.env.DEV_TUNNEL_HOST
    ? [process.env.DEV_TUNNEL_HOST]
    : undefined,
  experimental: {
    agentUpgrade: "security",
    serverActions: {
      // Profile avatar uploads (src/app/(platform)/app/profile/actions.ts)
      // send up to a 5MB image as multipart form data through a Server Action.
      bodySizeLimit: "6mb",
    },
  },
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
  async redirects() {
    return [
      {
        source: "/app/finance/mail/:path*",
        destination: "/app/finance/automation/:path*",
        permanent: true,
      },
      {
        // Storage connectors once lived here; an old Drive-reconnect link
        // still lands on their page. The target bounces a non-admin.
        source: "/app/system-manager/destinations",
        destination: "/app/admin/connectors",
        permanent: true,
      },
      {
        // System Manager was removed: its bookmarks land on Finance
        // rather than a 404.
        source: "/app/system-manager/:path*",
        destination: "/app/finance",
        permanent: true,
      },
    ];
  },
};

export default withSerwist(nextConfig);
