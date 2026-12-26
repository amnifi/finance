import type { AccountChoice } from "./batch";
import {
  type AiMailCondition,
  describeMailGroup,
  parseMailGroup,
  senderNamed,
} from "./mail-query";
import { parseStatementRule } from "./statement-rule";

/**
 * Guided setup: a small sample of mail in, suggested bank rules out. Pure, so
 * the page, the action and the tools share one answer.
 *
 * Mail is written by strangers and the model reads some of it, so neither is
 * trusted. The model only points at a sender in the sample and at words those
 * emails really hold; every condition is built and checked here.
 */

export type DiscoveryKind = "alerts" | "statements";
export const DISCOVERY_GOALS = ["alerts", "statements", "both"] as const;
export type DiscoveryGoal = (typeof DISCOVERY_GOALS)[number];

export const kindsOf = (goal: DiscoveryGoal): DiscoveryKind[] =>
  goal === "both" ? ["alerts", "statements"] : [goal];

/** Emails one search lists, and how many searches one kind may take. */
export const SAMPLE_PAGE = 15;
export const SAMPLE_ROUNDS = 3;
export const SAMPLE_MAX = SAMPLE_PAGE * SAMPLE_ROUNDS;
/** Senders of one kind looked at, and suggested. */
const SENDERS_MAX = 20;
export const SUGGESTIONS_MAX = 6;
const PHRASES_MAX = 3;
const PHRASE_WORDS_MAX = 6;
const BANK_MAX = 40;
const PREVIEWS_MAX = 3;
/** Entries of the model's answer looked at. */
const ANSWER_MAX = 200;
const SUBJECT_MAX = 160;

/** What each kind looks for. Gmail leaves spam and trash out by itself. */
export const DISCOVERY_SEARCH: Record<DiscoveryKind, string> = {
  alerts:
    'newer_than:30d -in:chats -in:sent -category:promotions subject:(debited OR credited OR spent OR withdrawn OR transaction OR txn OR UPI OR "account update" OR "card update")',
  statements:
    "newer_than:3m -in:chats -in:sent has:attachment filename:pdf subject:(statement OR estatement)",
};
export const DISCOVERY_WINDOW: Record<DiscoveryKind, string> = {
  alerts: "the last 30 days",
  statements: "the last 3 months",
};

export type DiscoveryMail = {
  id: string;
  from: string;
  subject: string;
  /** ISO timestamp. */
  date: string;
};

/** The emails of one address, newest first. */
export type SenderGroup = {
  /** Stands for the sender in what the model reads and answers. */
  id: string;
  kind: DiscoveryKind;
  sender: string;
  label: string;
  mails: DiscoveryMail[];
};

export type BankSuggestion = {
  id: string;
  kind: DiscoveryKind;
  /** The rule's name, to be edited. */
  name: string;
  sender: string;
  conditions: AiMailCondition;
  /** The conditions in words. */
  description: string;
  /** Sampled emails from this sender, and how many of them the rule takes. */
  sampled: number;
  matched: number;
  previews: { id: string; subject: string; date: string }[];
  /** Whether Gmail verified the sender of the newest one; null: not known. */
  verified: boolean | null;
  /** The account its statements look to be for, when only one fits. */
  accountId: string | null;
  /** Opens the rule editor with all this filled in. */
  prefill: string;
};

export type DiscoveryResult = {
  goal: DiscoveryGoal;
  mailboxId: string;
  mailboxEmail: string;
  sampled: number;
  /** What chose the senders: the AI model, or common bank wording. */
  method: "ai" | "wording";
  /** Why the AI model wasn't used although asked for. */
  notice: string | null;
  /** Senders in the sample that aren't suggested. */
  leftOut: number;
  suggestions: BankSuggestion[];
};

// ------------------------------------------------------------------ senders

