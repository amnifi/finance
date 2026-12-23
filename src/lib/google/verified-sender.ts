/**
 * Who an email is really from. Anyone can write a bank's address in From;
 * Gmail records whether the message passed that domain's DMARC policy in an
 * `Authentication-Results` header it adds on arrival.
 *
 * Everything else in the message is the sender's to choose, including
 * further `Authentication-Results` headers and parts of the text Gmail
 * quotes in its own (the envelope sender), so anything unusual reads as not
 * verified.
 */

type Header = { name: string; value: string };

const GMAIL = "mx.google.com";
const DOMAIN = "[a-z0-9-]+(?:\\.[a-z0-9-]+)+";

function all(headers: readonly Header[], name: string): string[] {
  return headers
    .filter((h) => h.name.toLowerCase() === name)
    .map((h) => h.value);
}

/** The one address in a From header, lower case, or null. */
function fromAddress(value: string): string | null {
  const bare = value.replace(/"(?:[^"\\]|\\.)*"/g, " ");
  const angled = [...bare.matchAll(/<([^<>]*)>/g)];
  if (angled.length > 1) return null;
  const address = (angled[0]?.[1] ?? bare).trim().toLowerCase();
  return new RegExp(`^[^\\s@<>,;:"()\\\\]+@${DOMAIN}$`).test(address)
    ? address
    : null;
}

/** The domain Gmail's own DMARC check passed, or null. */
function dmarcDomain(value: string): string | null {
  // A DKIM signature fragment is the only thing Gmail quotes in normal mail.
  // Any other quote or escape is sender text that could imitate a result.
  const plain = value.replace(/header\.b="[A-Za-z0-9+/=]*"/g, "").trim();
  if (/["\\]/.test(plain)) return null;
  if (plain.split(";")[0].trim().toLowerCase() !== GMAIL) return null;
  if ((plain.match(/dmarc\s*=/gi) ?? []).length !== 1) return null;
  const match = plain.match(
    new RegExp(
      `;\\s*dmarc=pass(?:\\s+\\([^()]*\\))?\\s+header\\.from=(${DOMAIN})\\s*(?:;|$)`,
      "i",
    ),
  );
  return match ? match[1].toLowerCase() : null;
}

/**
 * The sender's address when Gmail verified it, else null. `headers` must be
 * in the order the message holds them: each server adds its own on top, so
 * the first `Authentication-Results` is Gmail's.
 */
export function verifiedSender(headers: readonly Header[]): string | null {
  const from = all(headers, "from");
  if (from.length !== 1) return null;
  const address = fromAddress(from[0]);
  const domain = dmarcDomain(all(headers, "authentication-results")[0] ?? "");
  if (!address || !domain) return null;
  const host = address.slice(address.lastIndexOf("@") + 1);
  return host === domain || host.endsWith(`.${domain}`) ? address : null;
}
