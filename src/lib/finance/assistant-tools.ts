import { and, count, eq, gte, inArray, lt, ne, sql } from "drizzle-orm";
import { z } from "zod";
import {
  convertTransactions,
  deleteAccount,
  deleteCategories,
  deleteCategory,
  deleteInstitution,
  deleteInstrument,
  deleteLimitGroup,
  deleteTransaction,
  moveCategories,
  reconcileAccount,
  saveAccount,
  saveCategory,
  saveInstitution,
  saveInstrument,
  saveLimitGroup,
  saveTransaction,
  seedCategories,
  setCardBillPaid,
  setTransactionsStatus,
} from "@/app/app/finance/actions";
import {
  dismissFailedMail,
  retryFailedMail,
  setMailQueryAutomation,
} from "@/app/app/finance/automation/actions";
import {
  autoCategorize,
  dismissUncategorised,
  saveFinancePrefs,
  setCategoriesEssential,
} from "@/app/app/finance/insight-actions";
import {
  applyTransactionScope,
  previewTransactionScope,
  setAccountDefaultScope,
  setAccountShare,
  setFamilyDefault,
} from "@/app/app/finance/scope-actions";
import {
  deleteRecurringBill,
  deleteSettlementItem,
  dismissSettlementMatch,
  findBankAlerts,
  linkBankAlert,
  markSettlementItemSent,
  paySettlementItem,
  paySettlementItems,
  saveRecurringBill,
  saveSettlementItem,
  startSettlement,
  undoSettlementItem,
  unmarkSettlementItemSent,
} from "@/app/app/finance/settlement-actions";
import {
  applySettlementTemplate,
  deleteSettlementTemplate,
  renameSettlementTemplate,
  saveSettlementTemplate,
} from "@/app/app/finance/settlement-template-actions";
import {
  browseSettlementTransactions,
  mapSettlementTransaction,
} from "@/app/app/finance/settlement-transaction-actions";
import type { ActionResult } from "@/lib/actions";
import type { AgentToolSpec } from "@/lib/ai/agent";
import { ACCESS_DENIED_ERROR } from "@/lib/app-access";
import { db } from "@/lib/db";
import {
  financeAccounts,
  financeAttachments,
  financeCategories,
  financeSettlementItemSends,
  financeSettlementItems,
  financeTransactionSourceEnum,
  financeTransactions,
} from "@/lib/db/schema/finance";
import { getFamilyFor } from "@/lib/family/access";
import { audit, authorize, done } from "@/lib/finance/action-context";
import {
  currentCycle,
  dayStart,
  loadCardBillLines,
  loadCardDues,
  loadCycles,
  loadPrefs,
  today,
} from "@/lib/finance/analytics";
import {
  billCheck,
  billCycles,
  billMembers,
  plannedCardPayments,
  plannedFor,
} from "@/lib/finance/cards";
import { descendantIds } from "@/lib/finance/categories";
import { BASE_CURRENCY } from "@/lib/finance/currencies";
import {
  addDays,
  cycleEnd,
  defaultCycleMonth,
  parseDay,
} from "@/lib/finance/cycle";
import { semanticMatches } from "@/lib/finance/embedding-store";
import { listFailedMail, listMailQueries } from "@/lib/finance/mail-queries";
import { describeMailGroup, parseMailGroup } from "@/lib/finance/mail-query";
import {
  listMailSyncRuns,
  mailAutomationStatus,
  SYNC_RUNS_MAX,
} from "@/lib/finance/mail-sync-log";
import {
  amountInputValue,
  billBalance,
  billCards,
  FINANCE_TIME_ZONE,
  groupUsage,
  nextMonth,
  rateInputValue,
  toWallClock,
} from "@/lib/finance/model";
import {
  listSettlementMonths,
  listTransactions,
  loadCategories,
  loadCategoryUsage,
  loadFinance,
  loadRecurringBills,
  loadSettlement,
  loadTemplates,
  loadUncategorisedCount,
  summarizeTransactions,
  type TransactionFilters,
} from "@/lib/finance/queries";
import { learnRules } from "@/lib/finance/rules";
import { loadScopeContext } from "@/lib/finance/scope-store";
import { loadSendCandidates, suggestFor } from "@/lib/finance/settlement-link";
import { linkState } from "@/lib/finance/settlement-match";
import { lineState } from "@/lib/finance/settlement-sheet";
import { loadAccountGrants } from "@/lib/finance/sharing";
import type { PendingDetail } from "./assistant-pending";
import {
  id,
  month,
  pageToolResult,
  RESULT_MAX,
  result,
  ToolError,
  tool,
  toRupees,
} from "./assistant-tool-kit";
import { AUTOMATION_TOOLS } from "./automation-tools";
import { DASHBOARD_TOOLS } from "./dashboard-tools";
import { DISCOVERY_TOOLS } from "./discovery-tools";
import { INSIGHT_TOOLS } from "./insight-tools";
import { COVERAGE_TOOLS } from "./statement-coverage-tools";
import { STATEMENT_TOOLS, statementCardNames } from "./statement-tools";
import { browseFilters } from "./transaction-query";

export { id, month, result, ToolError, tool } from "./assistant-tool-kit";

/**
 * What the finance assistant can do. Reads query the owner's records
 * directly; every write goes through the same server action the pages use,
 * so validation, permissions, the audit log and balance posting are exactly
 * the ones a person gets clicking through the forms.
 *
 * Amounts cross this boundary in rupees (the model reads and writes 1250.5),
 * and are minor units everywhere else.
 */

export type ToolContext = {
  ownerId: string;
  /** Whether the caller is a site admin: only decides which tools the model
   * is told about; the admin tools re-check it themselves on every call. */
  siteAdmin?: boolean;
};

export type FinanceTool = {
  name: string;
  /** Shown on the approval card. */
  title: string;
  description: string;
  input: z.ZodObject;
  /** Writes wait for the person to approve them before they run. */
  write: boolean;
  /** Deletes and other changes that can't be undone with one click. */
  destructive?: boolean;
  run: (input: never, ctx: ToolContext) => Promise<unknown>;
};

const scopeInput = z
  .enum(["personal", "family"])
  .describe(
    "personal = private to the owner; family = shared with the owner's family. Only money-out transactions can be family; transfers, card bill payments and money in are always personal. Leave it out to follow the account's default and then the owner's familyDefault (see list_accounts); if that is 'ask', the call fails and you must ask the owner which one. An edit that leaves it out keeps the scope a confirmed row already has.",
  );
const ids = z.array(id).min(1).max(50);
export const rupees = z.number().finite();
export const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => parseDay(value) !== null, "Not a real calendar date.")
  .describe("YYYY-MM-DD");
const wallClock = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/)
  .describe(`YYYY-MM-DDTHH:mm, in ${FINANCE_TIME_ZONE}`);

/** Rupees to the string a form field holds. */
export const field = (value: number) =>
  (Math.round(value * 100) / 100).toFixed(2);

export function form(
  values: Record<string, string | null | undefined>,
): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) {
    if (value != null) data.set(key, value);
  }
  return data;
}

// ---------------------------------------------------------------------- reads

const listAccounts = tool({
  name: "list_accounts",
  title: "Read accounts",
  description:
    "Every bank, account (savings, current, cash, credit card, fixed or recurring deposit, loan), payment method (debit card, UPI ID) and shared credit limit, with ids and balances in rupees. A card's or loan's balance is what is owed; cards sharing one statement are one bill, so add their balances (billBalance) rather than reading either alone, as a payment lands on one and the spending on the other. Also the owner's family (null when they are in none) with each member's id, the owner's familyDefault (family, personal or ask: what new spending does when its account has no default), and per account its defaultScope (family, personal, or null to follow familyDefault) and sharing: the members it is shared with, as level view or use and whether showBalance is on (members not listed see nothing). Sharing switch: familySharingEnabled is false while the site admin or the family owner has Family sharing off, so everything saves Personal and an explicit Family choice is refused; marks and sharing choices are kept. Call this before anything that needs an account id or a family member id.",
  input: z.object({}),
  write: false,
  run: async (_input, { ownerId }) => {
    const [data, family, grants, scopeContext] = await Promise.all([
      loadFinance(ownerId),
      getFamilyFor(ownerId),
      loadAccountGrants(ownerId),
      loadScopeContext(db, ownerId),
    ]);
    const bank = new Map(data.institutions.map((i) => [i.id, i.name]));
    return {
      family: family
        ? {
            name: family.name,
            members: family.members
              .filter((m) => m.userId !== ownerId)
              .map((m) => ({ id: m.userId, name: m.name })),
          }
        : null,
      familyDefault: scopeContext.familyDefault,
      // False while the site admin or the family's owner has Family sharing
      // off: everything then saves Personal, and a Family request is refused.
      familySharingEnabled: family ? scopeContext.sharingOff === null : null,
      banks: data.institutions.map((i) => ({ id: i.id, name: i.name })),
      sharedLimits: data.limitGroups.map((g) => ({
        id: g.id,
        name: g.name,
        bank: bank.get(g.institutionId) ?? null,
        creditLimit: toRupees(g.creditLimit),
        used: toRupees(groupUsage(g, data.accounts).used),
        available: toRupees(groupUsage(g, data.accounts).available),
      })),
      accounts: data.accounts.map((a) => ({
        id: a.id,
        name: a.name,
        type: a.type,
        bank: a.institutionId ? (bank.get(a.institutionId) ?? null) : null,
        institutionId: a.institutionId,
        last4: a.last4,
        currency: a.currency,
        balance: toRupees(a.balance),
        billBalance:
          a.type === "credit_card"
            ? toRupees(billBalance(a, data.accounts))
            : null,
        creditLimit: toRupees(a.creditLimit),
        limitGroupId: a.limitGroupId,
        statementDay: a.statementDay,
        dueDay: a.dueDay,
        startDate: a.startDate,
        maturityDate: a.maturityDate,
        interestRatePercent:
          a.interestRate == null ? null : a.interestRate / 100,
        installment: toRupees(a.installment),
        loanAmount: toRupees(a.loanAmount),
        defaultScope: a.defaultScope,
        sharing: (grants.get(a.id) ?? []).map((g) => ({
          memberId: g.granteeId,
          name: g.granteeName,
          level: g.level,
          showBalance: g.showBalance,
        })),
      })),
      paymentMethods: data.instruments.map((i) => ({
        id: i.id,
        type: i.type,
        label: i.label,
        identifier: i.identifier,
        accountId: i.accountId,
      })),
    };
  },
});

