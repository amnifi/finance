/**
 * Domains that are reserved for documentation and testing (RFC 2606 and
 * 6761), or cannot be real mailboxes. Mail to them only bounces, so nothing
 * is sent and no alert is queued for them.
 */
const RESERVED = [
  "example.com",
  "example.net",
  "example.org",
  "example",
  "test",
  "invalid",
  "localhost",
];

/** True for an address whose domain can never be a real mailbox. */
export function isReservedEmail(address: string): boolean {
  const at = address.lastIndexOf("@");
  const domain = (at === -1 ? "" : address.slice(at + 1))
    .trim()
    .toLowerCase()
    .replace(/\.$/, "");
  if (!domain.includes(".")) return true;
  return RESERVED.some((r) => domain === r || domain.endsWith(`.${r}`));
}
