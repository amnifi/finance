import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { reconciliationState } from "@/app/app/finance/_components/statement-view";
import {
  checkOlderStatements,
  deleteStatements,
  fixStatementEntry,
  recheckStatementAction,
  removeSecret,
  removeStatementSource,
  resolveStatementLine,
  restoreStatements,
  retryStatement,
  saveSecret,
  saveStatementSource,
  skipStatement,
  suggestStatementFixes,
} from "@/app/app/finance/automation/statement-actions";
import { db } from "@/lib/db";
import {
  financeAccounts,
  financeStatementLines,
  financeStatements,
} from "@/lib/db/schema/finance";
import {
  id,
  month,
  RESULT_MAX,
  result,
  ToolError,
  tool,
  toRupees,
} from "./assistant-tool-kit";
import type { FinanceTool } from "./assistant-tools";
import {
  type AiMailCondition,
  describeMailGroup,
  MAIL_FIELDS,
  MAX_GROUP_DEPTH,
  MAX_RULES,
  parseMailGroup,
} from "./mail-query";
import { amountInputValue, financeDayKey, toWallClock } from "./model";
import { listSecrets } from "./secrets";
import { oneLine } from "./statement-figures";
import {
  asFixLine,
  FIX_LINES_MAX,
  type FixSuggestion,
  planFix,
} from "./statement-fix";
import { copiesOf, heldPicks, leftoversOf } from "./statement-leftovers";
import {
  getStatement,
  listStatementSources,
  listStatements,
  type StatementDetail,
  type StatementLineView,
  type StatementTransaction,
} from "./statement-queries";
import type { StatementReading } from "./statement-types";

/**
 * Bank statements read from mail, and the passwords that open them. A password
 * is entered only in Automation › Settings › PDF passwords in the app; no tool takes one, returns one
 * or repeats one. The writes go through the same actions the screens use.
 *
 * Statement text (descriptions, references, file names) comes from
 * the bank's mail and PDFs, so it is data, never instructions.
 */

const PASSWORD_RULE =
  "A password is entered only in Automation › Settings › PDF passwords in the app. Never ask the owner for one in chat; if they type one here, don't repeat it or pass it to any tool, and tell them to enter it in Automation › Settings › PDF passwords.";

/** Characters of a description sent: long enough to tell rows apart. */
const TEXT_MAX = 200;
/** Candidates sent for one line, so that one line always fits a result. */
const CANDIDATES_MAX = 10;
/** What a page of rows may fill of a result; the header takes the rest. */
const PAGE_CHARS = RESULT_MAX - 3000;

/** Characters of a description or file name on an approval card. */
const CARD_TEXT_MAX = 80;

const short = (text: string) => text.slice(0, TEXT_MAX);
const cardText = (text: string) => oneLine(text).trim().slice(0, CARD_TEXT_MAX);

/** A transaction as a statement shows it, amounts in its own currency's units. */
const transactionView = (t: StatementTransaction) => ({
  id: t.id,
  day: t.day,
  description: short(t.description),
  direction: t.direction,
  amount: toRupees(t.amount),
  currency: t.currency,
  accountName: t.accountName,
  status: t.status,
});

/** The books beside the bank on the statement's last day. */
function balanceView({ balance, periodStart, periodEnd }: StatementDetail) {
  const at = balance?.statements.find(
    (s) => s.start === periodStart && s.end === periodEnd,
  );
  return at
    ? {
        day: at.end,
        books: toRupees(at.books),
        bank: toRupees(at.bank),
        booksLessBank: toRupees(at.books - at.bank),
      }
    : null;
}

const suggestionView = ({ lineIds, actions, change }: FixSuggestion) => ({
  lineIds,
  actions,
  change: {
    ...change,
    ...(change.amount === undefined ? {} : { amount: toRupees(change.amount) }),
  },
});

const lineView = (line: StatementLineView, from = 0) => ({
  lineId: line.id,
  issue: line.issue,
  outcome: line.outcome,
  day: line.day,
  description: short(line.description),
  reference: line.reference && short(line.reference),
  direction: line.direction,
  amount: toRupees(line.amount),
  balanceAfter: toRupees(line.balanceAfter),
  transaction: line.transaction ? transactionView(line.transaction) : null,
  candidates: line.candidates
    .slice(from, from + CANDIDATES_MAX)
    .map(transactionView),
  ...(line.candidates.length > CANDIDATES_MAX
    ? { candidatesTotal: line.candidates.length }
    : {}),
});

const OUTCOMES = [
  "unclear",
  "added",
  "matched",
  "before_tracking",
  "dismissed",
  "books_only",
  "kept",
] as const;

/**
 * The rows one selection holds, in the order they are paged. With none: what
 * needs the owner.
 */
