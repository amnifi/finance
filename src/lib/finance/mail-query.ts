/**
 * A Gmail search, built from fields instead of typed by hand.
 *
 * A query is a tree: a group joins its children with AND or OR, and a child
 * is either a rule (one field, one value) or another group. `buildGmailQuery`
 * turns the tree into the string Gmail's `q` parameter takes — the same
 * syntax as the search box and a filter's criteria — so anything built here
 * can be pasted into Gmail and gives the same result.
 *
 * Every Gmail search operator is a field here. Gmail's filter dialog is a
 * subset of them: From, To, Subject, Has the words, Doesn't have (a negated
 * rule), Size, Date within (newer_than), Has attachment and Don't include
 * chats (a negated `in:chats`).
 */

export type MailCombinator = "and" | "or";

/** What a field's value looks like, which decides its input and its syntax. */
export type MailFieldKind =
  | "text"
  | "address"
  | "choice"
  | "date"
  | "relative"
  | "size";

export type MailField =
  | "from"
  | "to"
  | "cc"
  | "bcc"
  | "deliveredto"
  | "list"
  | "subject"
  | "words"
  | "phrase"
  | "filename"
  | "label"
  | "in"
  | "is"
  | "has"
  | "category"
  | "after"
  | "before"
  | "newer_than"
  | "older_than"
  | "larger"
  | "smaller"
  | "rfc822msgid"
  | "raw";

export type MailFieldDefinition = {
  id: MailField;
  label: string;
  kind: MailFieldKind;
  /** Placeholder or hint for the value input. */
  hint?: string;
  /** For `choice`: the values Gmail accepts, with display labels. */
  choices?: readonly { value: string; label: string }[];
};

export const MAIL_FIELDS: readonly MailFieldDefinition[] = [
  { id: "from", label: "From", kind: "address", hint: "alerts@hdfcbank.net" },
  { id: "to", label: "To", kind: "address", hint: "me@example.com" },
  { id: "cc", label: "Cc", kind: "address" },
  { id: "bcc", label: "Bcc", kind: "address" },
  {
    id: "deliveredto",
    label: "Delivered to",
    kind: "address",
    hint: "alias@example.com",
  },
  { id: "list", label: "Mailing list", kind: "address", hint: "info@list" },
  { id: "subject", label: "Subject", kind: "text", hint: "debited" },
  {
    id: "words",
    label: "Has the words",
    kind: "text",
    hint: "transaction alert",
  },
  {
    id: "phrase",
    label: "Exact phrase",
    kind: "text",
    hint: "has been debited",
  },
  { id: "filename", label: "Attachment name", kind: "text", hint: "pdf" },
  { id: "label", label: "Label", kind: "text", hint: "bank" },
  {
    id: "in",
    label: "In folder",
    kind: "choice",
    choices: [
      { value: "anywhere", label: "Anywhere (incl. spam & trash)" },
      { value: "inbox", label: "Inbox" },
      { value: "sent", label: "Sent" },
      { value: "drafts", label: "Drafts" },
      { value: "snoozed", label: "Snoozed" },
      { value: "spam", label: "Spam" },
      { value: "trash", label: "Trash" },
      { value: "chats", label: "Chats" },
    ],
  },
  {
    id: "is",
    label: "Status",
    kind: "choice",
    choices: [
      { value: "unread", label: "Unread" },
      { value: "read", label: "Read" },
      { value: "starred", label: "Starred" },
      { value: "important", label: "Important" },
      { value: "snoozed", label: "Snoozed" },
      { value: "muted", label: "Muted" },
    ],
  },
  {
    id: "has",
    label: "Has",
    kind: "choice",
    choices: [
      { value: "attachment", label: "Attachment" },
      { value: "drive", label: "Drive file" },
      { value: "document", label: "Google Doc" },
      { value: "spreadsheet", label: "Google Sheet" },
      { value: "presentation", label: "Google Slides" },
      { value: "pdf", label: "PDF" },
      { value: "youtube", label: "YouTube video" },
      { value: "userlabels", label: "Any user label" },
      { value: "nouserlabels", label: "No user label" },
      { value: "yellow-star", label: "Yellow star" },
    ],
  },
  {
    id: "category",
    label: "Category",
    kind: "choice",
    choices: [
      { value: "primary", label: "Primary" },
      { value: "social", label: "Social" },
      { value: "promotions", label: "Promotions" },
      { value: "updates", label: "Updates" },
      { value: "forums", label: "Forums" },
      { value: "reservations", label: "Reservations" },
      { value: "purchases", label: "Purchases" },
    ],
  },
  { id: "after", label: "After date", kind: "date" },
  { id: "before", label: "Before date", kind: "date" },
  { id: "newer_than", label: "Newer than", kind: "relative" },
  { id: "older_than", label: "Older than", kind: "relative" },
  { id: "larger", label: "Larger than", kind: "size" },
  { id: "smaller", label: "Smaller than", kind: "size" },
  { id: "rfc822msgid", label: "Message-ID", kind: "text" },
  {
    id: "raw",
    label: "Raw Gmail query",
    kind: "text",
    hint: "from:(a OR b) -label:x",
  },
];

