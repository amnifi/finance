import { AiUnavailableError, chat, parseJsonAnswer } from "@/lib/ai/chat";
import type { FinanceTransactionSource } from "@/lib/db/schema/finance";
import { type CategoryLike, categoryPath } from "./categories";
import {
  MAIL_FIELDS,
  type MailGroup,
  parseMailGroup,
  toAiShape,
} from "./mail-query";
import { formatMoney } from "./model";

/**
 * What the AI model is asked about finance. Only what a question needs is
 * sent: a transaction's wording, direction and amount, never an account
 * number or the owner's name.
 */

export type AiCategorizeInput = {
  id: string;
  description: string;
  counterparty: string | null;
  direction: "debit" | "credit";
  amount: number;
};

/** How many transactions one request asks about. */
export const AI_BATCH = 40;

/**
 * Files each transaction under one of the owner's categories, or none when
 * the model can't tell. Answers naming a category that doesn't exist, or one
 * of the wrong kind for the direction, are dropped.
 */
export async function aiCategorize(
  rows: readonly AiCategorizeInput[],
  categories: readonly CategoryLike[],
): Promise<Map<string, string>> {
  const leaves = categories.map((c) => ({
    id: c.id,
    path: categoryPath(categories, c.id).join(" > "),
    kind: c.kind,
  }));
  const answer = await chat(
    [
      {
        role: "system",
        content:
          "You file personal bank transactions from India under the user's own categories. " +
          'Answer with JSON only: {"results":[{"id":"<transaction id>","category":"<category id or null>"}]}. ' +
          "Pick the most specific category that fits. Money out never goes under an income category. " +
          "Use null when you are not reasonably sure.",
      },
      {
        role: "user",
        content: JSON.stringify({
          categories: leaves,
          transactions: rows.map((r) => ({
            id: r.id,
            text: [r.counterparty, r.description].filter(Boolean).join(" | "),
            direction: r.direction === "debit" ? "money out" : "money in",
            amount: formatMoney(r.amount),
          })),
        }),
      },
    ],
    { json: true, maxTokens: 60 * rows.length + 200 },
  );
  const parsed = parseJsonAnswer(answer) as {
    results?: { id?: unknown; category?: unknown }[];
  } | null;
  const byId = new Map(categories.map((c) => [c.id, c]));
  const wanted = new Map(rows.map((r) => [r.id, r]));
  const filed = new Map<string, string>();
  for (const result of parsed?.results ?? []) {
    if (typeof result.id !== "string" || typeof result.category !== "string") {
      continue;
    }
    const row = wanted.get(result.id);
    const category = byId.get(result.category);
    if (!row || !category) continue;
    if (row.direction === "debit" && category.kind === "income") continue;
    filed.set(row.id, category.id);
  }
  return filed;
}

/** A few sentences on a cycle, from figures the page already shows. */
export async function aiCycleSummary(facts: Record<string, unknown>) {
  return chat(
    [
      {
        role: "system",
        content:
          "You are a frank, practical personal-finance coach for someone in India who wants to spend less and save more. " +
          "Given one pay cycle's figures, write at most five short sentences: what went well, the one or two biggest problems, " +
          "and one concrete change for next cycle with a rupee figure. No greetings, no lists, no markdown.",
      },
      { role: "user", content: JSON.stringify(facts) },
    ],
    { maxTokens: 400 },
  );
}

export type AiFindingKind = "save" | "watch" | "good";

export type AiFinding = {
  kind: AiFindingKind;
  title: string;
  detail: string;
  /** Paise a month the change would free up, when the model named a figure. */
  monthlySaving: number | null;
};

export type AiInsights = { headline: string; findings: AiFinding[] };

const FINDING_KINDS = new Set<AiFindingKind>(["save", "watch", "good"]);
const MAX_FINDINGS = 5;

const COACH =
  "You are a frank, practical personal-finance coach for someone in India who wants to spend less and save more. " +
  "You only know the figures you are given; never invent a payee, category or amount. Amounts are in rupees.";

const text = (value: unknown, max: number) =>
  typeof value === "string" ? value.trim().slice(0, max) : "";

/**
 * A short, ranked read of the insights page: what to cut, what to keep an
 * eye on, what is going well. Malformed findings are dropped rather than
 * shown half-filled.
 */