const listCardBills = tool({
  name: "list_card_bills",
  title: "Read card bills",
  description:
    "Each credit card's current bill from its latest statement: what it billed (worked out from transactions, an estimate), what was paid towards it since, what is still due, the due date, and whether it is paid, overdue or marked paid by hand. settlementMonth is the month whose settlement pays it: the one with a card bill line to it, paid since the statement or still planned, else the running month (the settlement page shows the bill there). planned is what that settlement has in unpaid bill_settlement lines to the card; actual is that plan, or once paid what the payments came to, with gap over (+) or short (-) of what was owed. Cards on a shared limit with one statement are one bill: it is listed under the pool card that has the due day, coversAccountIds names every card on it, and billed, paid and planned count all of them. The owner pays the combined amount to any one card of the pool and that settles the bill; a settlement has one card bill line per pool, and a payment landing on one card makes that card's own balance negative while its partner stays positive, so read billBalance, never a single card's balance. Only cards with a due day set (or pooled with one) have a bill. Use it to answer what is due or overdue before paying or marking a bill.",
  input: z.object({}),
  write: false,
  run: async (_input, { ownerId }) => {
    const data = await loadFinance(ownerId);
    const cards = data.accounts.filter((a) => a.type === "credit_card");
    const on = today();
    const [dues, cycles, lines] = await Promise.all([
      loadCardDues(ownerId, cards, on),
      loadCycles(ownerId),
      loadCardBillLines(ownerId),
    ]);
    // As the settlement page places them: each bill on the sheet that pays
    // it, else on the cycle running now.
    const running = currentCycle(cycles)?.month ?? defaultCycleMonth(on);
    const owners = billCycles(
      [...dues].map(([key, due]) => ({
        key,
        cardIds: due.cardIds,
        since: dayStart(addDays(due.statementDay, 1)),
      })),
      lines,
      new Map(
        cycles.map((c) => [
          c.id,
          { start: c.periodStart, end: cycleEnd(cycles, c) },
        ]),
      ),
    );
    const monthOf = (key: string) =>
      cycles.find((c) => c.id === owners.get(key))?.month ?? running;
    const months = [...new Set([...dues.keys()].map(monthOf))];
    const plansByMonth = new Map(
      await Promise.all(
        months.map(async (m) => {
          const settlement = await loadSettlement(ownerId, m);
          const plans = plannedCardPayments(
            (settlement?.items ?? []).map(({ item, paidAt }) => ({
              ...item,
              paid: paidAt !== null,
            })),
          );
          return [m, plans] as const;
        }),
      ),
    );
    return {
      bills: cards.flatMap((card) => {
        const due = dues.get(card.id);
        if (!due) return [];
        const settlementMonth = monthOf(card.id);
        const plans = plansByMonth.get(settlementMonth) ?? new Map();
        const planned = plannedFor(plans, due.cardIds);
        const check = billCheck(due, planned);
        return [
          {
            accountId: card.id,
            card: card.name,
            last4: card.last4,
            coversAccountIds: due.cardIds,
            statementDate: due.statementDay,
            dueDate: due.dueDay,
            settlementMonth,
            daysLeft: due.daysLeft,
            billed: toRupees(due.billed),
            paidSinceStatement: toRupees(due.paidSince),
            remaining: toRupees(due.remaining),
            paid: due.paid,
            overdue: due.overdue,
            markedPaid: due.markedPaid,
            planned: toRupees(planned),
            actual: check.actual === null ? null : toRupees(check.actual),
            actualSource: check.source,
            gap: toRupees(check.gap),
          },
        ];
      }),
    };
  },
});

/** Each category with its full path, so "Food > Groceries" reads plainly. */
async function categoryList(ownerId: string) {
  const categories = await loadCategories(ownerId);
  const byId = new Map(categories.map((c) => [c.id, c]));
  const path = (cid: string) => {
    const names: string[] = [];
    let at = byId.get(cid);
    for (let guard = 0; at && guard < 20; guard++) {
      names.unshift(at.name);
      at = at.parentId ? byId.get(at.parentId) : undefined;
    }
    return names.join(" > ");
  };
  return { categories, path };
}

export const CATEGORY_INSTRUCTIONS =
  "Use list_categories with query to find a category by part of its path. For a full list or an unresolved match, keep the same filters and pass nextOffset as offset while more is true. Do not infer a category is absent from a partial list.";

const listCategories = tool({
  name: "list_categories",
  title: "Read categories",
  description:
    "A page of expense and income categories. Each includes its id, kind, parent, full path, needWant (expense only: need, want, or auto = follows its parent), plus what is filed directly in it (not its subcategories): monthSpend this calendar month in rupees (expense: money out less refunds; income: money in), transactionCount all-time, ruleCount merchant rules, and recurringBillCount / settlementLineCount / templateLineCount for the bills and plans using it. Call this before filing a transaction, planning a budget line or deleting a category. uncategorisedCount is how many day-to-day transactions have no category. Filter by query (case-insensitive substring of full path) or kind. When more is true, use nextOffset as offset with the same filters.",
  input: z.object({
    query: z.string().trim().min(1).max(100).optional(),
    kind: z.enum(["expense", "income"]).optional(),
    offset: z.number().int().nonnegative().optional(),
    limit: z
      .number()
      .int()
      .min(1)
      .max(50)
      .optional()
      .describe("Up to 40 by default. Large pages may return fewer rows."),
  }),
  write: false,
  run: async (input, { ownerId }) => {
    const [{ categories, path }, usage, uncategorisedCount] = await Promise.all(
      [
        categoryList(ownerId),
        loadCategoryUsage(ownerId),
        loadUncategorisedCount(ownerId),
      ],
    );
    const byId = new Map(usage.map((u) => [u.categoryId, u]));
    const query = input.query?.toLowerCase();
    const matches = categories.filter(
      (c) =>
        (!input.kind || c.kind === input.kind) &&
        (!query || path(c.id).toLowerCase().includes(query)),
    );
    return pageToolResult(
      { ...input, limit: input.limit ?? 40 },
      matches.length,
      (start, end) => ({
        uncategorisedCount,
        total: matches.length,
        categories: matches.slice(start, end).map((c) => {
          const u = byId.get(c.id);
          return {
            id: c.id,
            name: c.name,
            path: path(c.id),
            kind: c.kind,
            parentId: c.parentId,
            needWant:
              c.kind !== "expense"
                ? null
                : c.essential === null
                  ? "auto"
                  : c.essential
                    ? "need"
                    : "want",
            monthSpend: toRupees(u?.monthSpendMinor ?? 0),
            transactionCount: u?.txnCount ?? 0,
            ruleCount: u?.ruleCount ?? 0,
            recurringBillCount: u?.recurringBillCount ?? 0,
            settlementLineCount: u?.settlementItemCount ?? 0,
            templateLineCount: u?.templateItemCount ?? 0,
          };
        }),
      }),
    );
  },
});

const searchInput = z.object({
  query: z
    .string()
    .max(100)
    .optional()
    .describe(
      "Words in the description, payee, reference or notes. Also matches by meaning when embeddings are set up.",
    ),
  accountId: id.optional().describe("Either side of the transaction."),
  categoryId: id
    .optional()
    .describe("Includes everything filed under its subcategories."),
  uncategorised: z.boolean().optional(),
  month: month.optional(),
  from: day.optional().describe("First day, inclusive."),
  to: day.optional().describe("Last day, inclusive."),
  direction: z
    .enum(["debit", "credit"])
    .optional()
    .describe("debit = money out"),
  type: z.enum(["transaction", "bill_settlement", "transfer"]).optional(),
  status: z
    .enum(["confirmed", "needs_review", "ignored"])
    .optional()
    .describe("Unset shows everything except ignored."),
  source: z
    .enum(financeTransactionSourceEnum.enumValues)
    .optional()
    .describe(
      "How it was recorded: gmail = read from a bank email (source.kind mail in the results), statement = added from a bank statement, manual = added by hand. A bank email's transaction that a statement line matched stays gmail.",
    ),
  payee: z.string().max(80).optional(),
  minAmount: rupees.optional(),
  maxAmount: rupees.optional(),
  sort: z.enum(["date", "amount"]).optional(),
  order: z.enum(["asc", "desc"]).optional(),
  limit: z.number().int().min(1).max(50).optional().describe("Default 25."),
  offset: z.number().int().min(0).optional(),
});

async function filtersFor(
  ownerId: string,
  input: z.infer<typeof searchInput>,
): Promise<TransactionFilters> {
  let categoryIds: string[] | undefined;
  if (input.categoryId) {
    const categories = await loadCategories(ownerId);
    categoryIds = [
      input.categoryId,
      ...descendantIds(categories, input.categoryId),
    ];
  }
  const query = input.query?.trim();
  return {
    accountId: input.accountId,
    categoryIds,
    uncategorised: input.uncategorised,
    month: input.month,
    from: input.from ? dayStart(input.from) : undefined,
    to: input.to ? dayStart(addDays(input.to, 1)) : undefined,
    direction: input.direction,
    type: input.type,
    status: input.status,
    source: input.source,
    payee: input.payee,
    amountMin:
      input.minAmount != null ? Math.round(input.minAmount * 100) : undefined,
    amountMax:
      input.maxAmount != null ? Math.round(input.maxAmount * 100) : undefined,
    q: query || undefined,
    semantic: query ? await semanticMatches(ownerId, query) : null,
  };
}

const searchTransactions = tool({
  name: "search_transactions",
  title: "Search transactions",
  description:
    "Find transactions, bill settlements and transfers, newest first, with totals over everything that matches (not just the page returned). Totals count confirmed rows only; bill settlements are reported apart since the purchases they pay were already counted. Each row's scope is personal (private) or family (shared with the owner's family).",
  input: searchInput,
  write: false,
  run: async (input, { ownerId }) => {
    const filters = await filtersFor(ownerId, input);
    const [rows, totals, finance, { path }] = await Promise.all([
      listTransactions(
        ownerId,
        filters,
        { limit: input.limit ?? 25, offset: input.offset ?? 0 },
        {
          sort: input.sort === "amount" ? "amount" : "date",
          dir: input.order ?? "desc",
        },
      ),
      summarizeTransactions(ownerId, filters),
      loadFinance(ownerId),
      categoryList(ownerId),
    ]);
    const account = new Map(finance.accounts.map((a) => [a.id, a.name]));
    return {
      matching: totals.count,
      moneyIn: toRupees(totals.moneyIn),
      moneyOut: toRupees(totals.moneyOut),
      billsPaid: toRupees(totals.billsPaid),
      waitingForReviewOverall: totals.needsReview,
      transactions: rows.map(({ transaction: t, email }) => ({
        id: t.id,
        at: toWallClock(t.occurredAt),
        type: t.type,
        direction: t.direction,
        amount: toRupees(t.amount),
        currency: t.currency,
        ...(t.originalCurrency
          ? {
              original: `${toRupees(t.originalAmount)} ${t.originalCurrency}`,
            }
          : {}),
        description: t.description,
        payee: t.counterparty,
        account: t.accountId ? (account.get(t.accountId) ?? null) : null,
        accountId: t.accountId,
        toAccount: t.settledAccountId
          ? (account.get(t.settledAccountId) ?? null)
          : null,
        category: t.categoryId ? path(t.categoryId) : null,
        categoryId: t.categoryId,
        status: t.status,
        scope: t.scope,
        reference: t.reference,
        notes: t.notes,
        // Where an imported row came from: the alert mail it was read from,
        // the same source the transactions page stamps beside it.
        source:
          t.source === "gmail" && email?.receivedAt
            ? {
                kind: "mail",
                mailbox: email.mailbox ?? null,
                from: email.fromAddress ?? null,
                subject: email.subject ?? null,
                receivedAt: toWallClock(email.receivedAt),
              }
            : { kind: t.source },
      })),
    };
  },
});

const spendingByCategory = tool({
  name: "spending_by_category",
  title: "Total by category",
  description:
    "Confirmed money out (or in) totalled per category over a month or a date range, largest first. Transfers filed under a category count; card bill payments never do.",
  input: z.object({
    month: month.optional(),
    from: day.optional(),
    to: day.optional().describe("Inclusive."),
    direction: z
      .enum(["debit", "credit"])
      .optional()
      .describe("Default debit (spending)."),
  }),
  write: false,
  run: async (input, { ownerId }) => {
    const t = financeTransactions;
    const start = input.month
      ? dayStart(`${input.month}-01`)
      : input.from
        ? dayStart(input.from)
        : null;
    const end = input.month
      ? dayStart(`${nextMonth(input.month)}-01`)
      : input.to
        ? dayStart(addDays(input.to, 1))
        : null;
    const rows = await db
      .select({
        categoryId: t.categoryId,
        total: sql<number>`coalesce(sum(${t.amount}), 0)`.mapWith(Number),
        count: count(),
      })
      .from(t)
      .where(
        and(
          eq(t.userId, ownerId),
          eq(t.status, "confirmed"),
          ne(t.type, "bill_settlement"),
          eq(t.direction, input.direction ?? "debit"),
          start ? gte(t.occurredAt, start) : undefined,
          end ? lt(t.occurredAt, end) : undefined,
        ),
      )
      .groupBy(t.categoryId);
    const { path } = await categoryList(ownerId);
    return rows
      .map((row) => ({
        category: row.categoryId ? path(row.categoryId) : "Uncategorised",
        categoryId: row.categoryId,
        total: toRupees(row.total),
        transactions: row.count,
      }))
      .sort((a, b) => (b.total ?? 0) - (a.total ?? 0));
  },
});

