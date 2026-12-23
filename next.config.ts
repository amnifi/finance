import { withSerwist } from "@serwist/turbopack";
import type { NextConfig } from "next";

const isDev = process.env.NODE_ENV !== "production";

function originOf(value: string | undefined): string | null {
  if (!value) return null;
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

/** The origin as a WebSocket origin (http -> ws, https -> wss). */
function socketOrigin(value: string | undefined): string | null {
  const origin = originOf(value);
  return origin ? origin.replace(/^http/, "ws") : null;
}

/**
 * No nonces, so scripts and styles stay at 'self' + 'unsafe-inline' (Next
 * emits inline bootstrap scripts); the policy's value is in everything else:
 * no framing, no plugins, no foreign images or connections. `'self'` covers
 * the same-origin gateway socket in current browsers; the derived ws(s)
 * origins make it explicit and cover the dev gateway on another port.
 */
function contentSecurityPolicy() {
  // Optional analytics (src/app/layout.tsx) loads its script from this origin
  // and posts events back there.
  const analytics = originOf(process.env.NEXT_PUBLIC_ANALYTICS_SRC);
  // Cloudflare Turnstile (login and re-authenticate) loads its script from
  // here and draws its challenge in an iframe from the same origin.
  const turnstile = "https://challenges.cloudflare.com";
  const connect = new Set<string>(["'self'"]);
  if (analytics) connect.add(analytics);
  const appOrigin = originOf(process.env.NEXT_PUBLIC_APP_URL);
  for (const origin of [
    socketOrigin(process.env.NEXT_PUBLIC_APP_URL),
    socketOrigin(process.env.NEXT_PUBLIC_GATEWAY_WS_URL),
    // Remote streams open their socket on the gateway's own origin.
    appOrigin,
  ]) {
    if (origin) connect.add(origin);
  }
  return [
    "default-src 'self'",
    `script-src 'self' 'unsafe-inline'${analytics ? ` ${analytics}` : ""} ${turnstile}${isDev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src ${[...connect].join(" ")}`,
    `frame-src 'self' blob: ${turnstile}`,
    "worker-src 'self'",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}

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