export async function aiInsights(
  facts: Record<string, unknown>,
): Promise<AiInsights> {
  const answer = await chat(
    [
      {
        role: "system",
        content:
          `${COACH} ` +
          "Read the spending figures and answer with JSON only: " +
          '{"headline":"<one sentence, the single most useful thing to know>",' +
          '"findings":[{"kind":"save|watch|good","title":"<at most 8 words>",' +
          '"detail":"<one or two sentences naming the payee or category and the figure>",' +
          '"monthlySaving":<rupees a month the change frees up, or null>}]}. ' +
          `Give at most ${MAX_FINDINGS} findings, biggest money first. ` +
          '"save" is a concrete cut, "watch" is a trend or risk, "good" is something going well. ' +
          "Treat payments the owner chose to keep as wanted; flag any charged after cancelling.",
      },
      { role: "user", content: JSON.stringify(facts) },
    ],
    { json: true, maxTokens: 900 },
  );
  const parsed = parseJsonAnswer(answer) as {
    headline?: unknown;
    findings?: unknown;
  } | null;
  const findings: AiFinding[] = [];
  for (const raw of Array.isArray(parsed?.findings) ? parsed.findings : []) {
    const f = raw as Record<string, unknown>;
    const kind = f.kind as AiFindingKind;
    const title = text(f.title, 80);
    const detail = text(f.detail, 400);
    if (!FINDING_KINDS.has(kind) || !title || !detail) continue;
    const rupees = Number(f.monthlySaving);
    findings.push({
      kind,
      title,
      detail,
      monthlySaving:
        f.monthlySaving != null && Number.isFinite(rupees) && rupees > 0
          ? Math.round(rupees) * 100
          : null,
    });
    if (findings.length === MAX_FINDINGS) break;
  }
  const headline = text(parsed?.headline, 300);
  if (!headline && findings.length === 0) {
    throw new AiUnavailableError("The AI model's answer could not be read.");
  }
  return { headline, findings };
}

/** Answers one question about the owner's spending from the same figures. */
export async function aiAskInsights(
  facts: Record<string, unknown>,
  question: string,
): Promise<string> {
  return chat(
    [
      {
        role: "system",
        content:
          `${COACH} ` +
          "Answer the owner's question from the figures in at most four short sentences, with rupee amounts where they help. " +
          "If the figures cannot answer it, say what is missing. No greetings, no markdown.",
      },
      {
        role: "user",
        content: JSON.stringify({ figures: facts, question }),
      },
    ],
    { maxTokens: 400 },
  );
}

export type AiMailQuery = { query: MailGroup; explanation: string };

/** The field catalogue as the model sees it: ids, kinds and allowed values. */
function mailFieldGuide(): string {
  return MAIL_FIELDS.map((field) => {
    const values =
      field.kind === "choice"
        ? ` one of ${field.choices?.map((c) => c.value).join("|")}`
        : field.kind === "date"
          ? " YYYY-MM-DD"
          : field.kind === "relative"
            ? ' whole number, unit "d"|"m"|"y"'
            : field.kind === "size"
              ? ' whole number, unit "K"|"M"'
              : "";
    return `- ${field.id} (${field.label}):${values || " text"}`;
  }).join("\n");
}

/**
 * Turns a plain-language request into a Gmail query tree the builder can
 * show and the person can edit before searching. Only the request, the
 * current tree and today's date are sent — never a message from the mailbox.
 * Returns null when the answer holds no condition Gmail would accept.
 */
export async function aiBuildMailQuery(input: {
  request: string;
  current: MailGroup | null;
  today: string;
}): Promise<AiMailQuery | null> {
  const answer = await chat(
    [
      {
        role: "system",
        content:
          "You turn a request about finding emails into a Gmail search, written as a condition tree for a query builder. " +
          "The user is in India; banks send transaction alerts, statements and OTPs by email. " +
          'Answer with JSON only: {"query":<group>,"explanation":"<one short sentence>"}. ' +
          'A group is {"combinator":"and"|"or","conditions":[...]}; each condition is either a group or ' +
          '{"field":"<id>","value":"<value>","not":true|false,"unit":"<unit, only for relative and size fields>"}. ' +
          'Nest groups at most 3 deep. Use "not" for exclusions. Use the fewest conditions that answer the request. ' +
          "Prefer real sender domains (e.g. from hdfcbank.net) over guessing full addresses, and subject or words for wording. " +
          "Use the raw field only when no other field can express it. " +
          'When "current" is given and the request reads as a change ("also", "exclude", "only"), edit that tree; otherwise start fresh. ' +
          `Fields:\n${mailFieldGuide()}`,
      },
      {
        role: "user",
        content: JSON.stringify({
          today: input.today,
          current: input.current ? toAiShape(input.current) : null,
          request: input.request,
        }),
      },
    ],
    { json: true, maxTokens: 700 },
  );
  const parsed = parseJsonAnswer(answer) as {
    query?: unknown;
    explanation?: unknown;
  } | null;
  const query = parseMailGroup(parsed?.query);
  if (!query) return null;
  return {
    query,
    explanation:
      typeof parsed?.explanation === "string"
        ? parsed.explanation.slice(0, 300)
        : "",
  };
}

