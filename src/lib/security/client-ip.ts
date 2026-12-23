import { isIP } from "node:net";

/**
 * Where a caller's address comes from, for the per-address limits on sign-in
 * and password resets. The app sits behind a proxy, so the address is only
 * ever a header, and only one the proxy sets itself can be believed: any
 * other can be written by the caller to dodge the limits.
 *
 * - `CLIENT_IP_HEADER`: the header the proxy sets. Default `x-forwarded-for`;
 *   `cf-connecting-ip` when every request comes through Cloudflare.
 * - `TRUSTED_PROXIES`: addresses or CIDR ranges of your own proxies, comma
 *   separated, when more than one sits in front. They are skipped from the
 *   right of the header. Without it a header listing several addresses is
 *   not believed, and those callers share one limit.
 */
export function clientIpOptions(env: Record<string, string | undefined>): {
  ipAddressHeaders: string[];
  trustedProxies?: string[];
} {
  const header =
    env.CLIENT_IP_HEADER?.trim().toLowerCase() || "x-forwarded-for";
  if (!/^[a-z0-9-]+$/.test(header)) {
    throw new Error(`CLIENT_IP_HEADER is not a header name: ${header}`);
  }
  const proxies = (env.TRUSTED_PROXIES ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
  for (const entry of proxies) {
    if (!isAddressOrRange(entry)) {
      throw new Error(
        `TRUSTED_PROXIES has an entry that is not an IP address or CIDR range: ${entry}`,
      );
    }
  }
  return {
    ipAddressHeaders: [header],
    ...(proxies.length > 0 ? { trustedProxies: proxies } : {}),
  };
}

function isAddressOrRange(entry: string): boolean {
  const [address, prefix, ...rest] = entry.split("/");
  const version = isIP(address);
  if (version === 0 || rest.length > 0) return false;
  if (prefix === undefined) return true;
  return /^\d+$/.test(prefix) && Number(prefix) <= (version === 4 ? 32 : 128);
}