const getSettlement = tool({
  name: "get_settlement",
  title: "Read settlement",
  description:
    "A month's settlement: the pay cycle it covers, its bills and transfers to pay, and its budget lines, each with whether it is paid. Each line also has link: pending (unpaid), matched (linked to a confirmed payment), waiting_for_alert (ticked and recorded by the app; the bank's alert will merge into it when it is imported, so nothing is entered twice) or done_without_payment (ticked, no transaction). noBankAlert is true on a waiting_for_alert line ticked more than 3 days ago with no alert: the screen calls it 'Paid · no bank alert'; find_bank_alerts lists the imported payments it could be and link_bank_alert links the right one. transactionId is the linked transaction. repeats says whether a bill or transfer line starts the next cycle. A card bill line pays a whole statement: cards on one shared limit (coversAccounts lists every card on it) are one bill, and paying any one of them settles it. sendLater lines are family money: ticking one records the transfer that sets it aside (to toAccount), sentAt says when it was marked sent, sentTransactionIds are the later debits linked, and sendCandidates lists debits from toAccount since it was set aside that mark_settlement_item_sent can link. On an unpaid line suggestion, when present, is the one imported bank alert that looks like its payment (kind exact: a tick links it; near: only offered, differenceRupees says by how much); confirm it with pay_settlement_item transactionId, or reject it with dismiss_settlement_match. Without a month, lists which months have one.",
  input: z.object({ month: month.optional() }),
  write: false,
  run: async (input, { ownerId }) => {
    if (!input.month) return { months: await listSettlementMonths(ownerId) };
    const data = await loadSettlement(ownerId, input.month);
    if (!data) return { month: input.month, started: false };
    const [finance, { path }] = await Promise.all([
      loadFinance(ownerId),
      categoryList(ownerId),
    ]);
    const account = new Map(finance.accounts.map((a) => [a.id, a.name]));
    const cards = finance.accounts.filter((a) => a.type === "credit_card");
    const bills = billCards(cards);
    const sends = await db
      .select()
      .from(financeSettlementItemSends)
      .where(eq(financeSettlementItemSends.userId, ownerId));
    const lines = await Promise.all(
      data.items.map(async ({ item, paidAt }) => {
        const bill = item.targetAccountId
          ? bills.get(item.targetAccountId)
          : undefined;
        const covers =
          item.type === "bill_settlement" && bill
            ? billMembers(bills, bill)
            : null;
        const suggestion = await suggestFor(db, ownerId, item);
        const set = item.sendLater && item.transactionId && paidAt;
        const candidates =
          set && item.targetAccountId && !item.sentAt
            ? await loadSendCandidates(
                db,
                ownerId,
                item.targetAccountId,
                paidAt,
              )
            : [];
        return {
          id: item.id,
          section: item.section,
          name: item.name,
          type: item.type,
          account: item.accountId
            ? (account.get(item.accountId) ?? null)
            : null,
          toAccount: item.targetAccountId
            ? (account.get(item.targetAccountId) ?? null)
            : null,
          coversAccounts:
            covers && covers.length > 1
              ? covers.map((c) => ({ id: c, name: account.get(c) ?? null }))
              : null,
          category: item.categoryId ? path(item.categoryId) : null,
          amount: toRupees(item.amount),
          paid: paidAt ? toWallClock(paidAt) : null,
          repeats: item.section === "budget" ? null : item.repeats,
          sendLater: item.sendLater,
          sentAt: item.sentAt ? toWallClock(item.sentAt) : null,
          sentTransactionIds: sends
            .filter((x) => x.itemId === item.id)
            .map((x) => x.transactionId),
          sendCandidates: candidates.map((row) => ({
            transactionId: row.id,
            description: row.description,
            amount: toRupees(row.amount),
            at: toWallClock(row.occurredAt),
          })),
          link: item.section === "budget" ? null : linkState(item),
          // Ticked three days ago or more and still no bank alert: the app
          // stops saying it waits. A later alert still matches.
          noBankAlert:
            item.section !== "budget" &&
            !item.sendLater &&
            lineState(item, false, { paidAt, now: new Date() }) === "noalert",
          transactionId: item.transactionId,
          suggestion: suggestion
            ? {
                transactionId: suggestion.row.id,
                kind: suggestion.kind,
                description: suggestion.row.description,
                reference: suggestion.row.reference,
                at: toWallClock(suggestion.row.occurredAt),
                amount: toRupees(suggestion.row.amount),
                differenceRupees: toRupees(
                  suggestion.row.amount - (item.amount ?? 0),
                ),
              }
            : null,
          notes: item.notes,
        };
      }),
    );
    return {
      id: data.settlement.id,
      month: data.settlement.month,
      periodStart: toWallClock(data.settlement.periodStart),
      periodEnd: data.settlement.periodEnd
        ? toWallClock(data.settlement.periodEnd)
        : null,
      items: lines,
    };
  },
});

const listRecurringBills = tool({
  name: "list_recurring_bills",
  title: "Read recurring bills",
  description:
    "Bills and transfers copied into every new month's settlement, with ids. sendLater marks family money: a transfer each month's sheet sets aside and the owner marks sent later.",
  input: z.object({}),
  write: false,
  run: async (_input, { ownerId }) =>
    (await loadRecurringBills(ownerId)).map((bill) => ({
      id: bill.id,
      name: bill.name,
      type: bill.type,
      accountId: bill.accountId,
      targetAccountId: bill.targetAccountId,
      categoryId: bill.categoryId,
      amount: toRupees(bill.amount),
      sendLater: bill.sendLater,
    })),
});

const listSettlementTemplates = tool({
  name: "list_settlement_templates",
  title: "Read settlement templates",
  description:
    "Saved plans for a whole cycle, each with its id and its bill, transfer and budget lines. A blank amount on a bill means it varies, and a blank card bill starts at what the card owes. Call before start_settlement with a templateId or apply_settlement_template.",
  input: z.object({}),
  write: false,
  run: async (_input, { ownerId }) =>
    (await loadTemplates(ownerId)).map((template) => ({
      id: template.id,
      name: template.name,
      items: template.items.map((item) => ({
        section: item.section,
        name: item.name,
        type: item.type,
        accountId: item.accountId,
        targetAccountId: item.targetAccountId,
        categoryId: item.categoryId,
        amount: toRupees(item.amount),
        notes: item.notes,
      })),
    })),
});

const listMailQueriesTool = tool({
  name: "list_mail_queries",
  title: "Read saved mail queries",
  description:
    "The owner's mail rules: saved Gmail searches for bank and card alerts, shown in the app under Automation › Settings › Transaction rules, with ids, the Gmail query each runs, and whether it imports new mail automatically (autoImport) and confirms what it imports (autoConfirm). Call before set_mail_automation.",
  input: z.object({}),
  write: false,
  run: async (_input, { ownerId }) =>
    (await listMailQueries(ownerId)).map((query) => ({
      id: query.id,
      name: query.name,
      gmailQuery: query.gmailQuery,
      conditions: query.conditions,
      autoImport: query.autoImport,
      autoConfirm: query.autoConfirm,
    })),
});

const listFailedMailTool = tool({
  name: "list_failed_mail",
  title: "Read failed emails",
  description:
    "Bank and card emails read in the last 30 days that could not become a transaction and are still waiting for the owner, newest first: id, sender, subject, when received, and the reason (error), as listed under Automation › Imports › Failed. Emails since imported or dismissed are left out. canRetry is false when its Gmail account was removed. Call before retry_failed_mail or dismiss_failed_mail. Before suggesting a dismissal, check with search_transactions whether the payment is already recorded.",
  input: z.object({}),
  write: false,
  run: async (_input, { ownerId }) =>
    (await listFailedMail(ownerId)).map((m) => ({
      id: m.id,
      from: m.from,
      subject: m.subject,
      receivedAt: toWallClock(m.receivedAt),
      error: m.error,
      canRetry: m.mailboxId !== null,
    })),
});

const listMailSyncRunsTool = tool({
  name: "list_mail_sync_runs",
  title: "Read mail automation log",
  description:
    "What automatic mail import did: each mailbox's last automatic check and whether Gmail push is active (otherwise it polls every 15 minutes), then the latest syncs that read mail or failed, newest first, with counts per saved query, the transactions created (amount, description, payee, account and status — or deleted: true if one was removed since), and any error. Checks that found no new mail leave no run, so a failed run can be the latest after the problem is fixed: it is over if its mailbox is active and lastCheckedAt is later than the run, or if it lost Gmail access and the mailbox is active again. A mailbox with status needs_reauth must be reconnected under Automation › Settings › Gmail connections. Use when asked whether automation is working, why an alert was not imported, or what it imported recently. Kept 30 days.",
  input: z.object({
    limit: z.number().int().min(1).max(SYNC_RUNS_MAX).optional(),
  }),
  write: false,
  run: async (input, { ownerId }) => {
    const [mailboxes, runs] = await Promise.all([
      mailAutomationStatus(ownerId),
      listMailSyncRuns(ownerId, { limit: input.limit ?? 20 }),
    ]);
    // The runs only keep ids: look the transactions up so a reply can say
    // what was imported, not just how many. Owner-scoped, and an id whose
    // transaction was deleted since comes back marked rather than dropped.
    const ids = [...new Set(runs.flatMap((r) => r.transactionIds))];
    const [rows, finance] = await Promise.all([
      ids.length
        ? db
            .select({
              id: financeTransactions.id,
              occurredAt: financeTransactions.occurredAt,
              type: financeTransactions.type,
              direction: financeTransactions.direction,
              amount: financeTransactions.amount,
              currency: financeTransactions.currency,
              description: financeTransactions.description,
              counterparty: financeTransactions.counterparty,
              accountId: financeTransactions.accountId,
              status: financeTransactions.status,
            })
            .from(financeTransactions)
            .where(
              and(
                eq(financeTransactions.userId, ownerId),
                inArray(financeTransactions.id, ids),
              ),
            )
        : [],
      ids.length ? loadFinance(ownerId) : null,
    ]);
    const account = new Map(
      (finance?.accounts ?? []).map((a) => [a.id, a.name]),
    );
    const transaction = new Map(
      rows.map((t) => [
        t.id,
        {
          id: t.id,
          at: toWallClock(t.occurredAt),
          type: t.type,
          direction: t.direction,
          amount: toRupees(t.amount),
          currency: t.currency,
          description: t.description,
          payee: t.counterparty,
          account: t.accountId ? (account.get(t.accountId) ?? null) : null,
          accountId: t.accountId,
          status: t.status,
        },
      ]),
    );
    const now = Date.now();
    return {
      mailboxes: mailboxes.map((m) => ({
        id: m.id,
        email: m.email,
        status: m.status,
        lastCheckedAt: m.lastCheckedAt ? toWallClock(m.lastCheckedAt) : null,
        push: m.watchExpiresAt !== null && m.watchExpiresAt.getTime() > now,
      })),
      runs: runs.map((r) => ({
        id: r.id,
        mailboxId: r.mailboxId,
        mailboxEmail: r.mailboxEmail,
        trigger: r.trigger,
        outcome: r.outcome,
        startedAt: toWallClock(r.startedAt),
        imported: r.imported,
        confirmed: r.confirmed,
        skipped: r.skipped,
        failed: r.failed,
        alreadyRead: r.alreadyRead,
        queries: r.queries,
        transactions: r.transactionIds.map(
          (txId) => transaction.get(txId) ?? { id: txId, deleted: true },
        ),
        error: r.error,
      })),
    };
  },
});