export type AiMailInput = {
  id: string;
  from: string;
  subject: string;
  /** When Gmail received it, as `YYYY-MM-DDTHH:mm` in IST. */
  received: string;
  text: string;
};

/** How many emails one extraction request carries. */
export const AI_MAIL_BATCH = 8;

/**
 * Reads transaction details out of bank and payment emails. The answer is
 * raw: each entry is checked against its email by `readExtraction` before
 * anything is recorded. Returns entries keyed by email id.
 */
export async function aiExtractTransactions(
  emails: readonly AiMailInput[],
): Promise<Map<string, unknown>> {
  const answer = await chat(
    [
      {
        role: "system",
        content:
          "You read Indian bank, card and UPI emails and pull out the money movement each one reports. " +
          'Answer with JSON only: {"results":[{"id":"<email id>","transaction":true|false,' +
          '"amount":"<number as printed, no currency>","currency":"<ISO 4217 code of amount, e.g. INR, USD, AED>",' +
          '"direction":"debit"|"credit",' +
          '"date":"YYYY-MM-DDTHH:mm when the money moved, IST, or null",' +
          '"account_last4":"<last 4 digits of the OWNER\'s account or card, or null>",' +
          '"upi_id":"<the OWNER\'s own UPI ID if printed, else null>",' +
          '"counterparty":"<merchant, payee or payer name or their UPI ID, or null>",' +
          '"reference":"<bank or UPI reference / RRN, or null>",' +
          '"balance_after":"<available balance after, or null>",' +
          '"description":"<under 60 chars, e.g. UPI to Swiggy>"}]}. ' +
          "transaction is true only for a completed debit, credit, card spend, refund, salary, ATM withdrawal or bill payment. " +
          "It is false for OTPs, statements, offers, reminders, failed or declined payments, and mandates not yet charged. " +
          "debit: money left the owner's account or was spent on their card. credit: money arrived, a refund, or a payment towards their card. " +
          "Copy the amount of the transaction itself, never the balance or a limit. " +
          "currency is INR for ₹, Rs or INR; for a charge in a foreign currency give that currency, " +
          "but when the email also prints the rupee amount charged, give that rupee amount and INR. Dates in emails are day-first (05-10-26 is 5 October 2026). " +
          "Use null instead of guessing. One result per email id.",
      },
      {
        role: "user",
        content: JSON.stringify({ emails }),
      },
    ],
    { json: true, maxTokens: 190 * emails.length + 200 },
  );
  const parsed = parseJsonAnswer(answer) as { results?: unknown } | null;
  const byId = new Map<string, unknown>();
  if (!Array.isArray(parsed?.results)) return byId;
  const wanted = new Set(emails.map((e) => e.id));
  for (const result of parsed.results) {
    const id = (result as { id?: unknown } | null)?.id;
    if (typeof id === "string" && wanted.has(id) && !byId.has(id)) {
      byId.set(id, result);
    }
  }
  return byId;
}

export type AiReviewItem = {
  id: string;
  /** `YYYY-MM-DDTHH:mm` in IST; `T00:00` usually means no time was kept. */
  when: string;
  text: string;
  direction: "debit" | "credit";
  amount: number;
  /** A stand-in such as "A1", never the account's name or number. */
  account: string | null;
  source: FinanceTransactionSource;
};

export type AiReviewInput = {
  duplicateGroups: { group: string; items: AiReviewItem[] }[];
  transactions: (AiReviewItem & {
    /** Earlier payments to the same payee and their usual amount. */
    payeeHistory: { count: number; usual: number } | null;
    /** What the rules already noticed. */
    signals: string[];
  })[];
};

export type AiReviewResult = {
  duplicates: Map<string, { duplicate: boolean; reason: string }>;
  flags: Map<string, { level: "high" | "medium"; reason: string }>;
};

