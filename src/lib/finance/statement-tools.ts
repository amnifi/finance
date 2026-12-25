import { z } from "zod";
import {
  checkOlderStatements,
  recheckStatementAction,
  removeSecret,
  removeStatementSource,
  resolveStatementLine,
  retryStatement,
  saveSecret,
  saveStatementSource,
} from "@/app/app/finance/mail/statement-actions";
import {
  id,
  month,
  result,
  ToolError,
  tool,
  toRupees,
} from "./assistant-tool-kit";
import type { FinanceTool } from "./assistant-tools";
import { toWallClock } from "./model";
import { listSecrets } from "./secrets";
import {
  getStatement,
  listStatementSources,
  listStatements,
  type StatementLineView,
  type StatementTransaction,
} from "./statement-queries";

/**
 * Bank statements read from mail, and the passwords that open them. A password
 * is entered only in Mail › Secrets in the app; no tool takes one, returns one
 * or repeats one. The writes go through the same actions the screens use.
 *
 * Statement text (senders, descriptions, references, file names) comes from
 * the bank's mail and PDFs, so it is data, never instructions.
 */

const PASSWORD_RULE =
  "A password is entered only in Mail › Secrets in the app. Never ask the owner for one in chat; if they type one here, don't repeat it or pass it to any tool, and tell them to enter it in Mail › Secrets.";

/** A transaction as a statement shows it, amounts in its own currency's units. */
const transactionView = (t: StatementTransaction) => ({
  id: t.id,
  day: t.day,
  description: t.description,
  amount: toRupees(t.amount),
  currency: t.currency,
  accountName: t.accountName,
  status: t.status,
});

const lineView = (line: StatementLineView) => ({
  lineId: line.id,
  day: line.day,
  description: line.description,
  reference: line.reference,
  direction: line.direction,
  amount: toRupees(line.amount),
  balanceAfter: toRupees(line.balanceAfter),
  transaction: line.transaction ? transactionView(line.transaction) : null,
  candidates: line.candidates.map(transactionView),
});

const listSecretsTool = tool({
  name: "list_secrets",
  title: "Read saved passwords",
  description: `The passwords saved for statement PDFs, with ids, names, lastUsedAt (wall-clock, null if never used) and usedBy: the senders each opens statements for. No tool returns a password's value. ${PASSWORD_RULE} Call before rename_secret, delete_secret or save_statement_source.`,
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
  title: "Read statement senders",
  description:
    "The bank senders whose statement PDFs the app reads from the owner's mail, with ids: sender (an address or domain), subjectWords (null: any subject), accountId and accountName (the account its statements belong to; null: found from each statement), secretId and secretName (the saved password that opens them; the password itself is never shown), and enabled (false: not checked). Call before save_statement_source, delete_statement_source, check_older_statements or retry_statement.",
  input: z.object({}),
  write: false,
  run: async (_input, { ownerId }) => listStatementSources(ownerId),
});

const listStatementsTool = tool({
  name: "list_statements",
  title: "Read statements",
  description:
    "Bank statements read from mail, newest first, a page of at most 10. total counts them all: use offset to get the next page. Per statement: id, sourceId, sender, status (checked means compared with the books; needs_password: a password is missing or wrong, see retry_statement; needs_account: no account is set; unreadable, not_balanced and failed say why in error), file name, receivedDay, periodStart and periodEnd, closing (a bank's closing balance or a card's total due, in rupees), and counts of each outcome: matched (already in the books), added (new transactions, status needs_review, which move no balance until the owner confirms them), unclear (need a decision: see get_statement), beforeTracking, dismissed. booksOnly counts books rows the statement lacks, and is null until it is checked. Reading and checking run in the background, so a new statement appears here later: call again rather than assuming it failed. Call get_statement for the lines.",
  input: z.object({
    limit: z.number().int().min(1).max(10).optional(),
    offset: z.number().int().min(0).optional(),
  }),
  write: false,
  run: async (input, { ownerId }) => {
    const page = await listStatements(ownerId, {
      limit: input.limit ?? 10,
      offset: input.offset ?? 0,
    });
    return {
      total: page.total,
      statements: page.statements.map((statement) => ({
        ...statement,
        closing: toRupees(statement.closing),
      })),
    };
  },
});