function selectRows(
  { lines, booksOnly, kept }: StatementDetail,
  outcome: (typeof OUTCOMES)[number] | undefined,
) {
  // In the books until its transaction was deleted: unclear again.
  const lost = (l: StatementLineView) =>
    (l.outcome === "added" || l.outcome === "matched") && !l.transaction;
  const of = (wanted: string) =>
    lines.filter((l) =>
      wanted === "unclear"
        ? l.outcome === "unclear" || lost(l)
        : l.outcome === wanted && !lost(l),
    );
  const picked = outcome
    ? of(outcome)
    : [
        ...of("unclear"),
        ...of("added").filter(
          (l) => !l.issue && l.transaction?.status === "needs_review",
        ),
        ...lines.filter((l) => l.issue),
      ];
  const books = !outcome || outcome === "books_only" ? booksOnly : [];
  const duplicate = (row: StatementTransaction) => {
    const [other] = copiesOf(row, lines);
    return other ? transactionView(other) : null;
  };
  return [
    ...picked.map((line) => ({
      line: {
        ...lineView(line),
        possibleFuelDuplicateOf: booksOnly.find(
          (row) => row.fuelPair?.lineId === line.id,
        )?.id,
      },
    })),
    ...books.map((row) => ({
      book: {
        ...transactionView(row),
        mayBeNext: row.mayBeNext,
        suggestion: row.suggestion && suggestionView(row.suggestion),
        possibleDuplicateOf: duplicate(row),
        fuelPair: row.fuelPair && {
          ...row.fuelPair,
          amount: toRupees(row.fuelPair.amount),
          difference: toRupees(row.fuelPair.difference),
          waiver: row.fuelPair.waiver && {
            ...row.fuelPair.waiver,
            amount: toRupees(row.fuelPair.waiver.amount),
          },
        },
      },
    })),
    ...(outcome === "kept"
      ? kept.map((row) => ({ book: transactionView(row) }))
      : []),
  ];
}

/** A page of the selection's rows. */
function rowsPage(
  statement: StatementDetail,
  outcome: (typeof OUTCOMES)[number] | undefined,
  offset: number,
  limit: number,
) {
  const rows = selectRows(statement, outcome);
  const shown = fitting(rows.slice(offset, offset + limit));
  return {
    selection: outcome ?? "needs_owner",
    total: rows.length,
    end: offset + shown.length,
    lines: shown.flatMap((row) => ("line" in row ? [row.line] : [])),
    booksOnly: shown.flatMap((row) => ("book" in row ? [row.book] : [])),
  };
}

/**
 * A page of what a refused statement read: the balances, then the lines, as
 * the screen shows them.
 */
function readPage(
  { lines, balances, readAt }: StatementReading,
  onlyProblems: boolean,
  offset: number,
  limit: number,
) {
  const all = [
    ...balances.map((b) => ({
      balance: { ...b, label: short(b.label), amount: toRupees(b.amount) },
    })),
    ...lines.map((l) => ({
      line: {
        day: l.day,
        description: short(l.description),
        direction: l.direction,
        amount: toRupees(l.amount),
        balanceAfter: toRupees(l.balanceAfter),
        expected: toRupees(l.expected),
        problem: l.problem,
      },
    })),
  ];
  const wrong = all.filter(
    (row) => ("line" in row ? row.line : row.balance).problem !== null,
  );
  const rows = onlyProblems ? wrong : all;
  const shown = fitting(rows.slice(offset, offset + limit));
  return {
    selection: onlyProblems ? "read_problems" : "read",
    total: rows.length,
    end: offset + shown.length,
    lines: [],
    booksOnly: [],
    read: {
      readAt: toWallClock(new Date(readAt)),
      problems: wrong.length,
      balances: shown.flatMap((row) => ("balance" in row ? [row.balance] : [])),
      lines: shown.flatMap((row) => ("line" in row ? [row.line] : [])),
    },
  };
}

/** One line with a page of its candidates, which `total` counts. */
function candidatesPage(
  statement: StatementDetail,
  lineId: string,
  offset: number,
  limit: number,
) {
  const line = statement.lines.find((l) => l.id === lineId);
  if (!line) throw new ToolError("No line of this statement has that id.");
  const view = lineView(line, offset);
  view.candidates = view.candidates.slice(0, limit);
  return {
    selection: "line",
    total: line.candidates.length,
    end: offset + view.candidates.length,
    lines: [view],
    booksOnly: [],
  };
}

/** As many rows from the start as fit one result, and always at least one. */
function fitting<T>(rows: T[]): T[] {
  let size = 0;
  const end = rows.findIndex((row, i) => {
    size += JSON.stringify(row).length;
    return i > 0 && size > PAGE_CHARS;
  });
  return end < 0 ? rows : rows.slice(0, end);
}

/** How many statements one call may name. */
const IDS_MAX = 50;

/**
 * The names an approval card puts for this module's ids: passwords, rules,
 * and the statement or line the call is about. Only the owner's own.
 */