// --------------------------------------------------------------------- writes

const saveInstitutionTool = tool({
  name: "save_bank",
  title: "Save bank",
  description: "Add a bank, or rename one when id is given.",
  input: z.object({ id: id.optional(), name: z.string().min(1).max(80) }),
  write: true,
  run: (input) =>
    result(
      saveInstitution(form({ id: input.id, name: input.name })),
      input.id ? "Bank renamed." : "Bank added.",
    ),
});

const deleteInstitutionTool = tool({
  name: "delete_bank",
  title: "Delete bank",
  description:
    "Delete a bank. Its accounts, their payment methods, transactions and shared limits go with it.",
  input: z.object({ id }),
  write: true,
  destructive: true,
  run: (input) => result(deleteInstitution(input.id), "Bank deleted."),
});

const accountInput = z.object({
  id: id.optional().describe("Set to edit; unset adds a new account."),
  type: z
    .enum([
      "savings",
      "current",
      "cash",
      "credit_card",
      "fixed_deposit",
      "recurring_deposit",
      "loan",
    ])
    .optional()
    .describe("Required for a new account."),
  name: z.string().min(1).max(80).optional(),
  institutionId: id.nullable().optional(),
  last4: z
    .string()
    .regex(/^\d{4}$/)
    .nullable()
    .optional(),
  balance: rupees.optional().describe("For a card or loan: what is owed."),
  creditLimit: rupees.nullable().optional(),
  limitGroupId: id.nullable().optional().describe("A shared credit limit."),
  statementDay: z.number().int().min(1).max(31).nullable().optional(),
  dueDay: z
    .number()
    .int()
    .min(1)
    .max(31)
    .nullable()
    .optional()
    .describe("A loan's EMI day."),
  startDate: day.nullable().optional(),
  maturityDate: day.nullable().optional(),
  interestRatePercent: z.number().min(0).max(50).nullable().optional(),
  installment: rupees
    .nullable()
    .optional()
    .describe("Monthly RD installment or loan EMI."),
  loanAmount: rupees.nullable().optional(),
  recordBalanceChange: z
    .boolean()
    .optional()
    .describe(
      "When editing a bank, cash or deposit account's balance: true records the difference as a transaction (missing money under 'Unaccounted spending', found money as money in), the way check_balance does; false or left out overwrites it with nothing recorded. Ask the owner which they want.",
    ),
});

/** A value the model left out keeps what the record has. */
function pick<T>(given: T | undefined, current: T): T {
  return given === undefined ? current : given;
}

const getAlertSettings = tool({
  name: "get_alert_settings",
  title: "Read alert settings",
  description:
    "The person's alert thresholds and daily summary: the budget warning share, the large and small spend amounts in rupees, whether the daily summary email is on, and the time it goes out (HH:MM, India time). Non-urgent alerts (budget, large spend, fee, card bill due soon) are emailed once a day in that summary, or not at all when it is off; overdue card bills and a storage connector that needs reconnecting are always emailed at once.",
  input: z.object({}),
  write: false,
  run: async (_input, { ownerId }) => {
    const prefs = await loadPrefs(ownerId);
    return {
      budgetAlertPercent: prefs.budgetAlertPercent,
      largeSpendThresholdRupees: prefs.largeSpendThreshold / 100,
      smallSpendThresholdRupees: prefs.smallSpendThreshold / 100,
      summaryEnabled: prefs.summaryEnabled,
      summaryTime: prefs.summaryTime,
    };
  },
});

const saveAlertSettings = tool({
  name: "save_alert_settings",
  title: "Save alert settings",
  description:
    "Change the person's alert settings; only the fields passed change. summaryEnabled turns the daily summary email on or off (off means budget, large spend, fee and due-soon alerts are not emailed at all, they still show in the app). summaryTime is HH:MM in India time, default 20:00. Call get_alert_settings first to show the current values.",
  input: z.object({
    summaryEnabled: z.boolean().optional(),
    summaryTime: z
      .string()
      .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
      .optional()
      .describe("HH:MM, 24-hour, India time"),
    budgetAlertPercent: z.number().int().min(1).max(100).optional(),
    largeSpendThresholdRupees: z.number().positive().optional(),
    smallSpendThresholdRupees: z.number().positive().optional(),
  }),
  write: true,
  run: async (input, { ownerId }) => {
    const now = await loadPrefs(ownerId);
    return result(
      saveFinancePrefs(
        form({
          largeSpendThreshold: field(
            pick(
              input.largeSpendThresholdRupees,
              now.largeSpendThreshold / 100,
            ),
          ),
          smallSpendThreshold: field(
            pick(
              input.smallSpendThresholdRupees,
              now.smallSpendThreshold / 100,
            ),
          ),
          budgetAlertPercent: String(
            pick(input.budgetAlertPercent, now.budgetAlertPercent),
          ),
          summaryEnabled: pick(input.summaryEnabled, now.summaryEnabled)
            ? "on"
            : "off",
          summaryTime: pick(input.summaryTime, now.summaryTime),
        }),
      ),
      "Alert settings saved.",
    );
  },
});

const saveAccountTool = tool({
  name: "save_account",
  title: "Save account",
  description:
    "Add an account, or edit one when id is given (only the fields passed change). Changing a bank, cash or deposit balance overwrites it unless recordBalanceChange is true, which records the difference as a transaction. Card and loan balances are always overwritten.",
  input: accountInput,
  write: true,
  run: async (input, { ownerId }) => {
    const [current] = input.id
      ? await db
          .select()
          .from(financeAccounts)
          .where(
            and(
              eq(financeAccounts.id, input.id),
              eq(financeAccounts.userId, ownerId),
            ),
          )
      : [];
    if (input.id && !current) throw new ToolError("No account has that id.");
    const money = (given: number | null | undefined, minor: number | null) => {
      const value = pick(given, minor == null ? null : minor / 100);
      return value == null ? null : field(value);
    };
    const number = (given: number | null | undefined, now: number | null) => {
      const value = pick(given, now);
      return value == null ? null : String(value);
    };
    return result(
      saveAccount(
        form({
          id: input.id,
          type: pick(input.type, current?.type),
          name: pick(input.name, current?.name),
          institutionId: pick(input.institutionId, current?.institutionId),
          last4: pick(input.last4, current?.last4 ?? null),
          balance: money(input.balance, current?.balance ?? 0),
          creditLimit: money(input.creditLimit, current?.creditLimit ?? null),
          limitGroupId: pick(input.limitGroupId, current?.limitGroupId ?? null),
          statementDay: number(
            input.statementDay,
            current?.statementDay ?? null,
          ),
          dueDay: number(input.dueDay, current?.dueDay ?? null),
          startDate: pick(input.startDate, current?.startDate ?? null),
          maturityDate: pick(input.maturityDate, current?.maturityDate ?? null),
          interestRate:
            input.interestRatePercent !== undefined
              ? input.interestRatePercent == null
                ? null
                : String(input.interestRatePercent)
              : rateInputValue(current?.interestRate) || null,
          installment: money(input.installment, current?.installment ?? null),
          loanAmount: money(input.loanAmount, current?.loanAmount ?? null),
          recordBalanceChange: input.recordBalanceChange ? "1" : null,
        }),
      ),
      input.id ? "Account updated." : "Account added.",
    );
  },
});

const deleteAccountTool = tool({
  name: "delete_account",
  title: "Delete account",
  description:
    "Delete an account with its payment methods and every transaction on it.",
  input: z.object({ id }),
  write: true,
  destructive: true,
  run: (input) => result(deleteAccount(input.id), "Account deleted."),
});

const checkBalanceTool = tool({
  name: "check_balance",
  title: "Check balance",
  description:
    "Tell a bank, cash or deposit account what its real balance is. The gap is recorded as a transaction: money missing under 'Unaccounted spending', money found as money in. Not for cards or loans.",
  input: z.object({ id, actualBalance: rupees }),
  write: true,
  run: (input) =>
    result(
      reconcileAccount(
        form({ id: input.id, actual: field(input.actualBalance) }),
      ),
      "Balance checked and the difference recorded.",
    ),
});

const setCardBillPaidTool = tool({
  name: "set_card_bill_paid",
  title: "Mark card bill paid",
  description:
    "Mark a credit card's current bill paid without recording a payment (paid: true), or take that mark back (paid: false). Nothing posts and no balance changes; the mark covers only the latest statement. Use it only when the owner says the bill was settled outside what is tracked. When a real payment was made, record it with save_transaction as a bill_settlement instead. Get the card's accountId from list_card_bills.",
  input: z.object({ accountId: id, paid: z.boolean() }),
  write: true,
  run: (input) =>
    result(
      setCardBillPaid(input.accountId, input.paid),
      input.paid
        ? "Bill marked paid."
        : "Mark removed; the bill is owed again.",
    ),
});

const saveInstrumentTool = tool({
  name: "save_payment_method",
  title: "Save payment method",
  description:
    "Add a debit card or UPI ID linked to the account it spends from, or edit one when id is given. A debit card links to a savings or current account; UPI to a bank account or credit card.",
  input: z.object({
    id: id.optional(),
    type: z.enum(["debit_card", "upi"]).optional(),
    label: z.string().min(1).max(80).optional(),
    identifier: z
      .string()
      .max(80)
      .nullable()
      .optional()
      .describe("Last four digits, or the UPI ID (name@bank)."),
    accountId: id.optional(),
  }),
  write: true,
  run: async (input, { ownerId }) => {
    const data = input.id ? await loadFinance(ownerId) : null;
    const current = data?.instruments.find((i) => i.id === input.id);
    if (input.id && !current) {
      throw new ToolError("No payment method has that id.");
    }
    return result(
      saveInstrument(
        form({
          id: input.id,
          type: pick(input.type, current?.type),
          label: pick(input.label, current?.label),
          identifier: pick(input.identifier, current?.identifier ?? null),
          accountId: pick(input.accountId, current?.accountId),
        }),
      ),
      input.id ? "Payment method updated." : "Payment method added.",
    );
  },
});

const deleteInstrumentTool = tool({
  name: "delete_payment_method",
  title: "Delete payment method",
  description: "Delete a debit card or UPI ID. Its transactions stay.",
  input: z.object({ id }),
  write: true,
  destructive: true,
  run: (input) => result(deleteInstrument(input.id), "Payment method deleted."),
});

const saveLimitGroupTool = tool({
  name: "save_shared_limit",
  title: "Save shared limit",
  description:
    "Add a credit limit shared by several cards from one bank, or edit its name and limit when id is given. Cards join it through save_account's limitGroupId.",
  input: z.object({
    id: id.optional(),
    name: z.string().min(1).max(80),
    creditLimit: rupees,
    institutionId: id.optional().describe("Required for a new one."),
  }),
  write: true,
  run: (input) =>
    result(
      saveLimitGroup(
        form({
          id: input.id,
          name: input.name,
          creditLimit: field(input.creditLimit),
          institutionId: input.institutionId,
        }),
      ),
      input.id ? "Shared limit updated." : "Shared limit added.",
    ),
});

const deleteLimitGroupTool = tool({
  name: "delete_shared_limit",
  title: "Delete shared limit",
  description:
    "Delete a shared credit limit. Refused while a card on it has no limit of its own.",
  input: z.object({ id }),
  write: true,
  destructive: true,
  run: (input) => result(deleteLimitGroup(input.id), "Shared limit deleted."),
});

