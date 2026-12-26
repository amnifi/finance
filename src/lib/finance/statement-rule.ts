import {
  buildGmailQuery,
  countRules,
  type MailGroup,
  parseMailGroup,
  ruleSenders,
} from "./mail-query";

/**
 * What a statement rule may hold, whom it trusts and what it searches. The
 * page, the actions and the reader all ask here, so they can't disagree.
 */

const SENDER_MAX = 254;
/** Under the search action’s limit, with room for the time window. */
const QUERY_MAX = 1900;
const LOCAL_PART = /^[a-z0-9._%+-]+$/;
const DOMAIN =
  /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$/;
/** Endings anyone can register under: naming one would trust them all. */
const SHARED_SUFFIXES = new Set([
  "ac.in",
  "bank.in",
  "co.in",
  "co.uk",
  "com.au",
  "edu.in",
  "fin.in",
  "firm.in",
  "gen.in",
  "gov.in",
  "ind.in",
  "mil.in",
  "net.in",
  "nic.in",
  "org.in",
  "res.in",
]);

/** Whether an address or domain is narrow enough to trust its mail. */
function isTrustable(sender: string): boolean {
  if (sender.length > SENDER_MAX) return false;
  const at = sender.indexOf("@");
  if (at >= 0 && !LOCAL_PART.test(sender.slice(0, at))) return false;
  const host = sender.slice(at + 1);
  return DOMAIN.test(host) && !SHARED_SUFFIXES.has(host);
}

/** Whether brackets and quotes close, so a raw query stays in its own group. */
function isClosed(raw: string): boolean {
  const open: string[] = [];
  let quoted = false;
  for (const char of raw) {
    if (char === '"') quoted = !quoted;
    else if (quoted) continue;
    else if (char === "(" || char === "{") open.push(char);
    else if (char === ")" && open.pop() !== "(") return false;
    else if (char === "}" && open.pop() !== "{") return false;
  }
  return !quoted && open.length === 0;
}

const rawQueriesClosed = (group: MailGroup): boolean =>
  group.children.every((child) =>
    child.type === "group"
      ? rawQueriesClosed(child)
      : child.field !== "raw" || isClosed(child.value),
  );

/**
 * The conditions that hold a value. `parseMailGroup` drops one it can't use,
 * which would quietly widen the rule.
 */
function countFilled(input: unknown): number {
  if (!input || typeof input !== "object") return 0;
  const { conditions, value } = input as Record<string, unknown>;
  if (Array.isArray(conditions)) {
    return conditions.reduce((sum, item) => sum + countFilled(item), 0);
  }
  return typeof value === "number" ||
    (typeof value === "string" && value.replace(/"/g, "").trim() !== "")
    ? 1
    : 0;
}

export const NEEDS_FROM =
  "Add a From condition with your bank’s address or domain, like alerts@example.com or example.com. Without one, anyone could send you a statement.";

/** A rule's conditions out of untrusted JSON, or why they can't be saved. */
export function parseStatementRule(
  input: unknown,
): { ok: true; group: MailGroup } | { ok: false; error: string } {
  const refuse = (error: string) => ({ ok: false as const, error });
  const group = parseMailGroup(input);
  if (!group) return refuse("Fill in at least one condition.");
  if (countRules(group) < countFilled(input)) {
    return refuse(
      "Some conditions can't be used: check their values, or use fewer.",
    );
  }
  const senders = ruleSenders(group);
  if (senders.length === 0) return refuse(NEEDS_FROM);
  const broad = senders.find((sender) => !isTrustable(sender));
  if (broad) {
    return refuse(
      `“${broad.slice(0, 80)}” in a From condition isn’t one bank’s address or domain. Use one like alerts@example.com or example.com.`,
    );
  }
  if (!rawQueriesClosed(group)) {
    return refuse(
      "A raw Gmail query has a bracket or quote that isn’t closed.",
    );
  }
  if (statementSearch(group).length > QUERY_MAX) {
    return refuse("That rule has too many conditions. Remove some.");
  }
  return { ok: true, group };
}

/**
 * The Gmail search for a rule's mail, without a time window. Bracketed, so an
 * OR among the conditions can't reach past them.
 */
export function statementSearch(group: MailGroup): string {
  return `(${buildGmailQuery(group)}) has:attachment filename:pdf`;
}

/** The addresses and domains whose verified mail a stored rule may read. */
export function statementSenders(conditions: unknown): string[] {
  const rule = parseStatementRule(conditions);
  return rule.ok ? ruleSenders(rule.group) : [];
}