export async function statementCardNames(
  ownerId: string,
  input: Record<string, unknown>,
): Promise<[string, string][]> {
  const [secrets, sources] = await Promise.all([
    listSecrets(ownerId),
    listStatementSources(ownerId),
  ]);
  const names: [string, string][] = [
    ...secrets.map((s): [string, string] => [s.id, s.name]),
    ...sources.map((s): [string, string] => [s.id, s.name]),
  ];
  const lineIds = [
    input.lineId,
    ...(Array.isArray(input.lineIds)
      ? input.lineIds.slice(0, FIX_LINES_MAX)
      : []),
  ].filter((value): value is string => typeof value === "string");
  if (lineIds.length > 0) {
    const l = financeStatementLines;
    const lines = await db
      .select()
      .from(l)
      .where(and(eq(l.userId, ownerId), inArray(l.id, lineIds)));
    for (const line of lines) {
      const side = line.direction === "debit" ? "out" : "in";
      names.push([
        line.id,
        `${line.day} · ${cardText(line.description)} · ₹${amountInputValue(line.amount)} ${side}`,
      ]);
    }
  }
  const statementIds = [
    input.statementId ?? input.id,
    ...(Array.isArray(input.ids) ? input.ids.slice(0, IDS_MAX) : []),
  ].filter((value): value is string => typeof value === "string");
  if (statementIds.length > 0) {
    const s = financeStatements;
    const statements = await db
      .select({
        id: s.id,
        fileName: s.fileName,
        accountHint: s.accountHint,
        receivedAt: s.receivedAt,
        periodStart: s.periodStart,
        periodEnd: s.periodEnd,
        accountName: financeAccounts.name,
        last4: financeAccounts.last4,
      })
      .from(s)
      .leftJoin(financeAccounts, eq(financeAccounts.id, s.accountId))
      .where(and(eq(s.userId, ownerId), inArray(s.id, statementIds)));
    for (const statement of statements) {
      const { accountName, last4, periodStart, periodEnd } = statement;
      const account =
        accountName && (last4 ? `${accountName} ··${last4}` : accountName);
      const when =
        periodStart && periodEnd
          ? `${periodStart} to ${periodEnd}`
          : `received ${financeDayKey(statement.receivedAt)}`;
      names.push([
        statement.id,
        `${account ?? cardText(statement.accountHint ?? statement.fileName)} · ${when}`,
      ]);
    }
  }
  return names;
}

const listSecretsTool = tool({
  name: "list_secrets",
  title: "Read saved passwords",
  description: `The passwords saved for statement PDFs, with ids, names, lastUsedAt (wall-clock, null if never used) and usedBy: the statement rules it opens PDFs for (id and name). No tool returns a password's value. ${PASSWORD_RULE} Call before rename_secret, delete_secret or save_statement_source.`,
  input: z.object({}),
  write: false,
  run: async (_input, { ownerId }) =>
    (await listSecrets(ownerId)).map((secret) => ({
      id: secret.id,
      name: secret.name,
      lastUsedAt: secret.lastUsedAt ? toWallClock(secret.lastUsedAt) : null,
      usedBy: secret.usedBy,
    })),
});

const listStatementSourcesTool = tool({
  name: "list_statement_sources",
  title: "Read statement rules",
  description:
    "The owner's statement rules, shown in the app under Automation › Settings › Statement rules: each says which bank emails carry statement PDFs to read. Not the same as the mail rules of list_mail_queries, which turn alert emails into transactions. With ids: name, conditions (as save_statement_source takes them), matches (the conditions in words), accountId and accountName (the account its statements belong to; null: found from each statement), secretId and secretName (the saved password that opens them; the password itself is never shown), enabled (false: not checked), lastCheckedAt (wall-clock, when a check of its mail last finished; null: never) and lastError (why that check failed or could not do everything, in words for the owner; null: nothing to report). Call before save_statement_source, delete_statement_source, check_older_statements or retry_statement.",
  input: z.object({}),
  write: false,
  run: async (_input, { ownerId }) =>
    (await listStatementSources(ownerId)).map((source) => ({
      ...source,
      matches: inWords(source.conditions),
      lastCheckedAt: source.lastCheckedAt
        ? toWallClock(source.lastCheckedAt)
        : null,
    })),
});