const saveCategoryTool = tool({
  name: "save_category",
  title: "Save category",
  description:
    "Add a category, or rename or move one when id is given. A subcategory takes its parent's kind; parentId null moves it to the top level.",
  input: z.object({
    id: id.optional(),
    name: z.string().min(1).max(80).optional(),
    kind: z
      .enum(["expense", "income"])
      .optional()
      .describe("Top-level categories only."),
    parentId: id.nullable().optional(),
  }),
  write: true,
  run: async (input, { ownerId }) => {
    const categories = input.id ? await loadCategories(ownerId) : [];
    const current = categories.find((c) => c.id === input.id);
    if (input.id && !current) throw new ToolError("No category has that id.");
    return result(
      saveCategory(
        form({
          id: input.id,
          name: pick(input.name, current?.name),
          kind: pick(input.kind, current?.kind) ?? "expense",
          parentId: pick(input.parentId, current?.parentId ?? null),
        }),
      ),
      input.id ? "Category updated." : "Category added.",
    );
  },
});

const deleteCategoryTool = tool({
  name: "delete_category",
  title: "Delete category",
  description:
    "Delete a category. Its subcategories always move up a level. Without reassignToCategoryId, its transactions, recurring bills and settlement lines become uncategorised and its merchant rules are deleted. With it, those transactions, rules, bills and lines move to that category instead (it must be another category of the same kind, not this one or one below it). Check list_categories for the counts first.",
  input: z.object({
    id,
    reassignToCategoryId: id
      .optional()
      .describe(
        "Move the category's transactions and merchant rules here before deleting. Same kind, outside the deleted subtree.",
      ),
  }),
  write: true,
  destructive: true,
  run: (input) =>
    result(
      deleteCategory(input.id, input.reassignToCategoryId),
      "Category deleted.",
    ),
});

const moveCategoriesTool = tool({
  name: "move_categories",
  title: "Move categories",
  description:
    "Move up to 50 categories under one parent, or to the top level, in a single all-or-nothing step. The parent can't be one of the moved categories or below one. A category listed together with one of its own ancestors is left out: the ancestor moves and carries it along. Moving into a parent takes the parent's kind; with parentId null set kind (expense or income) for the new top level. Moved categories bring their subcategories and change kind with them. Fails if a name would clash with a sibling. Call list_categories first for ids.",
  input: z.object({
    ids,
    parentId: id
      .nullable()
      .describe("New parent category id, or null for the top level."),
    kind: z
      .enum(["expense", "income"])
      .optional()
      .describe("Needed when parentId is null; default expense."),
  }),
  write: true,
  run: (input) =>
    result(
      moveCategories(input.ids, input.parentId, input.kind ?? "expense"),
      "Categories moved.",
    ),
});

const setCategoriesNeedWantTool = tool({
  name: "set_categories_need_want",
  title: "Mark categories need or want",
  description:
    "Mark up to 50 expense categories as a need, a want, or auto (follow the parent category's setting), all at once. This feeds the needs/wants split of budgets and insights. Refuses the whole batch if any id is an income category. Call list_categories first for ids and current needWant.",
  input: z.object({
    ids,
    value: z.enum(["need", "want", "auto"]),
  }),
  write: true,
  run: (input) =>
    result(
      setCategoriesEssential(
        input.ids,
        input.value === "auto" ? null : input.value === "need",
      ),
      "Categories updated.",
    ),
});

const deleteCategoriesTool = tool({
  name: "delete_categories",
  title: "Delete categories",
  description:
    "Delete up to 50 categories at once, all or nothing. Subcategories that are not themselves deleted move up to the nearest category that stays. Without reassignToCategoryId, their transactions, recurring bills and settlement lines become uncategorised and merchant rules are deleted. With it, those move to that category instead; it must be outside the list and not below any of it, and every deleted category must be the same kind as it. Check list_categories for the counts first.",
  input: z.object({
    ids,
    reassignToCategoryId: id
      .optional()
      .describe(
        "Move the deleted categories' transactions, rules, bills and lines here. Same kind as all of them, outside the deleted set.",
      ),
  }),
  write: true,
  destructive: true,
  run: (input) =>
    result(
      deleteCategories(input.ids, input.reassignToCategoryId),
      "Categories deleted.",
    ),
});

const seedCategoriesTool = tool({
  name: "add_suggested_categories",
  title: "Add suggested categories",
  description:
    "Add the suggested set of categories the owner doesn't have yet.",
  input: z.object({}),
  write: true,
  run: () => result(seedCategories(), "Suggested categories added."),
});

const transactionInput = z.object({
  id: id.optional().describe("Set to edit; unset records a new one."),
  type: z
    .enum(["transaction", "bill_settlement", "transfer"])
    .optional()
    .describe(
      "transaction = spending or income; bill_settlement = paying a credit card; transfer = between own accounts. Default transaction.",
    ),
  direction: z
    .enum(["debit", "credit"])
    .optional()
    .describe(
      "debit = money out, credit = money in. Ignored for two-account types.",
    ),
  amount: rupees.optional().describe("In rupees, more than zero."),
  occurredAt: wallClock.optional().describe("Default now."),
  description: z.string().max(80).optional(),
  payee: z.string().max(80).nullable().optional(),
  accountId: id.optional().describe("Where the money moved, or moved from."),
  paymentMethodId: id.nullable().optional(),
  categoryId: id.nullable().optional(),
  toAccountId: id
    .optional()
    .describe("The card paid, or the account a transfer went to."),
  reference: z.string().max(80).nullable().optional(),
  notes: z.string().max(500).nullable().optional(),
  balanceAfter: rupees.nullable().optional(),
  scope: scopeInput.optional(),
});

const saveTransactionTool = tool({
  name: "save_transaction",
  title: "Save transaction",
  description:
    "Record a transaction, card bill payment or transfer, or edit one when id is given (only the fields passed change). Saving always marks it confirmed and moves the account balances. scope sets who sees it (personal or family) without moving any balance. Left uncategorised, it is filed the way the same payee was before. A row still in a foreign currency must be converted first.",
  input: transactionInput,
  write: true,
  run: async (input, { ownerId }) => {
    const [current] = input.id
      ? await db
          .select()
          .from(financeTransactions)
          .where(
            and(
              eq(financeTransactions.id, input.id),
              eq(financeTransactions.userId, ownerId),
            ),
          )
      : [];
    if (input.id && !current) {
      throw new ToolError("No transaction has that id.");
    }
    // Saving drops any bill not listed, so an edit lists the ones it has.
    const bills = input.id
      ? await db
          .select({ id: financeAttachments.id })
          .from(financeAttachments)
          .where(
            and(
              eq(financeAttachments.transactionId, input.id),
              eq(financeAttachments.userId, ownerId),
            ),
          )
      : [];
    const amount = pick(
      input.amount,
      current ? current.amount / 100 : undefined,
    );
    const balanceAfter = pick(
      input.balanceAfter,
      current?.balanceAfter == null ? null : current.balanceAfter / 100,
    );
    const data = form({
      id: input.id,
      type: pick(input.type, current?.type) ?? "transaction",
      direction: pick(input.direction, current?.direction) ?? "debit",
      amount: amount == null ? null : field(amount),
      occurredAt:
        input.occurredAt ??
        (current ? toWallClock(current.occurredAt) : toWallClock(new Date())),
      description: pick(input.description, current?.description),
      counterparty: pick(input.payee, current?.counterparty ?? null),
      accountId: pick(input.accountId, current?.accountId ?? undefined),
      instrumentId: pick(input.paymentMethodId, current?.instrumentId ?? null),
      categoryId: pick(input.categoryId, current?.categoryId ?? null),
      settledAccountId: pick(
        input.toAccountId,
        current?.settledAccountId ?? undefined,
      ),
      reference: pick(input.reference, current?.reference ?? null),
      notes: pick(input.notes, current?.notes ?? null),
      balanceAfter: balanceAfter == null ? null : field(balanceAfter),
      scope: input.scope,
    });
    for (const bill of bills) data.append("attachmentIds", bill.id);
    return result(
      saveTransaction(data),
      input.id ? "Transaction updated and confirmed." : "Transaction recorded.",
    );
  },
});

const setStatusTool = tool({
  name: "set_transaction_status",
  title: "Change status",
  description:
    "Confirm, ignore or reopen (needs_review) transactions without editing them. Ignored rows leave balances and totals. Rows without an account or still in a foreign currency can't be confirmed and are skipped. Confirming money-out transactions also decides who sees them: each account's default and then the owner's familyDefault decide, and scope answers only the rows those leave to ask about (it never overrides an account default). If any row is left to ask and no scope is given, nothing is confirmed: ask the owner personal or family, then call again with scope. Reopening or ignoring a row makes it personal again.",
  input: z.object({
    ids,
    status: z.enum(["confirmed", "needs_review", "ignored"]),
    scope: scopeInput.optional(),
  }),
  write: true,
  run: (input) =>
    result(
      setTransactionsStatus(input.ids, input.status, input.scope),
      "Status changed.",
    ),
});

const setScopeTool = tool({
  name: "set_transaction_scope",
  title: "Share with family",
  description:
    "Mark confirmed money-out transactions family (shared with the owner's family) or personal (private), without changing any balance. Two steps: call with confirm false or left out to get a preview (how many rows would change, how many are skipped because they are not spending, not confirmed or already that scope, and the family that would see them), tell the owner the audience, then call again with confirm true to apply. Marking family binds the rows to the family the owner is in now. The preview returns preview.familyId: pass it back as familyId with confirm true when marking family, so the change applies only to the family that was shown (if the owner's family changed, preview again). Up to 50 ids.",
  input: z.object({
    ids,
    scope: scopeInput,
    confirm: z
      .boolean()
      .optional()
      .describe("False or omitted previews; true applies."),
    familyId: id
      .nullable()
      .optional()
      .describe(
        "preview.familyId from the preview; required with confirm true when scope is family.",
      ),
  }),
  write: true,
  run: async (input) => {
    if (input.confirm) {
      return result(
        applyTransactionScope(input.ids, input.scope, input.familyId ?? null),
        "Scope changed.",
      );
    }
    const answer = await previewTransactionScope(input.ids, input.scope);
    if (!answer.ok) throw new ToolError(answer.error);
    return {
      ok: true,
      applied: false,
      message: "Nothing changed yet. Call again with confirm true to apply.",
      preview: answer.data,
    };
  },
});

const setAccountSharingTool = tool({
  name: "set_account_sharing",
  title: "Share account",
  description:
    "Set what one member of the owner's family can do with one of the owner's accounts (ids from list_accounts, which lists the family members): hidden removes their access, view lets them see the account and its shared spending, use also lets them record spending on it for approval. showBalance separately lets them see the account's actual balance, only with view or use; it stays as it is when left out and is off for a new grant. Warn the owner before turning it on: balance changes can reveal private spending. Removing access is not destructive; it can be granted again.",
  input: z.object({
    accountId: id,
    memberId: id.describe("The family member's id from list_accounts."),
    level: z.enum(["hidden", "view", "use"]),
    showBalance: z.boolean().optional(),
  }),
  write: true,
  run: (input) =>
    result(
      setAccountShare(input.accountId, input.memberId, {
        level: input.level,
        showBalance: input.showBalance,
      }),
      "Sharing updated.",
    ),
});

const setAccountDefaultScopeTool = tool({
  name: "set_account_default_scope",
  title: "Account sharing default",
  description:
    "Set whether new spending on an account is family or personal by default, or null to follow the owner's familyDefault. A default only preselects the choice; an explicit scope on a transaction still wins. It does not change existing transactions (use set_transaction_scope).",
  input: z.object({ accountId: id, scope: scopeInput.nullable() }),
  write: true,
  run: (input) =>
    result(
      setAccountDefaultScope(input.accountId, input.scope),
      "Account default saved.",
    ),
});

const setFamilyDefaultTool = tool({
  name: "set_family_default",
  title: "Family default",
  description:
    "Set what new money-out transactions do when their account has no default: family, personal, or ask (the owner is asked each time, and imported mail that would auto-confirm waits for review instead). Applies to future confirmations only.",
  input: z.object({ preference: z.enum(["family", "personal", "ask"]) }),
  write: true,
  run: (input) =>
    result(setFamilyDefault(input.preference), "Family default saved."),
});

