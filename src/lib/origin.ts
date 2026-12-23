import { headers } from "next/headers";

/**
 * The public base URL of this control plane.
 *
 * It ends up inside install and uninstall commands that operators paste into a
 * root shell, so a configured value wins over anything a request header claims.
 * Behind Cloudflare Tunnel the forwarded host is the only one that reflects the
 * public name; `request.url` sees the container's own address.
 */
function fromConfig(): string | null {
  const configured = process.env.NEXT_PUBLIC_APP_URL ?? process.env.APP_URL;
  return configured ? configured.replace(/\/+$/, "") : null;
}

// Forwarded host/proto values end up spliced verbatim into generated shell
// scripts (install.sh, uninstall.sh) that operators pipe into `sudo bash`. A
// caller-supplied header is untrusted, so anything that is not a plain
// hostname[:port] is rejected rather than trusted into that context.
const SAFE_HOST = /^[A-Za-z0-9.-]+(:\d{1,5})?$/;
const SAFE_PROTO = /^https?$/;

function safeHost(host: string | null): string | null {
  return host && SAFE_HOST.test(host) ? host : null;
}

function safeProto(proto: string | null, fallback: string): string {
  return proto && SAFE_PROTO.test(proto) ? proto : fallback;
}

export async function originFromHeaders(): Promise<string> {
  const configured = fromConfig();
  if (configured) return configured;

  const headerList = await headers();
  const host = safeHost(
    headerList.get("x-forwarded-host") ?? headerList.get("host"),
  );
  const proto = safeProto(headerList.get("x-forwarded-proto"), "http");
  return host ? `${proto}://${host}` : "https://app.example.com";
}

export function originFromRequest(request: Request): string {
  const configured = fromConfig();
  if (configured) return configured;

  const forwardedHost = safeHost(request.headers.get("x-forwarded-host"));
  const proto = safeProto(request.headers.get("x-forwarded-proto"), "https");
  if (forwardedHost) return `${proto}://${forwardedHost}`;

  return new URL(request.url).origin;
}