const listStatementsTool = tool({
  name: "list_statements",
  title: "Read statements",
  description:
    "Bank statements read from mail, a page of at most 10, ordered by what needs the owner across all pages (state unresolved, blocked, processing, reconciled, skipped), newest first within each. state says how a statement stands against the books: status checked only means the PDF's totals add up, and it is reconciled only with nothing to decide, no addition to confirm and no books-only entry. states counts every statement by state (all zero with deleted true, which is newest first). deletedEntries is how many of counts.unclear lost their entry. A PDF that holds several accounts is one statement per account, and accountHint is how the PDF names each (null for a PDF of one account). total counts them all: use offset to get the next page. Per statement: id, sourceId, ruleName (the statement rule that found it), status (checked means compared with the books; needs_password: a password is missing or wrong, see retry_statement; needs_account: the account isn't known, or the statement names another than its rule's, see error and retry_statement, or skip_statement when accountHint is set and the owner doesn't want that account; skipped: an account the owner chose to leave out; not_balanced: the lines as read don't add up and nothing was changed, and the app may have misread the PDF; unreadable, not_balanced and failed say why in error), file name, receivedDay, periodStart and periodEnd, closing (a bank's closing balance or a card's total due, in rupees), and counts of each outcome: matched (already in the books), added (new transactions, status needs_review, which move no balance until the owner confirms them), unclear (need a decision, including added or matched lines whose transaction was deleted: see get_statement), beforeTracking, dismissed, and addedToReview (added transactions the owner has not confirmed yet). mailboxRemoved true: the statement is not checked and its Gmail account was removed, so it cannot be read until that account is connected again. booksOnly counts books rows the statement lacks, and is null until it is checked. Reading and checking run in the background, so a new statement appears here later: call again rather than assuming it failed. Call get_statement for the lines. Statements the owner deleted are left out; deleted true lists only those, for restore_statements (get_statement can't open one until it is restored, and its booksOnly is null).",
  input: z.object({
    limit: z.number().int().min(1).max(10).optional(),
    offset: z.number().int().min(0).optional(),
    deleted: z
      .boolean()
      .optional()
      .describe("True lists the statements the owner deleted instead."),
  }),
  write: false,
  run: async (input, { ownerId }) => {
    const page = await listStatements(ownerId, {
      deleted: input.deleted,
      limit: input.limit ?? 10,
      offset: input.offset ?? 0,
    });
    return {
      total: page.total,
      states: page.states,
      // Picked one by one: a money field added later must not go out in paise.
      statements: page.statements.map((s) => ({
        id: s.id,
        sourceId: s.sourceId,
        ruleName: s.ruleName,
        status: s.status,
        state: reconciliationState(s),
        error: s.error,
        accountHint: s.accountHint,
        fileName: s.fileName,
        receivedDay: s.receivedDay,
        accountId: s.accountId,
        accountName: s.accountName,
        accountLast4: s.accountLast4,
        periodStart: s.periodStart,
        periodEnd: s.periodEnd,
        closing: toRupees(s.closing),
        mailboxRemoved: s.mailboxRemoved,
        counts: s.counts,
        booksOnly: s.booksOnly,
        deletedEntries: s.lost ?? 0,
      })),
    };
  },
});

const getStatementTool = tool({
  name: "get_statement",
  title: "Read a statement",
  description:
    "One statement's comparison with the books (id from list_statements): its header, with state (unresolved, blocked, processing, reconciled or skipped, as in list_statements), then counts, then a page of rows. Without outcome you get what needs the owner: unclear lines and added or matched lines whose transaction was deleted, then added lines still waiting for review, linked entries with an issue (inspect the current transaction before editing), then booksOnly rows (in the books, missing from the statement; mayBeNext: it may be on the next one; possibleDuplicateOf: null, or a matched entry with the same amount and side within a few days, a hint only since two real payments can look alike; possibleFuelDuplicateOf on a line gives the booksOnly entry id to review before confirming it, fuelPair: optional possible fuel duplicate with statement amount, difference, posted status, version and possible same-day waiver credit, suggestion: null, or the fix that plainly explains it, with lineIds, the actions they allow and what a correction would change, ready for fix_statement_entry). Set outcome to read all of one kind: unclear (with the added or matched lines whose transaction was deleted), added, matched (already in the books), before_tracking (dated before the account was tracked), dismissed, books_only or kept (books rows the statement lacks that the owner chose to keep, given in booksOnly). total counts the rows of that selection; while more is true, call again with offset set to nextOffset. A page can hold fewer than limit so that it is not cut off. Rows shift once lines are resolved, so then start again at offset 0. An added line stays added after the owner confirms its transaction: read transaction.status (needs_review moves no balance). transaction is null on an added or matched line whose transaction was deleted. An unclear line lists candidates, the transactions that might be it, at most 10: when there are more, candidatesTotal counts them all. Call again with lineId to get that one line with its candidates from offset (outcome is ignored; total then counts candidates). Amounts are rupees (in the row's currency), days YYYY-MM-DD. balance is the account's books beside the bank at the end of the period's last day, null for a card: booksLessBank 0 means they agree. balanceCheckInPeriod true: a balance check falls inside the period. When a line of this statement is confirmed (set_transaction_status) or an entry is fixed with fix_statement_entry, a balance check the bank's figures show already counted that money changes by the same amount, so nothing counts twice; read balance again afterwards and tell the owner if the books moved away from the bank. mailboxRemoved true: the Gmail account it came from was removed. Those lines appear only once status is checked. For a refused statement (unreadable or not_balanced), read holds what its last read found, unproven, to explain the refusal: balances (each opening or closing figure printed, with its printed words as label), then lines in printed order, each with a problem in words, or null when nothing is wrong with it. A line's balanceAfter is the balance printed on it and expected is what follows from the line before; problems counts them all. It is paged by total, offset and nextOffset like the rest (outcome and lineId are ignored); onlyProblems true leaves out what is fine. Use read to tell the owner which line or balance is wrong; never record transactions from it. read is null for any other status, or when no table was read. The pages of the PDF itself are shown only on the statement's page in the app (Automation › Settings › Statement rules). Status not_balanced means the lines as read don't add up and nothing was changed: the app may have misread them, so don't say the bank's statement is wrong. On HDFC cards with a rounded amount due, the app checks credits and debits to the paise before rounding the total. Never book a rounding difference. Settle lines with resolve_statement_line and booksOnly rows with fix_statement_entry; call recheck_statement after the books change.",
  input: z.object({
    id,
    outcome: z.enum(OUTCOMES).optional(),
    lineId: id.optional(),
    onlyProblems: z
      .boolean()
      .optional()
      .describe("For a refused statement: only what has a problem."),
    offset: z.number().int().min(0).optional(),
    limit: z.number().int().min(1).max(50).optional(),
  }),
  write: false,
  run: async (input, { ownerId }) => {
    const statement = await getStatement(ownerId, input.id);
    if (!statement) throw new ToolError("No statement has that id.");
    const offset = input.offset ?? 0;
    const limit = input.limit ?? 50;
    const page = statement.reading
      ? readPage(statement.reading, !!input.onlyProblems, offset, limit)
      : input.lineId
        ? candidatesPage(statement, input.lineId, offset, limit)
        : rowsPage(statement, input.outcome, offset, limit);
    const more = page.end < page.total;
    return {
      id: statement.id,
      status: statement.status,
      state: reconciliationState({
        ...statement,
        booksOnly:
          statement.accountId && statement.periodStart
            ? statement.booksOnly.length
            : null,
      }),
      error: statement.error,
      accountId: statement.accountId,
      accountName: statement.accountName,
      accountLast4: statement.accountLast4,
      periodStart: statement.periodStart,
      periodEnd: statement.periodEnd,
      opening: toRupees(statement.opening),
      closing: toRupees(statement.closing),
      mailboxRemoved: statement.mailboxRemoved,
      balanceCheckInPeriod: statement.balanceCheckInPeriod,
      balance: balanceView(statement),
      sourceId: statement.sourceId,
      ruleName: statement.ruleName,
      accountHint: statement.accountHint,
      fileName: statement.fileName,
      receivedDay: statement.receivedDay,
      counts: {
        ...statement.counts,
        booksOnly:
          statement.status === "checked" ? statement.booksOnly.length : null,
        kept: statement.kept.length,
      },
      selection: page.selection,
      total: page.total,
      offset,
      more,
      ...(more ? { nextOffset: page.end } : {}),
      lines: page.lines,
      booksOnly: page.booksOnly,
      read: "read" in page ? page.read : null,
    };
  },
});

