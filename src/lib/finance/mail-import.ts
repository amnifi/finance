import { BASE_CURRENCY, parseCurrency } from "./currencies";
import { parseAmount } from "./model";

/**
 * Turning a bank's email into a transaction, the parts that need neither
 * Gmail nor the AI model: reading an email down to plain text, checking what
 * the model claims against that text, and finding which of the owner's
 * accounts the email is about.
 *
 * The model is trusted for nothing it cannot be checked on. An amount is
 * kept only when that figure is printed in the email, and an account only
 * when its last four digits or UPI ID name exactly one of the owner's.
 */

/** Enough for any alert or receipt; statements beyond it are not transactions. */
export const EMAIL_TEXT_MAX = 3500;

const ENTITIES: Record<string, string> = {
  nbsp: " ",
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  "#39": "'",
  rsquo: "'",
  lsquo: "'",
  rdquo: '"',
  ldquo: '"',
  ndash: "-",
  mdash: "-",
  rupee: "₹",
  "#8377": "₹",
};

/**
 * The character a numeric entity names. The sender chose the number, so one
 * that names none (or NUL, which Postgres refuses) reads as a space.
 */
function characterFor(code: number): string {
  const valid =
    code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff);
  return valid ? String.fromCodePoint(code) : " ";
}

/** Mail HTML down to the words a person would read. */
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>|<\/(p|div|tr|li|h\d)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&([a-z]+|#\d+);/gi, (match, name: string) => {
      const known = ENTITIES[name.toLowerCase()];
      if (known) return known;
      if (name.startsWith("#")) {
        return characterFor(Number(name.slice(1)));
      }
      return match;
    })
    .replace(/[ \t\f\v]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .trim();
}

export function emailText(body: {
  text: string | null;
  html: string | null;
  snippet: string;
}): string {
  const raw = body.text?.trim()
    ? body.text
    : body.html
      ? htmlToText(body.html)
      : body.snippet;
  return raw.replace(/\s+\n/g, "\n").slice(0, EMAIL_TEXT_MAX);
}

/**
 * Every amount printed in `text`, in minor units. Indian grouping
 * (`1,23,456.00`) and plain figures read the same once commas between digits
 * are dropped.
 */
export function amountsIn(text: string): Set<number> {
  const found = new Set<number>();
  const plain = text.replace(/(\d),(?=\d)/g, "$1");
  for (const match of plain.matchAll(/\d+(?:\.\d{1,2})?/g)) {
    const minor = parseAmount(match[0]);
    if (minor !== null && minor > 0) found.add(minor);
  }
  return found;
}

export type Extracted = {
  /** In hundredths of `currency`, as printed. */
  amount: number;
  /** ISO 4217 code of `amount`; INR unless the email says otherwise. */
  currency: string;
  direction: "debit" | "credit";
  occurredAt: Date;
  last4: string | null;
  upiId: string | null;
  counterparty: string | null;
  reference: string | null;
  balanceAfter: number | null;
  description: string;
};

export type Extraction =
  | { ok: true; value: Extracted }
  | { ok: false; status: "skipped" | "failed"; reason: string };

function str(value: unknown, max: number): string | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const out = String(value).replace(/\s+/g, " ").trim().slice(0, max);
  return out && out.toLowerCase() !== "null" ? out : null;
}

function money(value: unknown): number | null {
  const raw = str(value, 30);
  if (!raw) return null;
  const minor = parseAmount(raw.replace(/^(rs\.?|[a-z]{3}|[$€£¥])\s*/i, ""));
  return minor !== null && minor > 0 ? minor : null;
}

/**
 * The currency the model read, as an ISO code. Indian bank alerts that say
 * nothing are in rupees, so anything unreadable is INR.
 */
export function readCurrency(value: unknown): string {
  return parseCurrency(str(value, 10)) ?? BASE_CURRENCY;
}

/**
 * A wall-clock `YYYY-MM-DD[THH:mm]` read in the finance time zone — what an
 * Indian bank prints. Null when it is not one.
 */
export function parseWallClock(value: string): Date | null {
  const match = value.match(
    /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::\d{2})?)?$/,
  );
  if (!match) return null;
  const [, y, mo, d, h = "12", mi = "00"] = match;
  // FINANCE_TIME_ZONE is IST, which has no daylight saving: a fixed offset
  // is exact all year.
  const date = new Date(`${y}-${mo}-${d}T${h}:${mi}:00+05:30`);
  return Number.isNaN(date.getTime()) ? null : date;
}

const DAY_MS = 86_400_000;

/**
 * Checks one entry of the model's answer against the email it describes.
 * `receivedAt` bounds the date: an alert is sent after the money moved, so a
 * date after it (or months before it) is the model misreading, and the
 * received time is used instead.
 */