/**
 * Files transactions under a category without touching their status, which
 * `saveTransaction` would confirm. The category moves no balance, so only
 * the column changes, and the owner's choice is learned for the payee.
 */
async function fileTransactions(
  transactionIds: string[],
  categoryId: string | null,
): Promise<ActionResult<{ filed: number }>> {
  const ctx = await authorize("finance.transaction.categorize");
  if (!ctx) return { ok: false, error: ACCESS_DENIED_ERROR };
  if (categoryId) {
    const [category] = await db
      .select({ id: financeCategories.id })
      .from(financeCategories)
      .where(
        and(
          eq(financeCategories.id, categoryId),
          eq(financeCategories.userId, ctx.ownerId),
        ),
      );
    if (!category) return { ok: false, error: "No category has that id." };
  }
  const t = financeTransactions;
  // A card bill is neither spending nor income, so it never has a category.
  const filed = await db
    .update(t)
    .set({ categoryId, updatedAt: new Date() })
    .where(
      and(
        inArray(t.id, transactionIds),
        eq(t.userId, ctx.ownerId),
        ne(t.type, "bill_settlement"),
      ),
    )
    .returning({
      id: t.id,
      type: t.type,
      counterparty: t.counterparty,
      description: t.description,
    });
  if (categoryId) {
    await learnRules(
      ctx.ownerId,
      filed
        .filter((row) => row.type === "transaction")
        .map((row) => ({
          counterparty: row.counterparty,
          description: row.description,
          categoryId,
        })),
    );
  }
  for (const row of filed) {
    await audit(
      ctx.user.id,
      ctx.ownerId,
      "finance.transaction.categorized",
      "finance_transaction",
      row.id,
    );
  }
  done();
  return { ok: true, data: { filed: filed.length } };
}

const fileTransactionsTool = tool({
  name: "set_transaction_category",
  title: "File under category",
  description:
    "File transactions under a category (or null to clear it) without changing their status or balances. Card bill payments are skipped.",
  input: z.object({ ids, categoryId: id.nullable() }),
  write: true,
  run: (input) =>
    result(fileTransactions(input.ids, input.categoryId), "Filed."),
});

const deleteTransactionsTool = tool({
  name: "delete_transactions",
  title: "Delete transactions",
  description:
    "Delete transactions with their bills. Balances are moved back as if they never happened.",
  input: z.object({ ids }),
  write: true,
  destructive: true,
  run: async (input) => {
    const failed: string[] = [];
    for (const target of input.ids) {
      const answer = await deleteTransaction(target);
      if (!answer.ok) failed.push(`${target}: ${answer.error}`);
    }
    if (failed.length === input.ids.length) throw new ToolError(failed[0]);
    return {
      ok: true,
      deleted: input.ids.length - failed.length,
      ...(failed.length ? { failed } : {}),
    };
  },
});

const convertTool = tool({
  name: "convert_to_inr",
  title: "Convert to INR",
  description:
    "Convert transactions still in another currency to rupees at each one's day's rate, keeping the original beside it. Needed before they can be confirmed.",
  input: z.object({ ids }),
  write: true,
  run: (input) => result(convertTransactions(input.ids), "Converted."),
});

const autoCategorizeTool = tool({
  name: "auto_categorize",
  title: "Auto-categorise",
  description:
    "File every uncategorised transaction from the owner's rules, past choices and similar transactions, and optionally ask the AI model for what is left. Status and balances don't change.",
  input: z.object({ useAi: z.boolean().optional() }),
  write: true,
  run: (input) =>
    result(autoCategorize(input.useAi ?? false), "Auto-categorise finished."),
});

const dismissUncategorisedTool = tool({
  name: "dismiss_uncategorised_nudge",
  title: "Ignore uncategorised",
  description:
    "Set aside the 'transactions have no category' nudge: transactions uncategorised now stop counting towards it, and only ones added later raise it again. Nothing is filed or changed on the transactions. Pass restore: true to count every uncategorised transaction again.",
  input: z.object({ restore: z.boolean().optional() }),
  write: true,
  run: (input) =>
    result(
      dismissUncategorised(input.restore ?? false),
      input.restore ? "Nudge restored." : "Nudge dismissed.",
    ),
});

const planFields = {
  name: z.string().min(1).max(80),
  type: z
    .enum(["transaction", "bill_settlement", "transfer"])
    .describe(
      "transaction = a payment, i.e. spending, filed under categoryId; bill_settlement = paying a credit card's bill, with toAccountId the card (never a transaction, which would book it as spending); transfer = between own accounts.",
    ),
  accountId: id.describe("The account it is paid from."),
  toAccountId: id
    .optional()
    .describe("The card paid or account sent to, for the two-account types."),
  categoryId: id
    .optional()
    .describe("Required for a payment (type transaction) on bills."),
  amount: rupees.optional().describe("Blank when not known yet."),
};

const startSettlementTool = tool({
  name: "start_settlement",
  title: "Start month",
  description:
    "Start a month's settlement: a pay cycle from periodStart (usually when the salary landed), filled with the recurring bills, the bills and transfers of the last cycle marked repeats that no recurring bill covers (rent, an EMI; card bills start at what the card owes; one-offs with repeats false stay behind), what each card owes and the last cycle's budget. With templateId (from list_settlement_templates) it is filled from that template instead.",
  input: z.object({
    month,
    periodStart: wallClock,
    periodEnd: wallClock.optional(),
    templateId: id.optional(),
  }),
  write: true,
  run: (input) => result(startSettlement(input), "Month started."),
});

const saveSettlementTemplateTool = tool({
  name: "save_settlement_template",
  title: "Save settlement template",
  description:
    "Save a started cycle's bills, transfers and budget as a named template, or overwrite and rename the template id names. The cycle doesn't change. Card bills and bills that vary are saved blank. Get settlementId from get_settlement.",
  input: z.object({
    id: id.optional(),
    settlementId: id,
    name: z.string().min(1).max(80),
  }),
  write: true,
  // With an id, the template's old lines are gone for good.
  destructive: true,
  run: (input) =>
    result(
      saveSettlementTemplate(input),
      input.id ? "Template replaced." : "Template saved.",
    ),
});

const applySettlementTemplateTool = tool({
  name: "apply_settlement_template",
  title: "Use settlement template",
  description:
    "Fill a started cycle from a template, reporting how many lines were added and removed. By default adds only what the cycle doesn't have. replace: true first removes every line not yet paid, bills and budget alike, losing any amounts planned on them. Paid lines always stay. Get settlementId from get_settlement and templateId from list_settlement_templates.",
  input: z.object({
    settlementId: id,
    templateId: id,
    replace: z.boolean().optional(),
  }),
  write: true,
  destructive: true,
  run: (input) => result(applySettlementTemplate(input), "Template applied."),
});

const renameSettlementTemplateTool = tool({
  name: "rename_settlement_template",
  title: "Rename settlement template",
  description: "Rename a template; its lines don't change.",
  input: z.object({ id, name: z.string().min(1).max(80) }),
  write: true,
  run: (input) =>
    result(renameSettlementTemplate(input.id, input.name), "Template renamed."),
});

const deleteSettlementTemplateTool = tool({
  name: "delete_settlement_template",
  title: "Delete settlement template",
  description: "Delete a template. Cycles started from it keep their lines.",
  input: z.object({ id }),
  write: true,
  destructive: true,
  run: (input) =>
    result(deleteSettlementTemplate(input.id), "Template deleted."),
});

const addSettlementItemTool = tool({
  name: "add_settlement_item",
  title: "Add to settlement",
  description:
    "Add a bill, transfer or budget line to a month's settlement (get its id from get_settlement). A budget line needs an expense categoryId and plans spending; repeat also saves a bill as a recurring bill. repeats (default true) says whether the line starts the next cycle too: set it false for a one-off. Budget lines always carry over.",
  input: z.object({
    settlementId: id,
    section: z.enum(["bills", "budget"]),
    ...planFields,
    type: planFields.type
      .optional()
      .describe("Bills only. Default transaction."),
    accountId: id.optional().describe("Required for bills."),
    notes: z.string().max(500).optional(),
    repeat: z.boolean().optional(),
    repeats: z
      .boolean()
      .optional()
      .describe("Bills only. Default true; false for a one-off payment."),
    sendLater: z
      .boolean()
      .optional()
      .describe(
        "Family money set aside now and sent later: a transfer (type transfer) from accountId to toAccountId, the account it waits in.",
      ),
  }),
  write: true,
  run: (input) =>
    result(
      saveSettlementItem(
        form({
          settlementId: input.settlementId,
          section: input.section,
          name: input.name,
          type: input.type ?? "transaction",
          accountId: input.accountId,
          targetAccountId: input.toAccountId,
          categoryId: input.categoryId,
          amount: input.amount == null ? null : field(input.amount),
          notes: input.notes,
          repeat: input.repeat ? "on" : null,
          repeats: input.repeats === false ? "off" : "on",
          sendLater: input.sendLater ? "on" : null,
        }),
      ),
      "Added to the settlement.",
    ),
});

const editSettlementItemTool = tool({
  name: "edit_settlement_item",
  title: "Edit settlement line",
  description:
    "Edit a bill, transfer or budget line of a month's settlement (get its id from get_settlement); only the fields passed change. To fix a card bill entered as a payment, set type bill_settlement with toAccountId the card. A paid line and its transaction are one record: editing it rewrites the transaction and moves the balances to match, and paidAt re-dates it. A line ticked done or paid can't change section or whether it records a transaction; undo it first.",
  input: z.object({
    id,
    name: planFields.name.optional(),
    type: planFields.type.optional(),
    accountId: id
      .nullable()
      .optional()
      .describe("The account it is paid from."),
    toAccountId: planFields.toAccountId.nullable(),
    categoryId: id
      .nullable()
      .optional()
      .describe("Required for a payment (type transaction) on bills."),
    amount: rupees
      .nullable()
      .optional()
      .describe("In the line's currency; null clears it on an unpaid line."),
    notes: z.string().max(500).nullable().optional(),
    repeats: z
      .boolean()
      .optional()
      .describe("Bills only: whether the next cycle starts with this line."),
    sendLater: z
      .boolean()
      .optional()
      .describe("Whether the line is family money to send later (a transfer)."),
    paidAt: wallClock
      .optional()
      .describe(
        "When it was or will be paid; dates a paid line's transaction.",
      ),
  }),
  write: true,
  run: async (input, { ownerId }) => {
    const [current] = await db
      .select()
      .from(financeSettlementItems)
      .where(
        and(
          eq(financeSettlementItems.id, input.id),
          eq(financeSettlementItems.userId, ownerId),
        ),
      );
    if (!current) throw new ToolError("No settlement line has that id.");
    const typed = current.originalAmount ?? current.amount;
    const amount = pick(input.amount, typed == null ? null : typed / 100);
    // An unpaid line keeps the date it waits for unless one is given; a paid
    // or ticked line keeps its date when none is sent.
    const ticked = Boolean(current.transactionId || current.doneAt);
    const paidAt =
      input.paidAt ??
      (!ticked && current.payAt ? toWallClock(current.payAt) : null);
    return result(
      saveSettlementItem(
        form({
          id: current.id,
          section: current.section,
          name: pick(input.name, current.name),
          type: pick(input.type, current.type),
          accountId: pick(input.accountId, current.accountId),
          targetAccountId: pick(input.toAccountId, current.targetAccountId),
          categoryId: pick(input.categoryId, current.categoryId),
          amount: amount == null ? null : field(amount),
          currency: current.originalCurrency ?? BASE_CURRENCY,
          notes: pick(input.notes, current.notes),
          recordTransaction: current.recordTransaction ? "on" : "off",
          countInTotal: current.countInTotal ? "on" : "off",
          repeats: (input.repeats ?? current.repeats) ? "on" : "off",
          sendLater: (input.sendLater ?? current.sendLater) ? "on" : "off",
          paidAt,
        }),
      ),
      "Settlement line updated.",
    );
  },
});