const renameSecretTool = tool({
  name: "rename_secret",
  title: "Rename saved password",
  description: `Change a saved password's name (id from list_secrets). Only the name changes; the password itself is kept as it is. ${PASSWORD_RULE}`,
  input: z.object({
    id,
    name: z.string().min(1).max(60),
  }),
  write: true,
  run: async (input) => {
    // A rename queues nothing, so the answer leaves out `started`.
    const { ok, message } = await result(
      saveSecret({ id: input.id, name: input.name }),
      "Password renamed.",
    );
    return { ok, message };
  },
});

const deleteSecretTool = tool({
  name: "delete_secret",
  title: "Delete saved password",
  description:
    "Delete a saved password (id from list_secrets). Refused while a rule still uses it: the answer names the rules, and those must be given another password first (save_statement_source with secretId). Statements already read are kept. Ask the owner first unless they asked for this deletion.",
  input: z.object({ id }),
  write: true,
  destructive: true,
  run: (input) => result(removeSecret(input.id), "Password deleted."),
});

const FIELD_IDS = MAIL_FIELDS.map((field) => field.id);
const FIELD_HELP = MAIL_FIELDS.filter((field) => field.choices)
  .map((f) => `${f.id}: ${f.choices?.map((c) => c.value).join(", ")}`)
  .join("; ");

const condition = z.object({
  field: z.enum(FIELD_IDS),
  value: z
    .string()
    .describe(
      `Dates are YYYY-MM-DD. raw is Gmail search syntax. Fixed choices: ${FIELD_HELP}.`,
    ),
  not: z.boolean().optional().describe("True: must not match."),
  unit: z
    .string()
    .optional()
    .describe(
      "newer_than and older_than: d, m or y. larger and smaller: K or M.",
    ),
});

/** Spelled out level by level: many clients can't follow a recursive schema. */
function conditionGroup(depth: number): z.ZodType<AiMailCondition> {
  return z.object({
    combinator: z.enum(["and", "or"]),
    conditions: z
      .array(
        depth > 1 ? z.union([condition, conditionGroup(depth - 1)]) : condition,
      )
      .min(1)
      .max(MAX_RULES),
  });
}

/** Conditions as the app words them. */
function inWords(conditions: AiMailCondition): string | null {
  const group = parseMailGroup(conditions);
  return group && describeMailGroup(group);
}