export function readExtraction(
  raw: unknown,
  email: { text: string; subject: string; receivedAt: Date },
): Extraction {
  if (!raw || typeof raw !== "object") {
    return { ok: false, status: "failed", reason: "The AI model skipped it." };
  }
  const entry = raw as Record<string, unknown>;
  if (entry.transaction !== true) {
    return {
      ok: false,
      status: "skipped",
      reason: "Not a transaction alert.",
    };
  }
  const amount = money(entry.amount);
  if (amount === null) {
    return { ok: false, status: "failed", reason: "No amount was found." };
  }
  if (!amountsIn(`${email.subject}\n${email.text}`).has(amount)) {
    return {
      ok: false,
      status: "failed",
      reason: `The amount read (${(amount / 100).toFixed(2)}) is not printed in the email.`,
    };
  }
  const direction =
    entry.direction === "debit" || entry.direction === "credit"
      ? entry.direction
      : null;
  if (!direction) {
    return {
      ok: false,
      status: "failed",
      reason: "Could not tell money in from money out.",
    };
  }

  const stated = str(entry.date, 25);
  const parsed = stated ? parseWallClock(stated) : null;
  const received = email.receivedAt.getTime();
  const occurredAt =
    parsed &&
    parsed.getTime() <= received + DAY_MS &&
    parsed.getTime() >= received - 60 * DAY_MS
      ? parsed
      : email.receivedAt;

  const last4 = str(entry.account_last4, 10)?.replace(/\D/g, "").slice(-4);
  const upiId = str(entry.upi_id, 80)?.toLowerCase() ?? null;

  return {
    ok: true,
    value: {
      amount,
      currency: readCurrency(entry.currency),
      direction,
      occurredAt,
      last4: last4 && last4.length === 4 ? last4 : null,
      upiId: upiId?.includes("@") ? upiId : null,
      counterparty: str(entry.counterparty, 120),
      reference: str(entry.reference, 60),
      balanceAfter: money(entry.balance_after),
      description:
        str(entry.description, 140) ?? (email.subject.slice(0, 140) || "Email"),
    },
  };
}

export type MatchableAccount = {
  id: string;
  name: string;
  last4: string | null;
  institutionName: string | null;
};

export type MatchableInstrument = {
  id: string;
  accountId: string;
  identifier: string | null;
};

export type AccountMatch =
  | { ok: true; accountId: string; instrumentId: string | null }
  | { ok: false; reason: string };

/**
 * Which account an alert is about. A card or UPI ID (an instrument) names
 * its account directly; otherwise the account's own last four digits do.
 * Two accounts ending in the same digits at different banks are told apart
 * by the bank's name in the sender or subject; anything still ambiguous is
 * left for the person rather than guessed.
 */
export function matchAccount(
  extracted: Pick<Extracted, "last4" | "upiId">,
  accounts: readonly MatchableAccount[],
  instruments: readonly MatchableInstrument[],
  sender: string,
): AccountMatch {
  const known = new Set(accounts.map((a) => a.id));
  const candidates: { accountId: string; instrumentId: string | null }[] = [];

  if (extracted.upiId) {
    for (const i of instruments) {
      if (i.identifier?.toLowerCase() === extracted.upiId) {
        candidates.push({ accountId: i.accountId, instrumentId: i.id });
      }
    }
  }
  if (candidates.length === 0 && extracted.last4) {
    for (const i of instruments) {
      if (i.identifier?.replace(/\D/g, "").slice(-4) === extracted.last4) {
        candidates.push({ accountId: i.accountId, instrumentId: i.id });
      }
    }
    for (const a of accounts) {
      if (
        a.last4 === extracted.last4 &&
        !candidates.some((c) => c.accountId === a.id)
      ) {
        candidates.push({ accountId: a.id, instrumentId: null });
      }
    }
  }

  const usable = candidates.filter((c) => known.has(c.accountId));
  if (usable.length === 1) return { ok: true, ...usable[0] };

  const what = extracted.upiId
    ? `UPI ID ${extracted.upiId}`
    : extracted.last4
      ? `an account or card ending ${extracted.last4}`
      : null;
  if (!what) {
    return {
      ok: false,
      reason: "The email names no account or card number to match.",
    };
  }
  if (usable.length === 0) {
    return {
      ok: false,
      reason: `None of your accounts is ${what}. Add it in Accounts, then import again.`,
    };
  }

  const haystack = sender.toLowerCase();
  const byBank = usable.filter((c) => {
    const bank = accounts
      .find((a) => a.id === c.accountId)
      ?.institutionName?.toLowerCase()
      .split(/\s+/)[0];
    return bank ? haystack.includes(bank) : false;
  });
  if (byBank.length === 1) return { ok: true, ...byBank[0] };
  return {
    ok: false,
    reason: `More than one of your accounts is ${what}.`,
  };
}