/** How many transactions one review request carries. */
export const AI_REVIEW_LIMIT = 150;
const MAX_AI_FLAGS = 10;

const item = (row: AiReviewItem) => ({
  id: row.id,
  when: row.when,
  text: row.text,
  direction: row.direction === "debit" ? "money out" : "money in",
  amount: formatMoney(row.amount),
  account: row.account,
  source:
    row.source === "gmail"
      ? "bank email"
      : row.source === "statement"
        ? "bank statement"
        : "typed by owner",
});

/**
 * Judges which candidate groups are one payment recorded twice, and which
 * recent payments are worth the owner's second look. Only wording, amounts,
 * times and a stand-in for the account are sent. Answers naming a group or
 * transaction that was not asked about are dropped.
 */
export async function aiReviewTransactions(
  input: AiReviewInput,
): Promise<AiReviewResult> {
  const answer = await chat(
    [
      {
        role: "system",
        content:
          "You check a person's bank transactions in India for mistakes and for anything that looks wrong. " +
          'Answer with JSON only: {"duplicates":[{"group":"<group id>","duplicate":true|false,"reason":"<one short sentence>"}],' +
          '"suspicious":[{"id":"<transaction id>","level":"high"|"medium","reason":"<one short sentence>"}]}. ' +
          "duplicateGroups: each group holds rows on one account with the same amount within three days. " +
          "Say duplicate only when they are the same payment recorded twice, for example the owner typed it and a bank email also imported it, " +
          "or two alerts for one transfer whose wording differs. Payments to different people, or two genuine purchases, are not duplicates. " +
          "Answer every group. " +
          "transactions: flag only what a careful person would want to check: a payee or merchant they have never paid for a large sum, " +
          "an amount far above what that payee usually charges, several charges in a short time, fees or penalties, foreign charges, " +
          "or wording that suggests fraud, a failed payment that was still charged, or a refund that never came. " +
          "Also flag an amount that is implausible for its payee, which usually means it was misread. " +
          "Salary, rent, regular bills, subscriptions at their usual amount and small everyday spends are normal. " +
          "History is often short, so a new payee alone is no reason to flag anything under ₹5,000. " +
          `Flag at most ${MAX_AI_FLAGS}, fewer is better, and none when nothing stands out. ` +
          '"high" only for likely fraud, a misread amount or a real loss. Use only the ids given; never invent amounts or payees.',
      },
      {
        role: "user",
        content: JSON.stringify({
          duplicateGroups: input.duplicateGroups.map((g) => ({
            group: g.group,
            items: g.items.map(item),
          })),
          transactions: input.transactions.map((t) => ({
            ...item(t),
            payeeHistory: t.payeeHistory
              ? {
                  earlierPayments: t.payeeHistory.count,
                  usual:
                    t.payeeHistory.count > 0
                      ? formatMoney(t.payeeHistory.usual)
                      : null,
                }
              : null,
            signals: t.signals.length > 0 ? t.signals : undefined,
          })),
        }),
      },
    ],
    {
      json: true,
      maxTokens: 50 * input.duplicateGroups.length + 60 * MAX_AI_FLAGS + 200,
    },
  );
  const parsed = parseJsonAnswer(answer) as {
    duplicates?: unknown;
    suspicious?: unknown;
  } | null;
  if (!parsed) {
    throw new AiUnavailableError("The AI model's answer could not be read.");
  }

  const groups = new Set(input.duplicateGroups.map((g) => g.group));
  const duplicates: AiReviewResult["duplicates"] = new Map();
  for (const raw of Array.isArray(parsed.duplicates) ? parsed.duplicates : []) {
    const d = raw as Record<string, unknown>;
    if (typeof d.group !== "string" || !groups.has(d.group)) continue;
    if (typeof d.duplicate !== "boolean") continue;
    duplicates.set(d.group, {
      duplicate: d.duplicate,
      reason: text(d.reason, 200),
    });
  }

  const ids = new Set(input.transactions.map((t) => t.id));
  const flags: AiReviewResult["flags"] = new Map();
  for (const raw of Array.isArray(parsed.suspicious) ? parsed.suspicious : []) {
    const s = raw as Record<string, unknown>;
    const reason = text(s.reason, 200);
    if (typeof s.id !== "string" || !ids.has(s.id) || !reason) continue;
    flags.set(s.id, { level: s.level === "high" ? "high" : "medium", reason });
    if (flags.size === MAX_AI_FLAGS) break;
  }
  return { duplicates, flags };
}