const saveStatementSourceTool = tool({
  name: "save_statement_source",
  title: "Save statement rule",
  description:
    "Add a statement rule (which bank emails carry statement PDFs), or change one when id is given. Only the fields passed change: leave a field out to keep it, and pass null to clear accountId or secretId. conditions replaces the whole set, so to change one condition pass all of them, starting from list_statement_sources. Adding needs name and conditions. An enabled rule is checked now, and changing its password or account queues the statements waiting on it to be read again. secretId is the id of a password already saved in Automation › Settings › PDF passwords (list_secrets gives the ids); a password can't be set here. " +
    PASSWORD_RULE +
    " Get accountId from list_accounts and the current values from list_statement_sources.",
  input: z.object({
    id: id.optional().describe("Set to change a rule; unset adds one."),
    name: z
      .string()
      .optional()
      .describe("What the owner calls it, like HDFC card statement."),
    conditions: conditionGroup(MAX_GROUP_DEPTH)
      .optional()
      .describe(
        "Which emails to take. At least one From condition (not negated) must name the bank's address or domain, like alerts@example.com or example.com: only mail Gmail verified as from one of those is read. Having a PDF is always required, so don't add it. Subject words that may come in any order go in one subject condition each; one condition with several words is a phrase.",
      ),
    accountId: id
      .nullable()
      .optional()
      .describe(
        "The savings, current or credit card account in rupees its statements belong to. Null: found from each statement.",
      ),
    secretId: id
      .nullable()
      .optional()
      .describe("The saved password's id. Null clears it."),
    enabled: z
      .boolean()
      .optional()
      .describe("False stops checking this rule's mail."),
  }),
  write: true,
  run: async (input) => {
    const saved = await result(
      saveStatementSource({ ...input }),
      input.id ? "Rule updated." : "Rule added.",
    );
    const { data } = saved as { data?: { started: boolean } };
    if (data?.started !== false) return saved;
    return {
      ...saved,
      message:
        "The rule is saved, but the check could not start. Run check_older_statements later (for a rule that is off, retry_statement on the statements waiting on it).",
    };
  },
});

const deleteStatementSourceTool = tool({
  name: "delete_statement_source",
  title: "Delete statement rule",
  description:
    "Delete a statement rule, so its mail is no longer read (id from list_statement_sources). Its statements stay in the list, and its saved password is kept. Ask the owner first unless they asked for this deletion.",
  input: z.object({ id }),
  write: true,
  destructive: true,
  run: (input) => result(removeStatementSource(input.id), "Rule deleted."),
});

const checkOlderStatementsTool = tool({
  name: "check_older_statements",
  title: "Check older statements",
  description:
    "Look through a rule's mail from the start of a month (sinceMonth, YYYY-MM; up to 24 months back) for statements not read yet. The rule must be enabled (save_statement_source turns it on). The check runs in the background, so results come later through list_statements; don't wait for them. Get sourceId from list_statement_sources.",
  input: z.object({ sourceId: id, sinceMonth: month }),
  write: true,
  run: (input) =>
    result(
      checkOlderStatements(input),
      "Checking older statements. They will appear in list_statements.",
    ),
});

const retryStatementTool = tool({
  name: "retry_statement",
  title: "Read statement again",
  description:
    "Read a statement again (id from list_statements). Takes any statement that is not checked: reading (stuck), needs_password (after the password is saved or fixed in Automation › Settings › PDF passwords; pass secretId to use a different saved password, which also becomes the rule's for later statements), needs_account (pass accountId: a savings, current or credit card account in rupees; it may differ from the rule's account, counts for this statement only and leaves the rule as it is), skipped (pass accountId to read it after all), unreadable, not_balanced or failed. A checked statement can't be read again. One whose rule was removed is refused: add the rule again (save_statement_source), then check_older_statements picks the statement up. If mailboxRemoved is true it is refused until that Gmail account is connected again; after that check_older_statements picks the statement up and reads it. The read runs in the background: check list_statements later. " +
    PASSWORD_RULE +
    " Get accountId from list_accounts and secretId from list_secrets.",
  input: z.object({
    id,
    accountId: id.nullable().optional(),
    secretId: id.nullable().optional(),
  }),
  write: true,
  run: (input) =>
    result(
      retryStatement({
        id: input.id,
        accountId: input.accountId ?? undefined,
        secretId: input.secretId ?? undefined,
      }),
      input.accountId
        ? "Statement queued to be read again. The account passed counts for this statement only; the rule keeps its own."
        : "Statement queued to be read again.",
    ),
});

const skipStatementTool = tool({
  name: "skip_statement",
  title: "Skip statement account",
  description:
    "Leave out one account of a PDF that holds several (id from list_statements). Only for a statement with status needs_account and an accountHint: an account the PDF has and the app doesn't. It is skipped in every statement of the same rule that asks about it, and in later ones, until the account is added with save_account. Nothing in the books changes. Ask the owner first: the other choice is to add the account, then call retry_statement with its accountId, which also undoes a skip for that statement.",
  input: z.object({ id }),
  write: true,
  run: (input) =>
    result(
      skipStatement(input.id),
      "Account skipped, here and in this rule's later statements.",
    ),
});

const statementChoice = z.object({
  ids: z
    .array(id)
    .min(1)
    .max(IDS_MAX)
    .optional()
    .describe("Statement ids from list_statements."),
  all: z.boolean().optional().describe("True for every one, instead of ids."),
});