const FIELD_BY_ID = new Map(MAIL_FIELDS.map((field) => [field.id, field]));

export function mailField(id: MailField): MailFieldDefinition {
  const field = FIELD_BY_ID.get(id);
  if (!field) throw new Error(`unknown mail field: ${id}`);
  return field;
}

export const RELATIVE_UNITS = [
  { value: "d", label: "days" },
  { value: "m", label: "months" },
  { value: "y", label: "years" },
] as const;

export const SIZE_UNITS = [
  { value: "K", label: "KB" },
  { value: "M", label: "MB" },
] as const;

export type MailRule = {
  type: "rule";
  id: string;
  field: MailField;
  /** "Does not match": prefixes the term with `-`. */
  negate: boolean;
  value: string;
  /** `relative` and `size` only: the unit after the number. */
  unit?: string;
};

export type MailGroup = {
  type: "group";
  id: string;
  combinator: MailCombinator;
  children: (MailRule | MailGroup)[];
};

export type MailNode = MailRule | MailGroup;

/** Deep enough for any real search; bounds the recursion on input from the client. */
export const MAX_GROUP_DEPTH = 4;
export const MAX_RULES = 40;

/** Gmail has no escape for `"` inside a quoted term, so it is dropped. */
function clean(value: string): string {
  return value.replace(/"/g, "").replace(/\s+/g, " ").trim();
}

/** Quoted when it holds a space or a character Gmail would read as syntax. */
function term(value: string): string {
  return /[\s(){}:-]/.test(value) || /^OR$|^AND$/i.test(value)
    ? `"${value}"`
    : value;
}

function isDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value);
}

/** One rule as Gmail syntax, or null when it has nothing to search for yet. */
export function ruleToGmail(rule: MailRule): string | null {
  const field = FIELD_BY_ID.get(rule.field);
  if (!field) return null;
  const value = clean(rule.value);
  if (!value) return null;

  let out: string;
  switch (field.kind) {
    case "address":
    case "text": {
      if (field.id === "raw") {
        // Grouped so its own ORs cannot leak into the surrounding AND.
        out = `(${rule.value.trim()})`;
      } else if (field.id === "phrase") {
        out = `"${value}"`;
      } else if (field.id === "words") {
        out = value.includes(" ") ? `(${value})` : term(value);
      } else {
        out = `${field.id}:${term(value)}`;
      }
      break;
    }
    case "choice": {
      if (!field.choices?.some((choice) => choice.value === value)) return null;
      out = `${field.id}:${value}`;
      break;
    }
    case "date": {
      if (!isDate(value)) return null;
      out = `${field.id}:${value.replaceAll("-", "/")}`;
      break;
    }
    case "relative": {
      const unit = RELATIVE_UNITS.find((u) => u.value === rule.unit)?.value;
      if (!/^\d+$/.test(value) || !unit) return null;
      out = `${field.id}:${Number(value)}${unit}`;
      break;
    }
    case "size": {
      const unit = SIZE_UNITS.find((u) => u.value === rule.unit)?.value;
      if (!/^\d+$/.test(value) || !unit) return null;
      out = `${field.id}:${Number(value)}${unit}`;
      break;
    }
  }
  return rule.negate ? `-${out}` : out;
}