/** No bank writes from these, and the people who do are nobody's business. */
const PERSONAL_DOMAINS = new Set([
  "aol.com",
  "gmail.com",
  "gmx.com",
  "googlemail.com",
  "hotmail.com",
  "icloud.com",
  "live.com",
  "mac.com",
  "mail.com",
  "me.com",
  "msn.com",
  "outlook.com",
  "outlook.in",
  "proton.me",
  "protonmail.com",
  "rediffmail.com",
  "yahoo.co.in",
  "yahoo.com",
  "yahoo.in",
  "ymail.com",
  "zohomail.com",
  "zohomail.in",
]);

const oneLine = (text: string) =>
  text
    .replace(/[\p{Cc}\p{Cf}]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();

/** The one address in a From header if a rule could name it, else null. */
export function senderOf(from: string): string | null {
  const bare = from.replace(/"(?:[^"\\]|\\.)*"/g, " ");
  const angled = [...bare.matchAll(/<([^<>]*)>/g)];
  if (angled.length > 1) return null;
  const address = (angled[0]?.[1] ?? bare).trim().toLowerCase();
  if (!address.includes("@")) return null;
  return parseStatementRule(suggestionConditions(address, [])).ok
    ? address
    : null;
}

export function groupSenders(
  mails: readonly DiscoveryMail[],
  kind: DiscoveryKind,
  ownAddress: string,
): SenderGroup[] {
  const groups = new Map<string, DiscoveryMail[]>();
  for (const mail of mails) {
    const sender = senderOf(mail.from);
    if (!sender || sender === ownAddress.toLowerCase()) continue;
    if (PERSONAL_DOMAINS.has(sender.slice(sender.indexOf("@") + 1))) continue;
    const group = groups.get(sender);
    if (!group) groups.set(sender, [mail]);
    else if (!group.some((m) => m.id === mail.id)) group.push(mail);
  }
  return [...groups]
    .map(([sender, own]) => ({
      sender,
      mails: own.sort((a, b) => b.date.localeCompare(a.date)),
    }))
    .sort((a, b) => b.mails.length - a.mails.length)
    .slice(0, SENDERS_MAX)
    .map(({ sender, mails: own }, i) => ({
      id: `${kind}-${i + 1}`,
      kind,
      sender,
      label:
        cleanBank(own[0].from.replace(/<[^<>]*>\s*$/, "").split("@")[0]) ??
        sender.slice(sender.indexOf("@") + 1),
      mails: own,
    }));
}

// ------------------------------------------------------------------- wording

/** As Gmail splits text: runs of letters and digits, whatever the case. */
const wordsOf = (text: string): string[] =>
  text
    .normalize("NFKC")
    .toLowerCase()
    .match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];

function hasPhrase(subject: string, phrase: string): boolean {
  return ` ${wordsOf(subject).join(" ")} `.includes(` ${phrase} `);
}

const matches = (subject: string, phrases: readonly string[]) =>
  phrases.length === 0 || phrases.some((phrase) => hasPhrase(subject, phrase));

/** Plain words only: a number is one email's amount, date or account. */
function cleanPhrase(input: unknown): string | null {
  if (typeof input !== "string" || input.length > 100) return null;
  const words = wordsOf(input);
  const phrase = words.join(" ");
  return words.length <= PHRASE_WORDS_MAX &&
    phrase.length >= 3 &&
    !/\p{N}/u.test(phrase)
    ? phrase
    : null;
}

function cleanPhrases(input: unknown): string[] {
  const phrases = Array.isArray(input) ? input.slice(0, 10) : [];
  return [
    ...new Set(phrases.map(cleanPhrase).filter((p): p is string => p !== null)),
  ].slice(0, PHRASES_MAX);
}