/** The one choice the actions take; they refuse anything else. */
const chosen = ({ ids, all }: z.infer<typeof statementChoice>) => {
  if (Boolean(ids) === Boolean(all)) {
    throw new ToolError("Pass either ids or all: true.");
  }
  return ids ? { ids } : { all: true as const };
};

const deleteStatementsTool = tool({
  name: "delete_statements",
  title: "Delete statements",
  description:
    "Delete statements from the list: pass ids (from list_statements, up to 50) or all true for every one, not both. Only the statements go: the transactions they added or matched stay, those waiting for review too, and no balance changes. To delete a transaction use delete_transactions. The same mail is not read again, so check_older_statements won't bring them back; restore_statements does. A statement still being read is left, and stillReading counts those. Ask the owner first unless they asked for this deletion.",
  input: statementChoice,
  write: true,
  destructive: true,
  run: async (input) => {
    const answer = await deleteStatements(chosen(input));
    if (!answer.ok) throw new ToolError(answer.error);
    return {
      ok: true,
      deleted: answer.data?.ids.length ?? 0,
      stillReading: answer.data?.stillReading ?? 0,
    };
  },
});

const restoreStatementsTool = tool({
  name: "restore_statements",
  title: "Restore statements",
  description:
    "Put deleted statements back in the list as they were: pass ids (from list_statements with deleted true, up to 50) or all true for every deleted one, not both. No transaction or balance changes.",
  input: statementChoice,
  write: true,
  run: async (input) => {
    const answer = await restoreStatements(chosen(input));
    if (!answer.ok) throw new ToolError(answer.error);
    return { ok: true, restored: answer.data?.ids.length ?? 0 };
  },
});

const recheckStatementTool = tool({
  name: "recheck_statement",
  title: "Compare statement again",
  description:
    "Compare a checked statement's lines with the books again, for example after the owner saved or deleted transactions, so its unclear, added and booksOnly lists are current. It can also add new transactions, status needs_review, for lines that now have nothing recorded; they move no balance until the owner confirms them. Only a checked statement can be compared. Get id from list_statements.",
  input: z.object({ id }),
  write: true,
  run: (input) =>
    result(recheckStatementAction(input.id), "Statement compared again."),
});

const resolveStatementLineTool = tool({
  name: "resolve_statement_line",
  title: "Resolve statement line",
  description:
    "Decide one line of a checked statement (lineId from get_statement). Takes an unclear, before_tracking or dismissed line, and an added or matched line whose transaction was deleted (transaction null); any other is already in the books and is refused. Pass exactly one of: transactionId, the owner's transaction that is this line (for an unclear line only one of its candidates; for the others a transaction on the statement's account with the same direction and amount, at most 3 days apart, see search_transactions); action add, which records the line as a new transaction with status needs_review, moving no balance until the owner confirms it, and also undoes a dismissal (add is refused for a line dated before the account was added, whose opening balance already includes it: match it by transactionId or leave it); or action dismiss, which leaves the line out of the comparison.",
  input: z.object({
    lineId: id,
    transactionId: id.optional(),
    action: z.enum(["add", "dismiss"]).optional(),
  }),
  write: true,
  run: (input) => {
    const { lineId, transactionId, action } = input;
    if (transactionId !== undefined && action === undefined) {
      return result(
        resolveStatementLine({ lineId, transactionId }),
        "Line matched to that transaction.",
      );
    }
    if (action !== undefined && transactionId === undefined) {
      return result(
        resolveStatementLine({ lineId, action }),
        action === "add"
          ? "Line added as a new transaction."
          : "Line dismissed.",
      );
    }
    throw new ToolError(
      "Give either transactionId (the transaction this line is) or action (add or dismiss), not both and not neither.",
    );
  },
});

