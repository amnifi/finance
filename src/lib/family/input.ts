import type { ActionResult } from "@/lib/actions";

/**
 * Server actions are reachable over RPC with whatever the caller sends, so
 * the family actions re-check every argument here before it reaches the
 * service. Each helper returns the clean value, or null when the input is
 * not what the type says it is.
 */

const ID_MAX = 128;
const TEXT_MAX = 320;

/** A non-empty string id of sensible length. */
export function parseId(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const id = value.trim();
  return id.length > 0 && id.length <= ID_MAX ? id : null;
}

/** Free text (a name or an email), trimmed. The service applies its own
 * stricter limits; this only guarantees a bounded string. */
export function parseText(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  return text.length <= TEXT_MAX ? text : null;
}

/** The only roles that can be given to someone; owner moves by transfer. */
export function parseAssignableRole(value: unknown): "admin" | "member" | null {
  return value === "admin" || value === "member" ? value : null;
}

export const BAD_REQUEST: ActionResult<never> = {
  ok: false,
  error: "That request wasn't valid. Reload the page and try again.",
};