const paySettlementItemTool = tool({
  name: "pay_settlement_item",
  title: "Mark paid",
  description:
    "Mark a settlement line paid. There is one transaction per real payment: if the bank's alert for it is already imported (same account, money out, within 3 days of the pay date, and the amount exactly the same, to the paisa) that transaction is linked to the line and turned into the line's plan (a card bill becomes a bill_settlement to the card, the card's own 'payment received' credit is paired so the card is paid down once); otherwise a confirmed transaction is recorded and the alert merges into it when it is imported. The answer says outcome: matched (existing transaction linked), recorded (a new one) or done. A payment that differs in amount at all (up to ₹500 or 2%, whichever is smaller) is only a suggestion (see get_settlement suggestion): it is linked only when you pass its transactionId. For a card bill the target may be any card on the statement, and a payment already imported to any of them matches. A send-later line is paid as its set-aside transfer only; it is never marked sent here (use mark_settlement_item_sent). When several imported payments fit it does not guess: needsChoice is true and candidates lists them with ids; call again with transactionId set to the right one, or recordNew true to record a new payment instead. amount sets what was paid when it differs from the line. Read the line's link and transactionId from get_settlement.",
  input: z.object({
    id,
    amount: rupees.optional(),
    transactionId: id
      .optional()
      .describe(
        "Link this existing imported transaction (from candidates) instead of recording a new one.",
      ),
    recordNew: z
      .boolean()
      .optional()
      .describe(
        "Record a new payment even though imported ones match, when the owner says they are different payments.",
      ),
  }),
  write: true,
  run: async (input) => {
    const answer = await paySettlementItem(
      input.id,
      input.amount == null ? undefined : field(input.amount),
      undefined,
      { transactionId: input.transactionId, recordNew: input.recordNew },
    );
    if (!answer.ok && "candidates" in answer) {
      return {
        ok: false,
        needsChoice: true,
        message: answer.error,
        candidates: answer.candidates,
      };
    }
    if (!answer.ok) throw new ToolError(answer.error);
    return {
      ok: true,
      message:
        answer.data.outcome === "matched"
          ? "Marked paid, linked to the payment already imported."
          : answer.data.outcome === "recorded"
            ? "Marked paid and recorded."
            : "Marked done.",
      data: answer.data,
    };
  },
});

const findBankAlertsTool = tool({
  name: "find_bank_alerts",
  title: "Find bank alert",
  description:
    "For a ticked settlement line still waiting_for_alert (or noBankAlert true), list the imported bank payments it could be: money out of the same account within 7 days of the tick, ignored imports included, not linked to another line, nearest amount first. Each has id, amount, differenceRupees (alert less line), at, reference and ignored. Use it when get_settlement shows a line that never matched; then call link_bank_alert with the right id. Read-only.",
  input: z.object({ id }),
  write: false,
  run: async (input) => {
    const answer = await findBankAlerts(input.id);
    if (!answer.ok) throw new ToolError(answer.error);
    return {
      candidates: answer.data.candidates.map((c) => ({
        transactionId: c.id,
        description: c.description,
        payee: c.counterparty,
        reference: c.reference,
        at: c.occurredAt.replace("T", " "),
        amount: toRupees(c.amount),
        differenceRupees: toRupees(c.difference),
        ignored: c.ignored,
      })),
    };
  },
});

const browseSettlementTool = tool({
  name: "browse_settlement_transactions",
  title: "Browse settlement transactions",
  write: false,
  description:
    "For a waiting_for_alert line id from get_settlement, browse transactions including ignored, any date. Defaults to the bill’s exact posted amount and paying account. Pass an empty string for amount or account to clear that filter, or both for all transactions. Use account, to (destination) and category ids from list_accounts and list_categories. Month and cycle use YYYY-MM, from and until are inclusive days. Only rows with null reason can be linked. Use payment.id as paymentId to link or create.",
  input: browseFilters.extend({
    id,
    offset: z.number().int().nonnegative().optional(),
  }),
  run: async ({ id, offset, ...filters }) => {
    const answer = await browseSettlementTransactions(id, filters, offset, 10);
    if (!answer.ok) throw new ToolError(answer.error);
    const { payment, rows, more } = answer.data;
    return {
      payment: { ...payment, amount: toRupees(payment.amount) },
      transactions: rows.map((r) => ({ ...r, amount: toRupees(r.amount) })),
      nextOffset: more ? (offset ?? 0) + rows.length : null,
    };
  },
});
const linkSettlementTool = tool({
  name: "link_settlement_transaction",
  title: "Link settlement transaction",
  write: true,
  destructive: true,
  description:
    "Use a waiting line id, paymentId and eligible transactionId from browse_settlement_transactions. With the owner's confirmation, replace the recorded payment with this debit, confirm it and apply the line's category or destination. The selected amount and date win.",
  input: z.object({ id, paymentId: id, transactionId: id }),
  run: (input) =>
    result(mapSettlementTransaction(form(input)), "Linked transaction."),
});
const createSettlementTool = tool({
  name: "create_settlement_transaction",
  title: "Create and link settlement transaction",
  write: true,
  destructive: true,
  description:
    "When no eligible debit exists, use the line id and paymentId from browse_settlement_transactions. Complete the recorded payment as a matched manual debit, preserving its account, category or destination and avoiding a double charge. The selected bill supplies the amount, payment time, description, payee, notes and any existing reference. Pass only overrides in rupees and local time.",
  input: z.object({
    id,
    paymentId: id,
    amount: rupees.positive().optional(),
    at: wallClock.optional(),
    description: z.string().min(1).max(80).optional(),
    payee: z.string().max(80).optional(),
    reference: z.string().max(80).optional(),
    notes: z.string().max(500).optional(),
  }),
  run: (input) =>
    result(
      mapSettlementTransaction(
        form({ ...input, amount: input.amount?.toString() }),
      ),
      "Created and linked transaction.",
    ),
});

const linkBankAlertTool = tool({
  name: "link_bank_alert",
  title: "Link bank alert",
  description:
    "Link a ticked settlement line that is waiting_for_alert to the bank alert the owner says is its payment (a transactionId from find_bank_alerts). The line's payment takes the alert's time, amount, reference and payee, the line becomes matched, and the alert's own row is kept as ignored history so the payment is counted once and balances follow the alert's amount. Only for lines ticked with a recorded payment; it fails if the line is already matched or the alert is linked elsewhere.",
  input: z.object({ id, transactionId: id }),
  write: true,
  run: (input) =>
    result(
      linkBankAlert(input.id, input.transactionId),
      "Linked to the bank alert.",
    ),
});

const undoSettlementItemTool = tool({
  name: "undo_settlement_item",
  title: "Undo paid",
  description:
    "Undo a paid settlement line, which is pending again. A payment the tick recorded (link waiting_for_alert) is deleted and its balances restored. A linked transaction (link matched) is never deleted: it is unlinked and goes back to review as an uncategorised ordinary payment (not counted in balances until confirmed), and a card-side credit that was paired with it is reopened. A line ticked done without a payment just becomes pending.",
  input: z.object({ id }),
  write: true,
  destructive: true,
  run: (input) => result(undoSettlementItem(input.id), "Undone."),
});

const paySettlementItemsTool = tool({
  name: "pay_settlement_items",
  title: "Pay remaining",
  description:
    "The sheet's Pay remaining: pays several settlement lines in turn, each as pay_settlement_item would. With confirmSuggestions (default true) a line that has a single suggested bank alert (get_settlement suggestion, even a near one) links it. Send-later lines are paid as their set-aside transfer only and never marked sent. It stops at the first line it can't pay or whose alert is ambiguous, naming it; what was paid stays paid. The answer counts paid, matched (linked to an existing alert), waiting (recorded, the alert will merge) and done. A card bill with nothing owed (blank or zero amount) is skipped, counted as skipped, and does not stop the rest. Get the ids from get_settlement.",
  input: z.object({
    ids,
    confirmSuggestions: z.boolean().optional(),
  }),
  write: true,
  run: (input) =>
    result(
      paySettlementItems(input.ids, {
        confirmSuggestions: input.confirmSuggestions !== false,
      }),
      "Paid.",
    ),
});

const dismissSettlementMatchTool = tool({
  name: "dismiss_settlement_match",
  title: "Not this alert",
  description:
    "Say an imported bank alert suggested for a settlement line (get_settlement suggestion.transactionId) is not that line's payment. It stops being suggested or auto-linked for that line; nothing else changes.",
  input: z.object({ id, transactionId: id }),
  write: true,
  run: (input) =>
    result(
      dismissSettlementMatch(input.id, input.transactionId),
      "Match dismissed.",
    ),
});

const markSettlementItemSentTool = tool({
  name: "mark_settlement_item_sent",
  title: "Mark sent",
  description:
    "Mark a send-later (family money) line sent, after it was set aside (paid with pay_settlement_item). transactionIds are the later debits from the account the money was set aside in that were the money going out (ATM cash, UPI to family; one or several, from sendCandidates in get_settlement); they keep their own category. Omit them to mark it sent with no payment linked. Nothing is recorded and no balance moves.",
  input: z.object({ id, transactionIds: ids.optional() }),
  write: true,
  run: (input) =>
    result(
      markSettlementItemSent(input.id, input.transactionIds ?? []),
      "Marked sent.",
    ),
});

const unmarkSettlementItemSentTool = tool({
  name: "unmark_settlement_item_sent",
  title: "Mark not sent",
  description:
    "Take back mark_settlement_item_sent: the line is set aside again and the linked debits are released. Needed before undo_settlement_item can undo the set-aside of a sent line.",
  input: z.object({ id }),
  write: true,
  run: (input) =>
    result(unmarkSettlementItemSent(input.id), "Marked not sent."),
});

const deleteSettlementItemTool = tool({
  name: "delete_settlement_item",
  title: "Remove from settlement",
  description: "Remove a line from a month's settlement.",
  input: z.object({ id }),
  write: true,
  destructive: true,
  run: (input) =>
    result(deleteSettlementItem(input.id), "Removed from the settlement."),
});

const saveRecurringBillTool = tool({
  name: "save_recurring_bill",
  title: "Save recurring bill",
  description:
    "Add a bill or transfer that every new month's settlement starts with, or edit one when id is given. Months already started keep their copy.",
  input: z.object({
    id: id.optional(),
    ...planFields,
    sendLater: z
      .boolean()
      .optional()
      .describe(
        "Family money: a transfer that each month's sheet sets aside and the owner later marks sent. Only for type transfer; left out, an edit keeps what it has.",
      ),
  }),
  write: true,
  run: (input) =>
    result(
      saveRecurringBill(
        form({
          id: input.id,
          name: input.name,
          type: input.type,
          accountId: input.accountId,
          targetAccountId: input.toAccountId,
          categoryId: input.categoryId,
          amount: input.amount == null ? null : field(input.amount),
          sendLater:
            input.sendLater == null
              ? undefined
              : input.sendLater
                ? "on"
                : "off",
        }),
      ),
      input.id ? "Recurring bill updated." : "Recurring bill added.",
    ),
});

const deleteRecurringBillTool = tool({
  name: "delete_recurring_bill",
  title: "Delete recurring bill",
  description: "Stop a bill repeating. Months already started keep their copy.",
  input: z.object({ id }),
  write: true,
  destructive: true,
  run: (input) =>
    result(deleteRecurringBill(input.id), "Recurring bill deleted."),
});