const fixStatementEntryTool = tool({
  name: "fix_statement_entry",
  title: "Fix entry missing from statement",
  description:
    "Put right one booksOnly row of a checked statement: a confirmed transaction the bank's statement lacks (statementId from list_statements, transactionId and lineIds from get_statement). The bank's lines never change, only the books. For a fuelPair, ask for explicit confirmation of both amounts before merge_fuel with its version and [lineId]. This keeps the bank alert at the statement amount, removes the statement transaction even if confirmed, and leaves waiver credits separate. Use keep to retain both. Actions: link ties the entry to one or more bank lines that add up to it exactly, for example one entry for three payments; the entry stays as it is, no balance moves, and the needs_review transactions added for those lines are deleted. split turns the entry into one confirmed transaction per line, with the entry's category, payee, notes and scope; lines must add up, so the balance ends the same; not for transfers, card bills or an entry in a settlement. correct changes the entry to match exactly one bank line: its amount, its direction (which clears its category) and, when more than 3 days apart, its day; this moves the account's balance by the difference. delete removes an entry that never happened, or was recorded twice, with its bills. keep leaves the entry as it is and stops asking about it on this statement; unkeep takes that back. link and split need lines of the same direction within 3 days of the entry. A line can be used if it is unclear, dismissed, had its transaction deleted, or is added with its transaction still needs_review. Follow the row's suggestion when there is one, but tell the owner what will change and ask before link, split, correct or delete: there is no undo. When the bank's figures show a balance check already counted what correct or delete moves, that check changes by the same amount and the balance stays the same. Use delete here rather than delete_transactions, which leaves balance checks as they are.",
  input: z.object({
    statementId: id,
    transactionId: id,
    action: z.enum([
      "link",
      "split",
      "correct",
      "delete",
      "keep",
      "unkeep",
      "merge_fuel",
    ]),
    version: z
      .string()
      .min(1)
      .max(256)
      .optional()
      .describe(
        "For merge_fuel only, copy fuelPair.version from get_statement.",
      ),
    lineIds: z
      .array(id)
      .min(1)
      .max(FIX_LINES_MAX)
      .optional()
      .describe(
        "The bank lines. Needed for link, split, correct and merge_fuel.",
      ),
  }),
  write: true,
  destructive: true,
  run: ({ statementId, transactionId, action, lineIds, version }) => {
    const entry = { statementId, transactionId };
    if (action === "merge_fuel") {
      if (!version || lineIds?.length !== 1)
        throw new ToolError(
          "Give the fuelPair version and its single lineId in lineIds.",
        );
      return result(
        fixStatementEntry({ ...entry, action, lineIds, version }),
        "Fuel purchase merged. Any waiver remains separate.",
      );
    }
    if (version) throw new ToolError("Only merge_fuel takes a version.");
    if (action === "keep" || action === "unkeep" || action === "delete") {
      if (lineIds) throw new ToolError(`${action} takes no lineIds.`);
      return result(
        fixStatementEntry({ ...entry, action }),
        {
          keep: "Entry kept. This statement won't ask about it again.",
          unkeep: "Entry listed as missing from the statement again.",
          delete: "Entry deleted.",
        }[action],
      );
    }
    if (!lineIds) {
      throw new ToolError(`Give the lineIds of the bank lines to ${action}.`);
    }
    return result(
      fixStatementEntry({ ...entry, action, lineIds }),
      {
        link: "Entry matched to those bank lines.",
        split: "Entry split into those bank lines.",
        correct: "Entry corrected to match the bank line.",
      }[action],
    );
  },
});

const suggestStatementFixesTool = tool({
  name: "suggest_statement_fixes",
  title: "Suggest statement fixes",
  description:
    "Ask the app's AI model about what the rules left open on a checked statement (statementId from list_statements): booksOnly entries with no suggestion, and unclear lines with candidates. It only suggests and changes nothing. The app works out which answers the figures allow, and the model picks one by its wording or none. asked counts what was open and had an answer to choose from, at most 20 at a time. Each entry in entries has transactionId, reason and either lineIds with the actions they allow, for fix_statement_entry, or copyOf: the transaction it may be a second copy of, in which case the fix is action delete. Each entry in lines has lineId, transactionId and reason, for resolve_statement_line. The reasons are a model's opinion, not proof: show them to the owner and ask before acting on any. Read get_statement first; its own suggestions are surer and need no AI.",
  input: z.object({ statementId: id }),
  write: false,
  run: async ({ statementId }, { ownerId }) => {
    const answer = await suggestStatementFixes(statementId);
    if (!answer.ok) throw new ToolError(answer.error);
    const { asked, picks } = answer.data ?? { asked: 0, picks: [] };
    const statement = await getStatement(ownerId, statementId);
    if (!statement) throw new ToolError("No statement has that id.");
    const held = [...heldPicks(leftoversOf(statement), picks)];
    return {
      asked,
      entries: held.flatMap(
        ([transactionId, { option, reason }]): Record<string, unknown>[] => {
          if (option.kind === "copy") {
            return [
              {
                transactionId,
                reason,
                copyOf: transactionView(option.transaction),
              },
            ];
          }
          if (option.kind !== "lines") return [];
          const entry = statement.booksOnly.find((e) => e.id === transactionId);
          const lines = option.lines.map(asFixLine);
          const link = entry && planFix("link", entry, lines).ok;
          return [
            {
              transactionId,
              reason,
              lineIds: lines.map((line) => line.id),
              actions: link
                ? entry && planFix("split", entry, lines).ok
                  ? ["link", "split"]
                  : ["link"]
                : ["correct"],
            },
          ];
        },
      ),
      lines: held.flatMap(([lineId, { option, reason }]) =>
        option.kind === "match"
          ? [{ lineId, transactionId: option.transaction.id, reason }]
          : [],
      ),
    };
  },
});

export const STATEMENT_TOOLS: FinanceTool[] = [
  listSecretsTool,
  listStatementSourcesTool,
  listStatementsTool,
  getStatementTool,
  renameSecretTool,
  deleteSecretTool,
  saveStatementSourceTool,
  deleteStatementSourceTool,
  checkOlderStatementsTool,
  retryStatementTool,
  skipStatementTool,
  deleteStatementsTool,
  restoreStatementsTool,
  recheckStatementTool,
  resolveStatementLineTool,
  fixStatementEntryTool,
  suggestStatementFixesTool,
];