/**
 * The tree as one Gmail query. AND is Gmail's implicit space; OR is spelled
 * out. A nested group is parenthesised so it binds as a unit, and empty rules
 * and groups drop out rather than leaving `()` or a dangling `OR` behind.
 */
export function buildGmailQuery(group: MailGroup): string {
  return groupParts(group, 0).join(group.combinator === "or" ? " OR " : " ");
}

function groupParts(group: MailGroup, depth: number): string[] {
  if (depth > MAX_GROUP_DEPTH) return [];
  const parts: string[] = [];
  for (const child of group.children) {
    if (child.type === "rule") {
      const part = ruleToGmail(child);
      if (part) parts.push(part);
      continue;
    }
    const inner = groupParts(child, depth + 1);
    if (inner.length === 1) parts.push(inner[0]);
    else if (inner.length > 1) {
      parts.push(`(${inner.join(child.combinator === "or" ? " OR " : " ")})`);
    }
  }
  return parts;
}

export function countRules(group: MailGroup): number {
  return group.children.reduce(
    (sum, child) => sum + (child.type === "rule" ? 1 : countRules(child)),
    0,
  );
}

function newNodeId(): string {
  return Math.random().toString(36).slice(2, 10);
}

export function newRule(field: MailField = "from"): MailRule {
  const kind = mailField(field).kind;
  return {
    type: "rule",
    id: newNodeId(),
    field,
    negate: false,
    value:
      kind === "choice" ? (mailField(field).choices?.[0]?.value ?? "") : "",
    unit: kind === "relative" ? "d" : kind === "size" ? "M" : undefined,
  };
}

export function newGroup(combinator: MailCombinator = "and"): MailGroup {
  return { type: "group", id: newNodeId(), combinator, children: [newRule()] };
}

/**
 * The compact shape the AI model reads and writes: no ids, `not` instead of
 * `negate`, and a group told apart from a condition by having `conditions`.
 */
export type AiMailCondition =
  | { field: string; value: string; not?: boolean; unit?: string }
  | { combinator: string; conditions: AiMailCondition[] };

export function toAiShape(group: MailGroup): AiMailCondition {
  return {
    combinator: group.combinator,
    conditions: group.children.map((child) =>
      child.type === "group"
        ? toAiShape(child)
        : {
            field: child.field,
            value: child.value,
            ...(child.negate ? { not: true } : {}),
            ...(child.unit ? { unit: child.unit } : {}),
          },
    ),
  };
}

export const MAIL_VALUE_MAX = 300;

/**
 * Reads a query tree out of untrusted JSON — a model's answer. Anything that
 * would not survive `ruleToGmail` is dropped rather than repaired, so what
 * lands in the builder is always something the person can see and edit:
 * an unknown field, a folder Gmail does not have, a date in the wrong form.
 * Depth and rule count are capped the same as in the builder.
 */
export function parseMailGroup(input: unknown): MailGroup | null {
  const budget = { rules: MAX_RULES };
  const group = parseGroup(input, 0, budget);
  return group && group.children.length > 0 ? group : null;
}