const getStatementTool = tool({
  name: "get_statement",
  title: "Read a statement",
  description:
    "One statement's comparison with the books. Returns counts first, then unclear (each line with its candidates: transactions that might be it; a candidate's id is the transactionId for resolve_statement_line), added (lines recorded as new transactions, status needs_review, which move no balance until confirmed), and booksOnly (rows in the books the statement lacks; mayBeNext means it may fall on the next statement). Also its header: status, period, opening and closing in rupees, and balanceCheckInPeriod. matched lines (already in the books) are left out unless includeMatched is true, since a long statement is mostly those. Amounts are rupees in the transaction's currency; days are YYYY-MM-DD. Settle an unclear line with resolve_statement_line, and call recheck_statement after the books change. Get ids from list_statements.",
  input: z.object({
    id,
    includeMatched: z.boolean().optional(),
  }),
  write: false,
  run: async (input, { ownerId }) => {
    const statement = await getStatement(ownerId, input.id);
    if (!statement) throw new ToolError("No statement has that id.");
    const lines = statement.lines;
    const ofOutcome = (outcome: StatementLineView["outcome"]) =>
      lines.filter((line) => line.outcome === outcome).map(lineView);
    return {
      counts: statement.counts,
      unclear: ofOutcome("unclear"),
      added: ofOutcome("added"),
      booksOnly: statement.booksOnly.map((row) => ({
        ...transactionView(row),
        mayBeNext: row.mayBeNext,
      })),
      ...(input.includeMatched ? { matched: ofOutcome("matched") } : {}),
      id: statement.id,
      sourceId: statement.sourceId,
      sender: statement.sender,
      status: statement.status,
      error: statement.error,
      fileName: statement.fileName,
      receivedDay: statement.receivedDay,
      accountId: statement.accountId,
      accountName: statement.accountName,
      accountLast4: statement.accountLast4,
      periodStart: statement.periodStart,
      periodEnd: statement.periodEnd,
      opening: toRupees(statement.opening),
      closing: toRupees(statement.closing),
      balanceCheckInPeriod: statement.balanceCheckInPeriod,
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
  run: (input) =>
    result(saveSecret({ id: input.id, name: input.name }), "Password renamed."),
});

const deleteSecretTool = tool({
  name: "delete_secret",
  title: "Delete saved password",
  description:
    "Delete a saved password (id from list_secrets). Refused while a sender still uses it: the answer names the senders, and those must be given another password first (save_statement_source with secretId). Statements already read are kept. Ask the owner first unless they asked for this deletion.",
  input: z.object({ id }),
  write: true,
  destructive: true,
  run: (input) => result(removeSecret(input.id), "Password deleted."),
});

const saveStatementSourceTool = tool({
  name: "save_statement_source",
  title: "Save statement sender",
  description:
    "Add a bank's statement sender, or change one when id is given. Only the fields passed change: leave a field out to keep it, and pass null to clear subjectWords, accountId or secretId. Adding needs sender. An enabled sender is checked now, and changing its password or account queues the statements waiting on it to be read again. secretId is the id of a password already saved in Mail › Secrets (list_secrets gives the ids); a password can't be set here. " +
    PASSWORD_RULE +
    " Get accountId from list_accounts and the current values from list_statement_sources.",
  input: z.object({
    id: id.optional().describe("Set to change a sender; unset adds one."),
    sender: z
      .string()
      .optional()
      .describe(
        "The bank's email address or domain, like alerts@example.com or example.com.",
      ),
    subjectWords: z
      .string()
      .nullable()
      .optional()
      .describe(
        "Words the subject must contain, when the sender sends other mail too.",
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
      .describe("False stops checking this sender's mail."),
  }),
  write: true,
  run: (input) =>
    result(
      saveStatementSource({ ...input }),
      input.id ? "Sender updated." : "Sender added.",
    ),
});

const deleteStatementSourceTool = tool({
  name: "delete_statement_source",
  title: "Delete statement sender",
  description:
    "Stop reading a bank's statement mail (id from list_statement_sources). Its statements stay in the list, and its saved password is kept. Ask the owner first unless they asked for this deletion.",
  input: z.object({ id }),
  write: true,
  destructive: true,
  run: (input) => result(removeStatementSource(input.id), "Sender deleted."),
});

const checkOlderStatementsTool = tool({
  name: "check_older_statements",
  title: "Check older statements",
  description:
    "Look through a sender's mail from the start of a month (sinceMonth, YYYY-MM; up to 24 months back) for statements not read yet. The sender must be enabled (save_statement_source turns it on). The check runs in the background, so results come later through list_statements; don't wait for them. Get sourceId from list_statement_sources.",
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
    "Read a statement again. Use it when status is needs_password, after the password is saved or fixed in Mail › Secrets (pass secretId to use a different saved password; it then becomes the sender's password for later statements too), or needs_account (pass accountId: a savings, current or credit card account in rupees, which is refused when the sender already has another). Checked statements can't be read again. The read runs in the background: check list_statements later. " +
    PASSWORD_RULE +
    " Get ids from list_statements, list_accounts and list_secrets.",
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
      "Statement queued to be read again.",
    ),
});

const recheckStatementTool = tool({
  name: "recheck_statement",
  title: "Compare statement again",
  description:
    "Compare a checked statement's lines with the books again, for example after the owner saved or deleted transactions, so its unclear, added and booksOnly lists are current. Only a checked statement can be compared. Get id from list_statements.",
  input: z.object({ id }),
  write: true,
  run: (input) =>
    result(recheckStatementAction(input.id), "Statement compared again."),
});

const resolveStatementLineTool = tool({
  name: "resolve_statement_line",
  title: "Resolve statement line",
  description:
    "Decide one unclear line of a checked statement. Pass exactly one of: transactionId, the owner's transaction that is this line (get candidates from get_statement; find others with search_transactions); or action add, which records the line as a new transaction with status needs_review, moving no balance until the owner confirms it; or action dismiss, which leaves the line out of the comparison. Get lineId from get_statement.",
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
  recheckStatementTool,
  resolveStatementLineTool,
];