/** A bank's name in letters, so nothing else can be said in its place. */
function cleanBank(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const name = oneLine(
    input.normalize("NFKC").replace(/[^\p{L}\p{M}\s&.'-]/gu, " "),
  )
    .slice(0, BANK_MAX)
    .trim();
  return (name.match(/\p{L}/gu)?.length ?? 0) >= 2 ? name : null;
}

const WORDING: Record<DiscoveryKind, readonly string[]> = {
  alerts: [
    "transaction alert",
    "account update",
    "card update",
    "debited",
    "credited",
    "spent",
    "withdrawn",
    "txn",
    "upi",
    "transaction",
  ],
  statements: ["statement", "estatement"],
};

/** The fewest common words that take every subject; none if they can't. */
export function commonWording(
  subjects: readonly string[],
  kind: DiscoveryKind,
): string[] {
  const phrases: string[] = [];
  let left = [...subjects];
  for (const phrase of WORDING[kind]) {
    const rest = left.filter((subject) => !hasPhrase(subject, phrase));
    if (rest.length === left.length) continue;
    phrases.push(phrase);
    left = rest;
  }
  return left.length === 0 && phrases.length <= PHRASES_MAX ? phrases : [];
}

// ---------------------------------------------------------------- the model

/**
 * A subject as it leaves for the AI provider: no numbers, no addresses and
 * none of the owner's names.
 */
export function maskSubject(
  subject: string,
  hidden: readonly string[] = [],
): string {
  let text = oneLine(subject)
    .replace(/\S+@\S+/g, "[email]")
    .replace(/[\p{L}*•]*\p{N}[\p{L}\p{N}*•.,:/-]*/gu, "#");
  for (const name of hidden) {
    for (const word of wordsOf(name).filter((w) => w.length >= 3)) {
      text = text.replace(
        new RegExp(`(?<![\\p{L}\\p{M}])${word}(?![\\p{L}\\p{M}])`, "giu"),
        "[name]",
      );
    }
  }
  return text.slice(0, SUBJECT_MAX);
}

export type BankPick = { bank: string | null; phrases: string[] };

/**
 * The model's answer, by group id; null when it isn't one. A sender it made
 * up is dropped, and so are words its emails don't hold.
 */
export function readPicks(
  answer: unknown,
  groups: readonly SenderGroup[],
): Map<string, BankPick> | null {
  const listed = (answer as { senders?: unknown } | null)?.senders;
  if (!Array.isArray(listed)) return null;
  const picks = new Map<string, BankPick>();
  for (const item of listed.slice(0, ANSWER_MAX)) {
    if (!item || typeof item !== "object") continue;
    const { id, bank, phrases } = item as Record<string, unknown>;
    const group = groups.find((g) => g.id === id);
    if (!group || picks.has(group.id)) continue;
    picks.set(group.id, {
      bank: cleanBank(bank),
      phrases: cleanPhrases(phrases).filter((phrase) =>
        group.mails.some((mail) => hasPhrase(mail.subject, phrase)),
      ),
    });
  }
  return picks;
}

// -------------------------------------------------------------- suggestions

export function suggestionConditions(
  sender: string,
  phrases: readonly string[],
): AiMailCondition {
  const subjects = phrases.map((value) => ({ field: "subject", value }));
  return {
    combinator: "and",
    conditions: [
      { field: "from", value: sender },
      ...(subjects.length > 1
        ? [{ combinator: "or", conditions: subjects }]
        : subjects),
    ],
  };
}

/** What a suggestion hands to a rule's page. */
export type Prefill = {
  kind: DiscoveryKind;
  name: string;
  sender: string;
  phrases: string[];
  accountId: string | null;
};

/** What a rule's page starts from instead of a blank rule. */
export type RulePrefill = {
  name: string;
  conditions: AiMailCondition;
  accountId: string | null;
};

/** A handed-over suggestion, checked like any other input. */
export function readPrefill(
  input: unknown,
  kind: DiscoveryKind,
): RulePrefill | null {
  if (!input || typeof input !== "object") return null;
  const raw = input as Record<string, unknown>;
  if (raw.kind !== kind || typeof raw.sender !== "string") return null;
  if (senderOf(raw.sender) !== raw.sender) return null;
  return {
    name: cleanBank(raw.name) ?? "",
    conditions: suggestionConditions(raw.sender, cleanPhrases(raw.phrases)),
    accountId: typeof raw.accountId === "string" ? raw.accountId : null,
  };
}

export function draftSuggestion(
  group: SenderGroup,
  pick: BankPick | undefined,
  accounts: readonly AccountChoice[],
): Omit<BankSuggestion, "verified" | "prefill"> & { phrases: string[] } {
  const subjects = group.mails.map((mail) => mail.subject);
  const phrases = pick?.phrases.length
    ? pick.phrases
    : commonWording(subjects, group.kind);
  const conditions = suggestionConditions(group.sender, phrases);
  const parsed = parseMailGroup(conditions);
  const bank = pick?.bank ?? group.label;
  const taken = group.mails.filter((mail) => matches(mail.subject, phrases));
  return {
    id: `${group.kind}:${group.sender}`,
    kind: group.kind,
    // Cleaned again as a whole: a long name must survive the hand-over.
    name: ruleName(bank, group.kind),
    sender: group.sender,
    phrases,
    conditions,
    description: parsed ? describeMailGroup(parsed) : "",
    sampled: group.mails.length,
    matched: taken.length,
    previews: taken.slice(0, PREVIEWS_MAX).map(({ id, subject, date }) => ({
      id,
      subject: oneLine(subject).slice(0, SUBJECT_MAX),
      date,
    })),
    accountId:
      group.kind === "statements"
        ? suggestAccount({ bank, sender: group.sender, subjects }, accounts)
        : null,
  };
}

function ruleName(bank: string, kind: DiscoveryKind): string {
  const room = BANK_MAX - kind.length - 1;
  return `${bank.slice(0, room).trim()} ${kind}`;
}

// ------------------------------------------------------------------ accounts

/** Words many banks and accounts share, which tell none apart. */
const SHARED_WORDS = new Set([
  "account",
  "bank",
  "banking",
  "card",
  "cards",
  "credit",
  "current",
  "finance",
  "india",
  "limited",
  "ltd",
  "of",
  "salary",
  "savings",
  "the",
]);

/**
 * The account a bank's statements look to be for: the only one at that bank,
 * or the only one there whose last four digits or kind the subjects name.
 * Anything less certain is left for the statement itself to say.
 */
export function suggestAccount(
  {
    bank,
    sender,
    subjects,
  }: {
    bank: string;
    sender: string;
    subjects: readonly string[];
  },
  accounts: readonly AccountChoice[],
): string | null {
  const said = wordsOf(bank);
  const host = sender.slice(sender.indexOf("@") + 1).split(".");
  let fits = accounts.filter((account) => {
    const own = wordsOf(account.bank ?? account.name).filter(
      (word) => !SHARED_WORDS.has(word) && !/\p{N}/u.test(word),
    );
    if (own.length === 0) return false;
    return (
      own.every((word) => said.includes(word)) ||
      (own[0].length >= 3 && host.some((part) => part.startsWith(own[0])))
    );
  });
  if (fits.length > 1) {
    const named = fits.filter(
      ({ last4 }) =>
        last4 &&
        subjects.some((s) => wordsOf(s).some((word) => word.endsWith(last4))),
    );
    if (named.length > 0) fits = named;
  }
  if (fits.length > 1 && subjects.every((s) => hasPhrase(s, "credit card"))) {
    fits = fits.filter((account) => account.type === "credit_card");
  }
  return fits.length === 1 ? fits[0].id : null;
}

// ------------------------------------------------------------ existing rules

/** The senders the owner's rules already name. */
export type RuleSenders = Record<
  DiscoveryKind,
  { name: string; senders: string[] }[]
>;

/** The rule that already names a suggestion's sender, if one does. */
export function coveringRule(
  { kind, sender }: Pick<BankSuggestion, "kind" | "sender">,
  rules: RuleSenders,
): string | null {
  return (
    rules[kind].find((rule) => senderNamed(sender, rule.senders))?.name ?? null
  );
}