function parseGroup(
  input: unknown,
  depth: number,
  budget: { rules: number },
): MailGroup | null {
  if (!input || typeof input !== "object" || depth >= MAX_GROUP_DEPTH) {
    return null;
  }
  const raw = input as { combinator?: unknown; conditions?: unknown };
  if (!Array.isArray(raw.conditions)) return null;
  const children: MailNode[] = [];
  for (const item of raw.conditions) {
    if (item && typeof item === "object" && "conditions" in item) {
      const nested = parseGroup(item, depth + 1, budget);
      if (nested && nested.children.length > 0) children.push(nested);
      continue;
    }
    if (budget.rules <= 0) break;
    const rule = parseRule(item);
    if (rule) {
      children.push(rule);
      budget.rules--;
    }
  }
  return {
    type: "group",
    id: newNodeId(),
    combinator: raw.combinator === "or" ? "or" : "and",
    children,
  };
}

function parseRule(input: unknown): MailRule | null {
  if (!input || typeof input !== "object") return null;
  const raw = input as {
    field?: unknown;
    value?: unknown;
    not?: unknown;
    unit?: unknown;
  };
  if (
    typeof raw.field !== "string" ||
    !FIELD_BY_ID.has(raw.field as MailField)
  ) {
    return null;
  }
  const field = mailField(raw.field as MailField);
  let value =
    typeof raw.value === "number"
      ? String(raw.value)
      : typeof raw.value === "string"
        ? raw.value.trim().slice(0, MAIL_VALUE_MAX)
        : "";
  let unit = typeof raw.unit === "string" ? raw.unit : undefined;

  if (field.kind === "relative" || field.kind === "size") {
    // "7d" or "5M" in one string, the way Gmail writes it.
    const joined = value.match(/^(\d+)\s*([a-z])b?$/i);
    if (joined) {
      value = joined[1];
      unit = joined[2];
    }
    // "days", "MB" and "kb" all come down to Gmail's one-letter unit.
    const letter = unit?.trim().charAt(0);
    unit =
      field.kind === "relative" ? letter?.toLowerCase() : letter?.toUpperCase();
  } else if (field.kind === "date") {
    value = value.replaceAll("/", "-");
  } else if (field.kind === "choice") {
    value = value.toLowerCase();
  }

  const rule: MailRule = {
    type: "rule",
    id: newNodeId(),
    field: field.id,
    negate: raw.not === true,
    value,
    unit: field.kind === "relative" || field.kind === "size" ? unit : undefined,
  };
  return ruleToGmail(rule) ? rule : null;
}

const SENDER = /^(?:[^\s@]+@)?[a-z0-9-]+(?:\.[a-z0-9-]+)+$/;

/**
 * The addresses and domains a rule names in its From conditions, wherever
 * they sit in the tree. Words ("HDFC Bank"), exclusions and raw Gmail syntax
 * don't count: they don't say whose mail the owner trusts.
 */
export function ruleSenders(group: MailGroup): string[] {
  return group.children.flatMap((child) => {
    if (child.type === "group") return ruleSenders(child);
    if (child.field !== "from" || child.negate) return [];
    const value = clean(child.value).toLowerCase().replace(/^\*?@/, "");
    return SENDER.test(value) ? [value] : [];
  });
}

/** Whether `address` is one of `senders`, or at a domain among them. */
export function senderNamed(
  address: string,
  senders: readonly string[],
): boolean {
  const host = address.slice(address.lastIndexOf("@") + 1);
  return senders.some((sender) =>
    sender.includes("@")
      ? sender === address
      : host === sender || host.endsWith(`.${sender}`),
  );
}

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

/** "Attachment" reads as "attachment" mid-sentence; "PDF" stays "PDF". */
function lowerFirst(text: string): string {
  return /^[A-Z][a-z]/.test(text)
    ? text.charAt(0).toLowerCase() + text.slice(1)
    : text;
}