const setMailAutomationTool = tool({
  name: "set_mail_automation",
  title: "Automate mail query",
  description:
    "Turn automatic import on or off for a saved mail query, a rule in the app (id from list_mail_queries). With autoImport, matching emails from the last two days in every connected mailbox become needs_review transactions as they arrive. With autoConfirm as well, those are confirmed straight away and move balances, except mail Gmail could not verify as sent by an address or domain in the query's From conditions (at least one is required to turn autoConfirm on), rows in another currency or with the same amount on the same account within a day, or money-out rows whose Personal or Family choice would have to be asked (familyDefault ask), which still wait for review. autoConfirm needs autoImport. WARNING: autoConfirm posts transactions that change account balances immediately, with no human review, for every future matching email. Set autoConfirm true only when the owner explicitly asks for it; otherwise leave it unset or false so imports wait in needs_review. Not destructive (it can be turned off, but transactions already confirmed stay). Only the fields passed change.",
  input: z.object({
    id,
    autoImport: z.boolean().optional(),
    autoConfirm: z.boolean().optional(),
  }),
  write: true,
  run: async (input, { ownerId }) => {
    const current = (await listMailQueries(ownerId)).find(
      (query) => query.id === input.id,
    );
    if (!current) throw new ToolError("No saved mail query has that id.");
    const autoImport = pick(input.autoImport, current.autoImport);
    return result(
      setMailQueryAutomation({
        id: input.id,
        autoImport,
        autoConfirm: pick(input.autoConfirm, current.autoConfirm),
      }),
      autoImport ? "Automation saved." : "Automation turned off.",
    );
  },
});

const retryFailedMailTool = tool({
  name: "retry_failed_mail",
  title: "Retry failed email",
  description:
    "Read one failed email again (id from list_failed_mail) and import it if it now can be. Fix the reason first, for example add the missing account with save_account: retrying with nothing changed usually fails the same way. The answer's status is imported (a transaction was created, normally needs_review), skipped (nothing to import; it stops being listed) or failed, with the reason.",
  input: z.object({ id }),
  write: true,
  run: (input) => result(retryFailedMail(input.id), "Email read again."),
});

const dismissFailedMailTool = tool({
  name: "dismiss_failed_mail",
  title: "Dismiss failed emails",
  description:
    "Set failed emails aside (ids from list_failed_mail) so they stop asking for attention under Automation › Imports › Failed. No transaction is created or changed and nothing changes in Gmail. Pass restore: true with the same ids to bring them back.",
  input: z.object({
    ids: z.array(id).min(1).max(50),
    restore: z.boolean().optional(),
  }),
  write: true,
  run: (input) =>
    result(
      dismissFailedMail(input),
      input.restore ? "Brought back." : "Dismissed.",
    ),
});

export const FINANCE_TOOLS: FinanceTool[] = [
  getAlertSettings,
  saveAlertSettings,
  listAccounts,
  listCardBills,
  listCategories,
  searchTransactions,
  spendingByCategory,
  getSettlement,
  ...INSIGHT_TOOLS,
  ...DASHBOARD_TOOLS,
  listRecurringBills,
  listSettlementTemplates,
  listMailQueriesTool,
  listMailSyncRunsTool,
  listFailedMailTool,
  saveTransactionTool,
  setStatusTool,
  setScopeTool,
  setAccountSharingTool,
  setAccountDefaultScopeTool,
  setFamilyDefaultTool,
  fileTransactionsTool,
  deleteTransactionsTool,
  convertTool,
  autoCategorizeTool,
  dismissUncategorisedTool,
  saveAccountTool,
  checkBalanceTool,
  setCardBillPaidTool,
  deleteAccountTool,
  saveInstitutionTool,
  deleteInstitutionTool,
  saveInstrumentTool,
  deleteInstrumentTool,
  saveLimitGroupTool,
  deleteLimitGroupTool,
  saveCategoryTool,
  deleteCategoryTool,
  moveCategoriesTool,
  setCategoriesNeedWantTool,
  deleteCategoriesTool,
  seedCategoriesTool,
  startSettlementTool,
  addSettlementItemTool,
  editSettlementItemTool,
  paySettlementItemTool,
  findBankAlertsTool,
  browseSettlementTool,
  linkSettlementTool,
  createSettlementTool,
  linkBankAlertTool,
  undoSettlementItemTool,
  paySettlementItemsTool,
  dismissSettlementMatchTool,
  markSettlementItemSentTool,
  unmarkSettlementItemSentTool,
  deleteSettlementItemTool,
  saveRecurringBillTool,
  deleteRecurringBillTool,
  saveSettlementTemplateTool,
  applySettlementTemplateTool,
  renameSettlementTemplateTool,
  deleteSettlementTemplateTool,
  setMailAutomationTool,
  retryFailedMailTool,
  dismissFailedMailTool,
  ...AUTOMATION_TOOLS,
  ...COVERAGE_TOOLS,
  ...DISCOVERY_TOOLS,
  ...STATEMENT_TOOLS,
];

const byName = new Map(FINANCE_TOOLS.map((t) => [t.name, t]));

export function findTool(name: string): FinanceTool | undefined {
  return byName.get(name);
}

/** The tools as the model is told about them. */
export function toolSpecs(): AgentToolSpec[] {
  return FINANCE_TOOLS.map(specOf);
}

/** Runs one call; failures come back as text the model can act on. */
export async function runTool(
  name: string,
  rawInput: Record<string, unknown>,
  ctx: ToolContext,
): Promise<{ content: string; error: boolean }> {
  const found = byName.get(name);
  if (!found)
    return { content: `There is no tool called ${name}.`, error: true };
  return executeTool(found, rawInput, ctx);
}

/** Validates the input and runs one tool of any module, reading its result
 * the way the model does. */
export async function executeTool(
  found: FinanceTool,
  rawInput: Record<string, unknown>,
  ctx: ToolContext,
): Promise<{ content: string; error: boolean }> {
  const parsed = found.input.safeParse(rawInput);
  if (!parsed.success) {
    return {
      content: `Invalid input: ${z.prettifyError(parsed.error)}`,
      error: true,
    };
  }
  try {
    const output = await found.run(parsed.data as never, ctx);
    const text = JSON.stringify(output);
    return {
      content:
        text.length > RESULT_MAX
          ? `${text.slice(0, RESULT_MAX)}… (cut short: narrow the search or page with offset)`
          : text,
      error: false,
    };
  } catch (error) {
    if (error instanceof ToolError)
      return { content: error.message, error: true };
    console.error(`assistant tool ${found.name} failed`, error);
    return { content: "That failed on the server. Try again.", error: true };
  }
}

/** One tool as the model is told about it. */
export function specOf(t: FinanceTool): AgentToolSpec {
  const { $schema: _, ...parameters } = z.toJSONSchema(t.input, {
    io: "input",
  }) as Record<string, unknown>;
  return {
    name: t.name,
    description: t.write
      ? `${t.description} The owner approves this before it runs.`
      : t.description,
    parameters,
  };
}

/**
 * What an approval card shows for one call: its fields in words, ids
 * swapped for the names they point at and amounts in rupees.
 */
export async function describeCall(
  name: string,
  input: Record<string, unknown>,
  ownerId: string,
): Promise<{ title: string; destructive: boolean; details: PendingDetail[] }> {
  const found = byName.get(name);
  const [finance, { path }] = await Promise.all([
    loadFinance(ownerId),
    categoryList(ownerId),
  ]);
  const names = new Map<string, string>([
    ...finance.accounts.map((a) => [a.id, a.name] as const),
    ...finance.institutions.map((i) => [i.id, i.name] as const),
    ...finance.instruments.map((i) => [i.id, i.label] as const),
    ...finance.limitGroups.map((g) => [g.id, g.name] as const),
  ]);
  if (name === "remove_mailbox") {
    for (const box of await mailAutomationStatus(ownerId))
      names.set(box.id, box.email);
  }
  if (
    ["set_mail_automation", "save_mail_query", "delete_mail_query"].includes(
      name,
    )
  ) {
    for (const query of await listMailQueries(ownerId)) {
      names.set(query.id, query.name);
    }
  }
  if (name === "retry_failed_mail" || name === "dismiss_failed_mail") {
    for (const email of await listFailedMail(ownerId)) {
      names.set(email.id, email.subject || "Email with no subject");
    }
  }
  if (name.includes("secret") || name.includes("statement")) {
    // The approval card names passwords, rules, statements and lines.
    for (const [key, value] of await statementCardNames(ownerId, input)) {
      names.set(key, value);
    }
  }
  if (name === "set_account_sharing") {
    for (const m of (await getFamilyFor(ownerId))?.members ?? []) {
      names.set(m.userId, m.name);
    }
  }
  const settlementTransaction =
    name === "link_settlement_transaction" ||
    name === "create_settlement_transaction";
  const settlementIds =
    (name === "pay_settlement_item" || settlementTransaction) &&
    typeof input.id === "string"
      ? [input.id]
      : name === "pay_settlement_items" && Array.isArray(input.ids)
        ? input.ids.filter((v): v is string => typeof v === "string")
        : [];
  if (settlementIds.length) {
    const t = financeSettlementItems;
    const rows = await db
      .select({ id: t.id, name: t.name, amount: t.amount })
      .from(t)
      .where(and(eq(t.userId, ownerId), inArray(t.id, settlementIds)));
    for (const row of rows)
      names.set(
        row.id,
        row.name +
          (row.amount == null ? "" : ` · ₹${amountInputValue(row.amount)}`),
      );
  }
  const transactionIds = [
    ...(name !== "pay_settlement_items" && Array.isArray(input.ids)
      ? input.ids
      : []),
    ...(settlementTransaction ? [input.paymentId, input.transactionId] : []),
    ...(!settlementTransaction &&
    found?.name.includes("transaction") &&
    typeof input.id === "string"
      ? [input.id]
      : []),
    ...(name === "pay_settlement_item" ||
    name === "get_import_email" ||
    name === "resolve_statement_line" ||
    name === "fix_statement_entry"
      ? [input.transactionId]
      : []),
  ].filter((v): v is string => typeof v === "string");
  if (transactionIds.length > 0) {
    const rows = await db
      .select({
        id: financeTransactions.id,
        description: financeTransactions.description,
        amount: financeTransactions.amount,
        at: financeTransactions.occurredAt,
      })
      .from(financeTransactions)
      .where(
        and(
          inArray(financeTransactions.id, transactionIds.slice(0, 50)),
          eq(financeTransactions.userId, ownerId),
        ),
      );
    for (const row of rows) {
      names.set(
        row.id,
        `${row.description} · ₹${amountInputValue(row.amount)} · ${toWallClock(row.at).slice(0, 10)}`,
      );
    }
  }
  const named = (value: string) => names.get(value) ?? (path(value) || value);
  const show = (key: string, value: unknown): string => {
    if (value === null) return "none";
    if (
      key === "conditions" &&
      (name === "save_statement_source" || name === "save_mail_query")
    ) {
      const group = parseMailGroup(value);
      return group ? describeMailGroup(group) : "none that can be used";
    }
    if (Array.isArray(value)) return value.map((v) => show(key, v)).join("\n");
    if (typeof value === "string" && (key === "id" || /Id$|^ids$/.test(key))) {
      // A statement tool's card never shows a bare id.
      return STATEMENT_TOOLS.some((t) => t.name === name)
        ? (names.get(value) ?? "not found")
        : named(value);
    }
    if (
      typeof value === "number" &&
      /amount|balance|limit|installment/i.test(key)
    ) {
      return `₹${value.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
    }
    if (typeof value === "boolean") return value ? "yes" : "no";
    return String(value);
  };
  return {
    title: found?.title ?? name,
    destructive: found?.destructive ?? false,
    details: Object.entries(input)
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => ({
        label: labelFor(key),
        value: show(key, value),
      })),
  };
}

export function labelFor(key: string): string {
  const words = key
    .replace(/Id(s?)$/, "$1")
    .replace(/^ids$/, "items")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export const dashboardReads = {
  listAccounts,
  categoryList,
  searchTransactions,
  getSettlement,
  spendingByCategory,
  listCardBills,
  listMailQueriesTool,
};