/** One rule as a phrase, or null when it has nothing to search for yet. */
function describeRule(rule: MailRule): string | null {
  if (!ruleToGmail(rule)) return null;
  const field = mailField(rule.field);
  const value = clean(rule.value);
  const not = rule.negate;
  const quoted = `“${value}”`;

  switch (field.kind) {
    case "address": {
      const lead =
        field.id === "deliveredto"
          ? "delivered to"
          : field.id === "list"
            ? "on the mailing list"
            : field.id;
      return `${not ? "not " : ""}${lead} ${value}`;
    }
    case "text": {
      if (field.id === "subject") {
        return `subject ${not ? "doesn’t have" : "has"} ${quoted}`;
      }
      if (field.id === "words")
        return `${not ? "doesn’t have" : "has"} ${quoted}`;
      if (field.id === "phrase") {
        return `${not ? "doesn’t have" : "has"} the phrase ${quoted}`;
      }
      if (field.id === "filename") {
        return `${not ? "no attachment" : "attachment"} named ${quoted}`;
      }
      if (field.id === "label")
        return `${not ? "not labelled" : "labelled"} ${quoted}`;
      if (field.id === "rfc822msgid")
        return `${not ? "not " : ""}message ID ${value}`;
      return `${not ? "doesn’t match" : "matches"} Gmail query ${quoted}`;
    }
    case "choice": {
      const label =
        field.choices?.find((c) => c.value === value)?.label ?? value;
      const shown = lowerFirst(label);
      if (field.id === "in") return `${not ? "not in" : "in"} ${shown}`;
      if (field.id === "category") {
        return `${not ? "not in" : "in"} the ${shown} category`;
      }
      if (field.id === "is") return `${not ? "isn’t" : "is"} ${shown}`;
      return `${not ? "doesn’t have" : "has"} ${shown}`;
    }
    case "date": {
      const [year, month, day] = value.split("-").map(Number);
      const shown = `${day} ${MONTHS[month - 1] ?? ""} ${year}`.replace(
        "  ",
        " ",
      );
      return `${not ? "not " : ""}${field.id} ${shown}`;
    }
    case "relative": {
      const unit =
        RELATIVE_UNITS.find((u) => u.value === rule.unit)?.label ?? "";
      const amount = Number(value);
      const shownUnit = amount === 1 ? unit.replace(/s$/, "") : unit;
      const lead = field.id === "newer_than" ? "newer than" : "older than";
      return `${not ? "not " : ""}${lead} ${amount} ${shownUnit}`;
    }
    case "size": {
      const unit = SIZE_UNITS.find((u) => u.value === rule.unit)?.label ?? "";
      const lead = field.id === "larger" ? "larger than" : "smaller than";
      return `${not ? "not " : ""}${lead} ${Number(value)} ${unit}`;
    }
  }
}

function describeParts(group: MailGroup, depth: number): string[] {
  if (depth > MAX_GROUP_DEPTH) return [];
  const parts: string[] = [];
  for (const child of group.children) {
    if (child.type === "rule") {
      const part = describeRule(child);
      if (part) parts.push(part);
      continue;
    }
    const inner = describeParts(child, depth + 1);
    if (inner.length === 1) parts.push(inner[0]);
    else if (inner.length > 1) {
      parts.push(
        `(${inner.join(child.combinator === "or" ? " or " : " and ")})`,
      );
    }
  }
  return parts;
}

/**
 * The tree as a sentence a person can read at a glance — "From
 * alerts@hdfcbank.net and subject has “debited”". Mirrors `buildGmailQuery`:
 * empty rules and groups drop out, a nested group is parenthesised, and a
 * tree with nothing in it matches every email.
 */
export function describeMailGroup(group: MailGroup): string {
  const parts = describeParts(group, 0);
  if (parts.length === 0) return "Every email";
  if (parts.length === 1)
    return parts[0].charAt(0).toUpperCase() + parts[0].slice(1);
  if (group.combinator === "or") return `Any of: ${parts.join(" or ")}`;
  const joined = parts.join(" and ");
  return joined.charAt(0).toUpperCase() + joined.slice(1);
}
