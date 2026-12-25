"use server";

import {
  and,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  max,
  notExists,
  or,
  sql,
} from "drizzle-orm";
import type { ActionResult } from "@/lib/actions";
import { ACCESS_DENIED_ERROR } from "@/lib/app-access";
import { db } from "@/lib/db";
import {
  type FinanceSettlementSection,
  type FinanceTransactionType,
  financeAccounts,
  financeAttachments,
  financeCategories,
  financeRecurringBills,
  financeSettlementItemSends,
  financeSettlementItems,
  financeSettlementSectionEnum,
  financeSettlements,
  financeTransactions,
  financeTransactionTypeEnum,
} from "@/lib/db/schema/finance";
import { audit, authorize, done } from "@/lib/finance/action-context";
import { loadCycles } from "@/lib/finance/analytics";
import { deleteBills } from "@/lib/finance/attachments";
import { settleChecks } from "@/lib/finance/balance-check";
import { billCards, startingBillAmounts } from "@/lib/finance/cards";
import { BASE_CURRENCY, parseCurrency } from "@/lib/finance/currencies";
import {
  type CycleBounds,
  type CycleMove,
  cycleBefore,
  formatMoment,
  fromWallClock,
  monthLabel,
  type PaidLine,
  paidLineCut,
  placeCycle,
} from "@/lib/finance/cycle";
import { type LedgerAmount, ledgerConverter } from "@/lib/finance/fx";
import { postToBalance, recordTransactions } from "@/lib/finance/ledger";
import {
  financeDayKey,
  isLiability,
  NO_CONVERSION,
  parseAmount,
  parseMonth,
  toWallClock,
  validateCounterpart,
  validateTransfer,
} from "@/lib/finance/model";
import { loadTemplate } from "@/lib/finance/queries";
import { PERSONAL } from "@/lib/finance/scope";
import { loadScopeContext, sharingFor } from "@/lib/finance/scope-store";
import { carriedBills } from "@/lib/finance/settlement-carry";
import {
  convertToPlan,
  loadMatchCandidates,
  lockPayments,
  pairCardCredits,
  planTargets,
  reopenPairedCredits,
  suggestFor,
} from "@/lib/finance/settlement-link";
import {
  type AlertCandidate,
  findAlertCandidates,
  foldAlertIntoTick,
} from "@/lib/finance/settlement-rematch";
import { isSettled, nothingDue } from "@/lib/finance/settlement-sheet";
import { linesToAdd } from "@/lib/finance/settlement-templates";
import {
  newFinanceRecurringBillId,
  newFinanceSettlementId,
  newFinanceSettlementItemId,
  newFinanceTransactionId,
} from "@/lib/ids";

const NAME_MAX = 80;
const NOTES_MAX = 500;
/**
 * A payment is spending and is filed under a category. One without is most
 * often a card bill entered as the wrong kind: it would book the payment as
 * spending on the account it came from and never reduce what the card owes.
 */
const PAYMENT_NEEDS_CATEGORY =
  "Choose the category this payment is for. To pay a credit card, make it a Card bill instead.";
const BUDGET_TWICE =
  "That category is already in this month's budget. Change its amount instead.";

/** A line's conversion columns, without its amount. */
type ConversionFields = Omit<LedgerAmount, "amount">;

function conversionOf(ledger: LedgerAmount): ConversionFields {
  const { amount: _, ...fields } = ledger;
  return fields;
}

/** The currency a form names; INR when it names none, null when unreadable. */
function readCurrency(formData: FormData): string | null {
  const raw = text(formData, "currency");
  return raw ? parseCurrency(raw) : BASE_CURRENCY;
}

function text(formData: FormData, key: string): string {
  return String(formData.get(key) ?? "").trim();
}

function optional(formData: FormData, key: string): string | null {
  return text(formData, key) || null;
}

function isUniqueViolation(error: unknown): boolean {
  const cause = (error as { cause?: { code?: string } })?.cause;
  return (
    (error as { code?: string })?.code === "23505" || cause?.code === "23505"
  );
}

/** What a recurring bill and a settlement item both describe. */
type PlanFields = {
  name: string;
  type: FinanceTransactionType;
  accountId: string | null;
  targetAccountId: string | null;
  categoryId: string | null;
  amount: number | null;
};

/**
 * Reads the shared fields off a form. A settlement or transfer has a target
 * and no category; an ordinary payment has a category and no target, so a
 * field left over from switching type in the form is dropped, not stored.
 * A budget line is a forecast: only its account and amount count.
 */
function readPlan(
  formData: FormData,
  section: FinanceSettlementSection = "bills",
): PlanFields | string {
  // A budget line is named after its category unless it says otherwise.
  const name = text(formData, "name") || (section === "budget" ? "Budget" : "");
  if (!name) return "Enter a name.";
  if (name.length > NAME_MAX) {
    return `Keep the name to ${NAME_MAX} characters.`;
  }
  if (section === "budget") {
    const rawAmount = text(formData, "amount");
    const amount = rawAmount ? parseAmount(rawAmount) : null;
    if (rawAmount && (amount == null || amount <= 0)) {
      return "Enter an amount more than zero, or leave it blank.";
    }
    const categoryId = optional(formData, "categoryId");
    if (!categoryId) return "Choose the category this plans.";
    return {
      name,
      type: "transaction",
      // Optional: only the balance forecast uses it.
      accountId: optional(formData, "accountId"),
      targetAccountId: null,
      categoryId,
      amount,
    };
  }
  const type = text(formData, "type") as FinanceTransactionType;
  if (!financeTransactionTypeEnum.enumValues.includes(type)) {
    return "Choose a payment, card bill or transfer.";
  }
  const rawAmount = text(formData, "amount");
  const amount = rawAmount ? parseAmount(rawAmount) : null;
  if (rawAmount && (amount == null || amount <= 0)) {
    return "Enter an amount more than zero, or leave it blank.";
  }
  const twoLeg = type !== "transaction";
  const accountId = optional(formData, "accountId");
  if (!accountId) return "Choose the account it is paid from.";
  // Only a line that records a transaction books spending; one ticked off
  // without (`recordTransaction` "off") needs no category.
  const posts = formData.get("recordTransaction") !== "off";
  if (!twoLeg && posts && !optional(formData, "categoryId")) {
    return PAYMENT_NEEDS_CATEGORY;
  }
  const targetAccountId = twoLeg ? optional(formData, "targetAccountId") : null;
  if (twoLeg && !targetAccountId) {
    return type === "bill_settlement"
      ? "Choose the card being paid."
      : "Choose the account the money goes to.";
  }
  return {
    name,
    type,
    accountId,
    targetAccountId,
    categoryId: twoLeg ? null : optional(formData, "categoryId"),
    amount,
  };
}

/** Checks the accounts and category are the owner's and fit the type. */
async function checkPlan(
  ownerId: string,
  plan: PlanFields,
  section: FinanceSettlementSection = "bills",
): Promise<string | null> {
  const ids = [plan.accountId, plan.targetAccountId].filter(
    (id): id is string => Boolean(id),
  );
  const accounts =
    ids.length > 0
      ? await db
          .select({ id: financeAccounts.id, type: financeAccounts.type })
          .from(financeAccounts)
          .where(
            and(
              inArray(financeAccounts.id, ids),
              eq(financeAccounts.userId, ownerId),
            ),
          )
      : [];
  const from = accounts.find((a) => a.id === plan.accountId);
  if (plan.accountId && !from) return "That account no longer exists.";
  if (section === "budget" && from && isLiability(from.type)) {
    return "Plan the budget against a bank account or cash, not a card or a loan.";
  }
  if (plan.targetAccountId && plan.type !== "transaction") {
    const to = accounts.find((a) => a.id === plan.targetAccountId);
    if (!to) return "That account no longer exists.";
    if (from) {
      const invalid = validateCounterpart(plan.type, from, to);
      if (invalid) return invalid;
    }
  }
  if (plan.categoryId) {
    const [category] = await db
      .select({ id: financeCategories.id, kind: financeCategories.kind })
      .from(financeCategories)
      .where(
        and(
          eq(financeCategories.id, plan.categoryId),
          eq(financeCategories.userId, ownerId),
        ),
      );
    if (!category) return "That category no longer exists.";
    if (section === "budget" && category.kind !== "expense") {
      return "A budget plans spending: choose an expense category.";
    }
  }
  return null;
}

/** The category's own name, for a budget line saved without one. */
async function categoryName(ownerId: string, id: string | null) {
  if (!id) return null;
  const [row] = await db
    .select({ name: financeCategories.name })
    .from(financeCategories)
    .where(
      and(eq(financeCategories.id, id), eq(financeCategories.userId, ownerId)),
    );
  return row?.name ?? null;
}

// ------------------------------------------------------------ recurring bills

export async function saveRecurringBill(
  formData: FormData,
): Promise<ActionResult> {
  const ctx = await authorize("finance.recurring_bill.save");
  if (!ctx) return { ok: false, error: ACCESS_DENIED_ERROR };

  const id = optional(formData, "id");
  const plan = readPlan(formData);
  if (typeof plan === "string") return { ok: false, error: plan };
  const invalid = await checkPlan(ctx.ownerId, plan);
  if (invalid) return { ok: false, error: invalid };

  const targetId = id ?? newFinanceRecurringBillId();
  let current: boolean | undefined;
  if (id) {
    const [found] = await db
      .select({ sendLater: financeRecurringBills.sendLater })
      .from(financeRecurringBills)
      .where(
        and(
          eq(financeRecurringBills.id, id),
          eq(financeRecurringBills.userId, ctx.ownerId),
        ),
      );
    current = found?.sendLater;
  }
  const sendLater = readSendLater(formData, "bills", current);
  if (sendLater && plan.type !== "transfer") {
    return { ok: false, error: SEND_LATER_IS_TRANSFER };
  }
  if (id) {
    const updated = await db
      .update(financeRecurringBills)
      .set({ ...plan, sendLater, updatedAt: new Date() })
      .where(
        and(
          eq(financeRecurringBills.id, id),
          eq(financeRecurringBills.userId, ctx.ownerId),
        ),
      )
      .returning({ id: financeRecurringBills.id });
    if (updated.length === 0) {
      return { ok: false, error: "That recurring bill no longer exists." };
    }
  } else {
    await insertRecurringBill(ctx.ownerId, targetId, plan, sendLater);
  }

  await audit(
    ctx.user.id,
    ctx.ownerId,
    id ? "finance.recurring_bill.updated" : "finance.recurring_bill.created",
    "finance_recurring_bill",
    targetId,
  );
  return done();
}

async function insertRecurringBill(
  ownerId: string,
  id: string,
  plan: PlanFields,
  sendLater = false,
) {
  const [last] = await db
    .select({ position: max(financeRecurringBills.position) })
    .from(financeRecurringBills)
    .where(eq(financeRecurringBills.userId, ownerId));
  await db.insert(financeRecurringBills).values({
    id,
    userId: ownerId,
    ...plan,
    sendLater,
    position: (last?.position ?? -1) + 1,
  });
}

/** Months already started keep their copy of the bill. */
export async function deleteRecurringBill(id: string): Promise<ActionResult> {
  const ctx = await authorize("finance.recurring_bill.delete");
  if (!ctx) return { ok: false, error: ACCESS_DENIED_ERROR };

  const deleted = await db
    .delete(financeRecurringBills)
    .where(
      and(
        eq(financeRecurringBills.id, id),
        eq(financeRecurringBills.userId, ctx.ownerId),
      ),
    )
    .returning({ id: financeRecurringBills.id });
  if (deleted.length === 0) {
    return { ok: false, error: "That recurring bill no longer exists." };
  }
  await audit(
    ctx.user.id,
    ctx.ownerId,
    "finance.recurring_bill.deleted",
    "finance_recurring_bill",
    id,
  );
  return done();
}

// ---------------------------------------------------------------- settlements

/**
 * Reads a cycle's month, start and optional end off the form's values. The
 * moments are datetime-local values read in India's zone.
 */
function readBounds(input: {
  month: string;
  periodStart: string;
  periodEnd?: string | null;
}): CycleBounds | string {
  const month = parseMonth(input.month);
  if (!month) return "Choose the month it is named for.";
  const periodStart = fromWallClock(input.periodStart);
  if (!periodStart) return "Choose when it starts.";
  const periodEnd = input.periodEnd?.trim()
    ? fromWallClock(input.periodEnd)
    : null;
  if (input.periodEnd?.trim() && !periodEnd) return "That end isn't a time.";
  if (periodEnd && periodEnd <= periodStart) {
    return "It has to end after it starts.";
  }
  return { month, periodStart, periodEnd };
}

/**
 * Fits the cycle among the owner's others (see `placeCycle`), returning the
 * neighbours' edges that move with it, or the message to show.
 */
async function planPlace(
  ownerId: string,
  bounds: CycleBounds,
  exceptId: string | null,
): Promise<CycleMove[] | string> {
  const cycles = await loadCycles(ownerId);
  const others = cycles.filter((c) => c.id !== exceptId);
  const placed = placeCycle(others, bounds);
  if ("error" in placed) return placed.error;
  // A paid line stays in the cycle whose sheet it is on.
  const cut = paidLineCut(
    cycles,
    bounds,
    placed.moves,
    exceptId,
    await paidLines(ownerId),
  );
  if (cut) {
    const at = formatMoment(cut.line.at);
    return `${cut.line.name} on ${monthLabel(cut.month)}'s sheet was paid ${at}, which this would move out of ${monthLabel(cut.month)}. Choose a time that keeps it inside, or undo that payment first.`;
  }
  return placed.moves;
}

/** Every paid or ticked line, dated when its transaction or tick was. */
async function paidLines(ownerId: string): Promise<PaidLine[]> {
  const rows = await db
    .select({
      cycleId: financeSettlementItems.settlementId,
      name: financeSettlementItems.name,
      paidAt: financeTransactions.occurredAt,
      doneAt: financeSettlementItems.doneAt,
    })
    .from(financeSettlementItems)
    .leftJoin(
      financeTransactions,
      eq(financeTransactions.id, financeSettlementItems.transactionId),
    )
    .where(
      and(
        eq(financeSettlementItems.userId, ownerId),
        or(
          isNotNull(financeSettlementItems.transactionId),
          isNotNull(financeSettlementItems.doneAt),
        ),
      ),
    );
  return rows.flatMap(({ cycleId, name, paidAt, doneAt }) => {
    const at = paidAt ?? doneAt;
    return at ? [{ cycleId, name, at }] : [];
  });
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Moves the neighbours' shared edges, inside the caller's transaction. */
async function applyMoves(tx: Tx, ownerId: string, moves: CycleMove[]) {
  for (const move of moves) {
    await tx
      .update(financeSettlements)
      .set({
        ...(move.periodStart ? { periodStart: move.periodStart } : {}),
        ...(move.periodEnd ? { periodEnd: move.periodEnd } : {}),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(financeSettlements.id, move.id),
          eq(financeSettlements.userId, ownerId),
        ),
      );
  }
}

/**
 * Starts a cycle on the salary day: the recurring bills as copying last
 * month's sheet would (a card bill with no usual amount starts at what the
 * card owes now, which is what its statement will ask for), the bills and
 * transfers the previous cycle paid that no recurring bill covers (see
 * `carriedBills`), and the budget the previous cycle planned, so a month is
 * only re-planned where it changes.
 * Starting the same month twice is harmless: the second call finds it there.
 *
 * `salaryTransactionId` links the salary credit that opened the cycle, so the
 * prompt to start one stops asking about it. `templateId` starts it from a
 * template's lines instead of the recurring bills and last cycle's budget.
 */
export async function startSettlement(input: {
  month: string;
  periodStart: string;
  periodEnd?: string | null;
  salaryTransactionId?: string | null;
  templateId?: string | null;
}): Promise<ActionResult> {
  const ctx = await authorize("finance.settlement.start");
  if (!ctx) return { ok: false, error: ACCESS_DENIED_ERROR };
  const bounds = readBounds(input);
  if (typeof bounds === "string") return { ok: false, error: bounds };
  const { month, periodStart, periodEnd } = bounds;

  const moves = await planPlace(ctx.ownerId, bounds, null);
  if (typeof moves === "string") {
    // The same month again is a double tap, not a mistake.
    const [existing] = await db
      .select({ id: financeSettlements.id })
      .from(financeSettlements)
      .where(
        and(
          eq(financeSettlements.userId, ctx.ownerId),
          eq(financeSettlements.month, month),
          eq(financeSettlements.periodStart, periodStart),
        ),
      );
    return existing ? done() : { ok: false, error: moves };
  }

  let salaryTransactionId: string | null = null;
  if (input.salaryTransactionId) {
    const [salary] = await db
      .select({ id: financeTransactions.id })
      .from(financeTransactions)
      .where(
        and(
          eq(financeTransactions.id, input.salaryTransactionId),
          eq(financeTransactions.userId, ctx.ownerId),
        ),
      );
    salaryTransactionId = salary?.id ?? null;
  }

  const template = input.templateId
    ? await loadTemplate(ctx.ownerId, input.templateId)
    : null;
  if (input.templateId && !template) {
    return { ok: false, error: "That template no longer exists." };
  }

  const previous = template
    ? undefined
    : cycleBefore(await loadCycles(ctx.ownerId), periodStart);
  const [bills, cards, lastLines] = await Promise.all([
    template
      ? Promise.resolve([])
      : db
          .select()
          .from(financeRecurringBills)
          .where(eq(financeRecurringBills.userId, ctx.ownerId))
          .orderBy(financeRecurringBills.position, financeRecurringBills.id),
    db
      .select({
        id: financeAccounts.id,
        type: financeAccounts.type,
        balance: financeAccounts.balance,
        limitGroupId: financeAccounts.limitGroupId,
        dueDay: financeAccounts.dueDay,
      })
      .from(financeAccounts)
      .where(
        and(
          eq(financeAccounts.userId, ctx.ownerId),
          eq(financeAccounts.type, "credit_card"),
        ),
      ),
    previous
      ? db
          .select()
          .from(financeSettlementItems)
          .where(eq(financeSettlementItems.settlementId, previous.id))
          .orderBy(financeSettlementItems.position)
      : Promise.resolve([]),
  ]);
  const budget = lastLines.filter(
    (line) => line.section === "budget" && line.categoryId !== null,
  );

  const lines = template
    ? linesToAdd(template.items, []).map(
        ({ id: _, templateId: __, ...line }) => line,
      )
    : [
        ...bills.map((bill) => ({
          recurringBillId: bill.id,
          section: "bills" as const,
          name: bill.name,
          type: bill.type,
          accountId: bill.accountId,
          targetAccountId: bill.targetAccountId,
          categoryId: bill.categoryId,
          amount: bill.amount,
          notes: null,
          sendLater: bill.sendLater,
        })),
        // What last cycle paid that no recurring bill covers: rent, an EMI,
        // card bills. Planned again, so the sheet never starts empty.
        ...carriedBills(lastLines, bills, billCards(cards)),
        ...budget.map((line) => ({
          recurringBillId: null,
          section: "budget" as const,
          name: line.name,
          type: "transaction" as const,
          accountId: line.accountId,
          targetAccountId: null,
          categoryId: line.categoryId,
          amount: line.amount,
          notes: line.notes,
        })),
      ];

  // A blank card bill line starts at what its statement owes, every card on
  // it together, once per statement.
  const startingAmounts = startingBillAmounts(lines, cards, billCards(cards));

  const settlementId = newFinanceSettlementId();
  try {
    await db.transaction(async (tx) => {
      await applyMoves(tx, ctx.ownerId, moves);
      await tx.insert(financeSettlements).values({
        id: settlementId,
        userId: ctx.ownerId,
        month,
        periodStart,
        periodEnd,
        salaryTransactionId,
      });
      if (lines.length === 0) return;
      await tx.insert(financeSettlementItems).values(
        lines.map((line, index) => ({
          ...line,
          amount: startingAmounts[index] ?? null,
          id: newFinanceSettlementItemId(),
          settlementId,
          userId: ctx.ownerId,
          position: index,
        })),
      );
    });
  } catch (error) {
    if (isUniqueViolation(error)) return done();
    throw error;
  }

  await audit(
    ctx.user.id,
    ctx.ownerId,
    "finance.settlement.started",
    "finance_settlement",
    settlementId,
  );
  return done();
}

/**
 * Moves a cycle's start or end, or renames its month: a cycle started at
 * midnight on the 1st by the migration moves to the salary morning it really
 * began, and a cycle without an end still ends where the next one starts.
 */
export async function updateCycle(input: {
  id: string;
  month: string;
  periodStart: string;
  periodEnd?: string | null;
}): Promise<ActionResult> {
  const ctx = await authorize("finance.settlement.update");
  if (!ctx) return { ok: false, error: ACCESS_DENIED_ERROR };
  const bounds = readBounds(input);
  if (typeof bounds === "string") return { ok: false, error: bounds };
  const moves = await planPlace(ctx.ownerId, bounds, input.id);
  if (typeof moves === "string") return { ok: false, error: moves };

  try {
    const found = await db.transaction(async (tx) => {
      const updated = await tx
        .update(financeSettlements)
        .set({ ...bounds, updatedAt: new Date() })
        .where(
          and(
            eq(financeSettlements.id, input.id),
            eq(financeSettlements.userId, ctx.ownerId),
          ),
        )
        .returning({ id: financeSettlements.id });
      if (updated.length === 0) return false;
      await applyMoves(tx, ctx.ownerId, moves);
      return true;
    });
    if (!found) return { ok: false, error: "That cycle no longer exists." };
  } catch (error) {
    if (isUniqueViolation(error)) {
      return {
        ok: false,
        error: "Another cycle already uses that month or start.",
      };
    }
    throw error;
  }
  await audit(
    ctx.user.id,
    ctx.ownerId,
    "finance.settlement.updated",
    "finance_settlement",
    input.id,
  );
  return done();
}

/**
 * The end-of-cycle sweep: whatever the budget left unspent moves to savings
 * as a transfer, recorded like any other, so it is saved rather than drifting
 * into next month's spending.
 */
export async function sweepUnspent(input: {
  settlementId: string;
  fromAccountId: string;
  toAccountId: string;
  amount: string;
}): Promise<ActionResult> {
  const ctx = await authorize("finance.settlement.sweep");
  if (!ctx) return { ok: false, error: ACCESS_DENIED_ERROR };
  const amount = parseAmount(input.amount);
  if (amount == null || amount <= 0) {
    return { ok: false, error: "Enter an amount more than zero." };
  }
  const [settlement] = await db
    .select({ month: financeSettlements.month })
    .from(financeSettlements)
    .where(
      and(
        eq(financeSettlements.id, input.settlementId),
        eq(financeSettlements.userId, ctx.ownerId),
      ),
    );
  if (!settlement) return { ok: false, error: "That cycle no longer exists." };

  const accounts = await db
    .select({
      id: financeAccounts.id,
      type: financeAccounts.type,
      currency: financeAccounts.currency,
    })
    .from(financeAccounts)
    .where(
      and(
        inArray(financeAccounts.id, [input.fromAccountId, input.toAccountId]),
        eq(financeAccounts.userId, ctx.ownerId),
      ),
    );
  const from = accounts.find((a) => a.id === input.fromAccountId);
  const to = accounts.find((a) => a.id === input.toAccountId);
  if (!from || !to) return { ok: false, error: "Choose both accounts." };
  const invalid = validateTransfer(from, to);
  if (invalid) return { ok: false, error: invalid };

  const transactionId = newFinanceTransactionId();
  await db.transaction(async (tx) => {
    await recordTransactions(tx, [
      {
        id: transactionId,
        userId: ctx.ownerId,
        type: "transfer",
        accountId: from.id,
        settledAccountId: to.id,
        direction: "debit",
        amount,
        currency: from.currency,
        occurredAt: new Date(),
        description: `Unspent from ${monthLabel(settlement.month)}`,
        status: "confirmed",
        source: "manual",
      },
    ]);
  });
  await audit(
    ctx.user.id,
    ctx.ownerId,
    "finance.transaction.created",
    "finance_transaction",
    transactionId,
  );
  return done();
}

/** Only a month with nothing paid yet can go; paid items are history. */
export async function deleteSettlement(id: string): Promise<ActionResult> {
  const ctx = await authorize("finance.settlement.delete");
  if (!ctx) return { ok: false, error: ACCESS_DENIED_ERROR };

  const [paid] = await db
    .select({ id: financeSettlementItems.id })
    .from(financeSettlementItems)
    .where(
      and(
        eq(financeSettlementItems.settlementId, id),
        eq(financeSettlementItems.userId, ctx.ownerId),
        or(
          isNotNull(financeSettlementItems.transactionId),
          isNotNull(financeSettlementItems.doneAt),
        ),
      ),
    )
    .limit(1);
  if (paid) {
    return {
      ok: false,
      error: "Some items are paid. Undo them first to remove this month.",
    };
  }
  const deleted = await db
    .delete(financeSettlements)
    .where(
      and(
        eq(financeSettlements.id, id),
        eq(financeSettlements.userId, ctx.ownerId),
      ),
    )
    .returning({ id: financeSettlements.id });
  if (deleted.length === 0) {
    return { ok: false, error: "That month no longer exists." };
  }
  await audit(
    ctx.user.id,
    ctx.ownerId,
    "finance.settlement.deleted",
    "finance_settlement",
    id,
  );
  return done();
}

async function loadItem(ownerId: string, id: string) {
  const [item] = await db
    .select()
    .from(financeSettlementItems)
    .where(
      and(
        eq(financeSettlementItems.id, id),
        eq(financeSettlementItems.userId, ownerId),
      ),
    );
  return item;
}

/**
 * The line's two switches, on unless the form turns them off. The budget is
 * never paid and always counts, so they stay on there.
 */
function readOptions(formData: FormData, section: FinanceSettlementSection) {
  const on = (key: string) =>
    section === "budget" || formData.get(key) !== "off";
  return {
    recordTransaction: on("recordTransaction"),
    countInTotal: on("countInTotal"),
  };
}

/**
 * Whether the line is family money set aside to send later. A form that
 * leaves the field out keeps what the line has; only bills can be.
 */
function readSendLater(
  formData: FormData,
  section: FinanceSettlementSection,
  current: boolean | undefined,
): boolean {
  if (section !== "bills") return false;
  const raw = formData.get("sendLater");
  if (raw === null) return current ?? false;
  return raw === "on";
}

const SEND_LATER_IS_TRANSFER =
  "Family money is a transfer to the account it waits in. Choose Transfer and where it goes.";

/**
 * Whether the line repeats next cycle. A form that leaves the field out keeps
 * what the line has (`current`), or repeats for a new line; a budget line
 * always carries forward, so it stays on.
 */
function readRepeats(
  formData: FormData,
  section: FinanceSettlementSection,
  current: boolean | undefined,
): boolean {
  if (section === "budget") return true;
  const raw = formData.get("repeats");
  if (raw === null) return current ?? true;
  return raw !== "off";
}

/**
 * Adds or edits one line of a month. A paid line and its transaction are one
 * record, so saving it writes everything to the transaction too (see
 * `syncTransaction`), and `paidAt` moves its date. A line ticked without a
 * transaction keeps its date as `doneAt`. Whether it records a transaction
 * only changes once it is undone.
 * `repeat` on a new line also saves it as a recurring bill for later months.
 */
/**
 * Writes a paid line onto its transaction, the two being one record: name,
 * notes, date, amount, accounts and category. The old row comes off the
 * balances and the new one goes on, so a balance never drifts from the rows
 * that make it up.
 */
/**
 * What a line's typed amount is in rupees: null for no amount. An unchanged
 * amount and currency keeps the rate it was saved at unless the day it is
 * dated moved; anything else is converted at the rate for that day, or
 * today's for a line not dated yet.
 */
async function lineLedger(
  amount: number | null,
  currency: string,
  paidAt: Date | null,
  before?: {
    amount: number | null;
    originalAmount: number | null;
    originalCurrency: string | null;
    exchangeRate: number | null;
    exchangeRateDate: string | null;
    /** The day the line was dated before, if it was. */
    day: string | null;
  },
): Promise<LedgerAmount | null | string> {
  if (amount == null) return null;
  if (
    before?.amount != null &&
    before.originalCurrency === currency &&
    before.originalAmount === amount &&
    before.exchangeRate != null &&
    before.exchangeRateDate != null &&
    (paidAt ? financeDayKey(paidAt) : null) === before.day
  ) {
    return {
      amount: before.amount,
      originalAmount: before.originalAmount,
      originalCurrency: before.originalCurrency,
      exchangeRate: before.exchangeRate,
      exchangeRateDate: before.exchangeRateDate,
    };
  }
  return ledgerConverter()(
    currency,
    amount,
    financeDayKey(paidAt ?? new Date()),
  );
}

async function syncTransaction(
  tx: Tx,
  ownerId: string,
  transactionId: string,
  plan: PlanFields,
  notes: string | null,
  occurredAt: Date | null,
  conversion: ConversionFields,
  /** A matched line keeps the bank's own wording for the payment. */
  keepDescription = false,
) {
  const [old] = await tx
    .select()
    .from(financeTransactions)
    .where(
      and(
        eq(financeTransactions.id, transactionId),
        eq(financeTransactions.userId, ownerId),
      ),
    )
    .for("update");
  if (!old) return;
  const [account] = plan.accountId
    ? await tx
        .select({ currency: financeAccounts.currency })
        .from(financeAccounts)
        .where(eq(financeAccounts.id, plan.accountId))
    : [];
  await postToBalance(tx, ownerId, old, -1);
  const [updated] = await tx
    .update(financeTransactions)
    .set({
      type: plan.type,
      accountId: plan.accountId,
      settledAccountId:
        plan.type === "transaction" ? null : plan.targetAccountId,
      categoryId: plan.type === "transaction" ? plan.categoryId : null,
      amount: plan.amount as number,
      currency: account?.currency ?? old.currency,
      ...conversion,
      ...(keepDescription ? {} : { description: plan.name }),
      notes,
      ...(occurredAt ? { occurredAt } : {}),
      updatedAt: new Date(),
    })
    .where(eq(financeTransactions.id, transactionId))
    .returning();
  await postToBalance(tx, ownerId, updated, 1);
  await settleChecks(tx, ownerId, old, updated);
}

export async function saveSettlementItem(
  formData: FormData,
): Promise<ActionResult<{ id: string }>> {
  const ctx = await authorize("finance.settlement.item.save");
  if (!ctx) return { ok: false, error: ACCESS_DENIED_ERROR };

  const id = optional(formData, "id");
  const section = text(formData, "section") as FinanceSettlementSection;
  if (!financeSettlementSectionEnum.enumValues.includes(section)) {
    return { ok: false, error: "Choose bills or budget." };
  }
  const plan = readPlan(formData, section);
  if (typeof plan === "string") return { ok: false, error: plan };
  if (section === "budget" && !text(formData, "name")) {
    plan.name = (await categoryName(ctx.ownerId, plan.categoryId)) ?? plan.name;
  }
  const notes = optional(formData, "notes");
  if ((notes?.length ?? 0) > NOTES_MAX) {
    return { ok: false, error: `Keep notes to ${NOTES_MAX} characters.` };
  }
  const options = readOptions(formData, section);
  const rawPaidAt = text(formData, "paidAt");
  const paidAt = rawPaidAt ? fromWallClock(rawPaidAt) : null;
  if (rawPaidAt && !paidAt)
    return { ok: false, error: "That date isn't a time." };
  // The budget plans rupee spending; only bills and transfers are priced in
  // another currency.
  const currency =
    section === "budget" ? BASE_CURRENCY : readCurrency(formData);
  if (!currency) return { ok: false, error: "Choose a currency." };

  if (id) {
    const existing = await loadItem(ctx.ownerId, id);
    if (!existing) return { ok: false, error: "That item no longer exists." };
    const ticked = Boolean(existing.transactionId || existing.doneAt);
    if (
      ticked &&
      (section !== existing.section ||
        existing.recordTransaction !== options.recordTransaction)
    ) {
      return {
        ok: false,
        error:
          "This is done. Undo it to change whether it records a transaction.",
      };
    }
    const sendLater = readSendLater(formData, section, existing.sendLater);
    if (sendLater && plan.type !== "transfer") {
      return { ok: false, error: SEND_LATER_IS_TRANSFER };
    }
    if (ticked && sendLater !== existing.sendLater) {
      return {
        ok: false,
        error: "This is done. Undo it to change whether it is family money.",
      };
    }
    const invalid = await checkPlan(ctx.ownerId, plan, section);
    if (invalid) return { ok: false, error: invalid };
    const transactionId = existing.transactionId;
    if (transactionId && !plan.amount) {
      return { ok: false, error: "A paid line needs an amount." };
    }
    let datedAt: Date | null = existing.doneAt ?? existing.payAt;
    if (transactionId) {
      const [paid] = await db
        .select({ occurredAt: financeTransactions.occurredAt })
        .from(financeTransactions)
        .where(eq(financeTransactions.id, transactionId));
      datedAt = paid?.occurredAt ?? datedAt;
    }
    // A ticked line is re-dated only by a different time: the form shows the
    // date to the minute, so sending it back unchanged (or leaving it out)
    // keeps the transaction's exact moment and the rate it was converted at.
    const redated =
      ticked &&
      paidAt &&
      !(datedAt && toWallClock(paidAt) === toWallClock(datedAt))
        ? paidAt
        : null;
    const datedFor = ticked ? (redated ?? datedAt) : paidAt;
    const ledger = await lineLedger(plan.amount, currency, datedFor, {
      ...existing,
      day: datedAt ? financeDayKey(datedAt) : null,
    });
    if (typeof ledger === "string") return { ok: false, error: ledger };
    plan.amount = ledger?.amount ?? null;
    const conversion = ledger ? conversionOf(ledger) : NO_CONVERSION;
    try {
      await db.transaction(async (tx) => {
        if (transactionId) {
          await syncTransaction(
            tx,
            ctx.ownerId,
            transactionId,
            plan,
            notes,
            redated,
            conversion,
            existing.matchedAt !== null,
          );
        }
        await tx
          .update(financeSettlementItems)
          .set({
            ...plan,
            ...conversion,
            ...options,
            repeats: readRepeats(formData, section, existing.repeats),
            sendLater,
            notes,
            section,
            // Before it is ticked, the date waits for the tick.
            ...(ticked
              ? existing.doneAt && redated
                ? { doneAt: redated }
                : {}
              : // A form that doesn't send the date (a tool, an older
                // page) leaves it alone instead of clearing it.
                { payAt: formData.has("paidAt") ? paidAt : existing.payAt }),
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(financeSettlementItems.id, id),
              eq(financeSettlementItems.userId, ctx.ownerId),
            ),
          );
      });
    } catch (error) {
      if (isUniqueViolation(error)) return { ok: false, error: BUDGET_TWICE };
      throw error;
    }
    await audit(
      ctx.user.id,
      ctx.ownerId,
      "finance.settlement.item.updated",
      "finance_settlement_item",
      id,
    );
    done();
    return { ok: true, data: { id } };
  }

  const settlementId = text(formData, "settlementId");
  const [settlement] = await db
    .select({ id: financeSettlements.id })
    .from(financeSettlements)
    .where(
      and(
        eq(financeSettlements.id, settlementId),
        eq(financeSettlements.userId, ctx.ownerId),
      ),
    );
  if (!settlement) return { ok: false, error: "That month no longer exists." };
  const sendLater = readSendLater(formData, section, undefined);
  if (sendLater && plan.type !== "transfer") {
    return { ok: false, error: SEND_LATER_IS_TRANSFER };
  }
  const invalid = await checkPlan(ctx.ownerId, plan, section);
  if (invalid) return { ok: false, error: invalid };
  const ledger = await lineLedger(plan.amount, currency, paidAt);
  if (typeof ledger === "string") return { ok: false, error: ledger };
  plan.amount = ledger?.amount ?? null;
  const conversion = ledger ? conversionOf(ledger) : NO_CONVERSION;

  // A recurring bill keeps the rupee figure: later months are planned in
  // rupees, and each is converted again only if it is priced in another
  // currency there.
  let recurringBillId: string | null = null;
  // The budget changes month to month; only bills and transfers repeat.
  if (section !== "budget" && formData.get("repeat") === "on") {
    recurringBillId = newFinanceRecurringBillId();
    await insertRecurringBill(ctx.ownerId, recurringBillId, plan, sendLater);
  }
  const [last] = await db
    .select({ position: max(financeSettlementItems.position) })
    .from(financeSettlementItems)
    .where(eq(financeSettlementItems.settlementId, settlement.id));
  const itemId = newFinanceSettlementItemId();
  try {
    await db.insert(financeSettlementItems).values({
      id: itemId,
      settlementId: settlement.id,
      userId: ctx.ownerId,
      recurringBillId,
      section,
      ...plan,
      ...conversion,
      ...options,
      repeats: readRepeats(formData, section, undefined),
      sendLater,
      notes,
      payAt: section === "budget" ? null : paidAt,
      position: (last?.position ?? -1) + 1,
    });
  } catch (error) {
    if (isUniqueViolation(error)) return { ok: false, error: BUDGET_TWICE };
    throw error;
  }
  await audit(
    ctx.user.id,
    ctx.ownerId,
    "finance.settlement.item.created",
    "finance_settlement_item",
    itemId,
  );
  done();
  return { ok: true, data: { id: itemId } };
}

/** The inline amount box. Blank clears it, for a bill not known yet. */
export async function setSettlementItemAmount(
  id: string,
  rawAmount: string,
): Promise<ActionResult> {
  const ctx = await authorize("finance.settlement.item.save");
  if (!ctx) return { ok: false, error: ACCESS_DENIED_ERROR };

  const amount = rawAmount.trim() ? parseAmount(rawAmount) : null;
  if (rawAmount.trim() && (amount == null || amount <= 0)) {
    return { ok: false, error: "Enter an amount more than zero." };
  }
  const updated = await db
    .update(financeSettlementItems)
    .set({ amount, updatedAt: new Date() })
    .where(
      and(
        eq(financeSettlementItems.id, id),
        eq(financeSettlementItems.userId, ctx.ownerId),
        // A paid item's amount is its transaction's.
        isNull(financeSettlementItems.transactionId),
        isNull(financeSettlementItems.doneAt),
      ),
    )
    .returning({ id: financeSettlementItems.id });
  if (updated.length === 0) {
    return { ok: false, error: "Undo the payment to change its amount." };
  }
  return done();
}

export async function deleteSettlementItem(id: string): Promise<ActionResult> {
  const ctx = await authorize("finance.settlement.item.delete");
  if (!ctx) return { ok: false, error: ACCESS_DENIED_ERROR };

  const existing = await loadItem(ctx.ownerId, id);
  if (!existing) return { ok: false, error: "That item no longer exists." };
  if (existing.transactionId || existing.doneAt) {
    return { ok: false, error: "Undo the payment before removing it." };
  }
  await db
    .delete(financeSettlementItems)
    .where(
      and(
        eq(financeSettlementItems.id, id),
        eq(financeSettlementItems.userId, ctx.ownerId),
      ),
    );
  await audit(
    ctx.user.id,
    ctx.ownerId,
    "finance.settlement.item.deleted",
    "finance_settlement_item",
    id,
  );
  return done();
}

/**
 * Marks an item paid: records it as a confirmed transaction (moving the
 * balances like any other) and links the two. `rawAmount`, when given, is the
 * amount box's current value, so a typed amount and the tick land together;
 * `rawCurrency` is what it is in, the line's own currency when absent. A line
 * in another currency is converted at the rate for the day it is paid.
 *
 * There is one transaction per real payment. When the bank's alert for this
 * payment is already imported (same account, same amount, money out, within
 * three days) that row is linked and converted to the line's plan instead of
 * a second one being recorded; when the alert has not arrived, the tick
 * records the payment and the alert merges into it when it does. Several
 * rows fitting is never guessed: the result lists them, and `choice` names
 * one (`transactionId`) or asks for a new payment (`recordNew`).
 */
export async function paySettlementItem(
  id: string,
  rawAmount?: string,
  rawCurrency?: string,
  choice?: PayChoice,
): Promise<PayResult> {
  const ctx = await authorize("finance.settlement.item.pay");
  if (!ctx) return { ok: false, error: ACCESS_DENIED_ERROR };

  let typed: number | null | undefined;
  if (rawAmount?.trim()) {
    typed = parseAmount(rawAmount);
    if (typed == null || typed <= 0) {
      return { ok: false, error: "Enter an amount more than zero." };
    }
  }

  const existing = await loadItem(ctx.ownerId, id);
  if (!existing) return { ok: false, error: "That item no longer exists." };
  if (existing.section === "budget") {
    return {
      ok: false,
      error:
        "The budget is a forecast. Record what you spend as a transaction.",
    };
  }
  if (existing.transactionId || existing.doneAt) {
    return paid(
      existing.transactionId
        ? existing.matchedAt
          ? "matched"
          : "recorded"
        : "done",
      existing.transactionId,
    );
  }
  const currency = rawCurrency?.trim()
    ? parseCurrency(rawCurrency)
    : (existing.originalCurrency ?? BASE_CURRENCY);
  if (!currency) return { ok: false, error: "Choose a currency." };
  const paidAt = existing.payAt ?? new Date();
  const typedIn =
    typed ??
    (currency === BASE_CURRENCY
      ? existing.originalCurrency
        ? null
        : existing.amount
      : existing.originalCurrency === currency
        ? existing.originalAmount
        : null);
  const ledger =
    typedIn == null
      ? null
      : await ledgerConverter()(currency, typedIn, financeDayKey(paidAt));
  if (typeof ledger === "string") return { ok: false, error: ledger };
  const conversion = ledger ? conversionOf(ledger) : NO_CONVERSION;
  if (!existing.recordTransaction) {
    return markDone(ctx, existing.id, ledger, existing.payAt);
  }
  const plan: PlanFields = {
    name: existing.name,
    type: existing.type,
    accountId: existing.accountId,
    targetAccountId: existing.targetAccountId,
    categoryId: existing.categoryId,
    amount: ledger?.amount ?? null,
  };
  if (!plan.amount) return { ok: false, error: "Enter the amount first." };
  if (!plan.accountId) {
    return {
      ok: false,
      error: "Edit it to choose the account it is paid from.",
    };
  }
  if (plan.type !== "transaction" && !plan.targetAccountId) {
    return { ok: false, error: "Edit it to choose where the money goes." };
  }
  if (plan.type === "transaction" && !plan.categoryId) {
    return { ok: false, error: PAYMENT_NEEDS_CATEGORY };
  }
  const invalid = await checkPlan(ctx.ownerId, plan);
  if (invalid) return { ok: false, error: invalid };

  const [account] = await db
    .select({ currency: financeAccounts.currency })
    .from(financeAccounts)
    .where(eq(financeAccounts.id, plan.accountId));
  const transactionId = newFinanceTransactionId();
  const payerId = plan.accountId;
  const amount = plan.amount;
  const targetIds = await planTargets(db, ctx.ownerId, plan);
  const dismissed = existing.dismissedMatches;

  const outcome = await db.transaction(async (tx) => {
    // Matching is per payer account, one payment at a time, so a tick racing
    // an import sees the other's row. Taken before the row locks.
    await lockPayments(tx, ctx.ownerId, payerId);
    // Locking the item makes a double tap pay once, and a tick that landed
    // since it was read (paid, or done without a transaction) wins.
    const [locked] = await tx
      .select({
        transactionId: financeSettlementItems.transactionId,
        matchedAt: financeSettlementItems.matchedAt,
        doneAt: financeSettlementItems.doneAt,
      })
      .from(financeSettlementItems)
      .where(eq(financeSettlementItems.id, id))
      .for("update");
    if (!locked) return { kind: "gone" } as const;
    if (locked.transactionId) {
      return {
        kind: "paid",
        matched: locked.matchedAt !== null,
        transactionId: locked.transactionId,
      } as const;
    }
    if (locked.doneAt) return { kind: "done" } as const;
    // Paying a plan line can't ask Personal or Family, so a line the owner
    // has no default for stays Personal: sharing is the explicit choice.
    const sharing = sharingFor(
      await loadScopeContext(tx, ctx.ownerId, [payerId]),
      { accountId: payerId, type: plan.type, direction: "debit" },
    );
    const scope = sharing.ok ? sharing.sharing : PERSONAL;

    if (!choice?.recordNew) {
      const found = await loadMatchCandidates(
        tx,
        ctx.ownerId,
        {
          accountId: payerId,
          type: plan.type,
          targetAccountIds: targetIds,
          amount,
          at: paidAt,
        },
        {
          lock: true,
          dismissed: choice?.transactionId ? [] : dismissed,
          categoryId: plan.categoryId,
        },
      );
      // A tick links only a payment of exactly the planned amount. A near one is offered on the
      // sheet and linked when the owner confirms it by id.
      const exact = found.filter((c) => c.kind === "exact");
      const picked = choice?.transactionId
        ? found.find((c) => c.row.id === choice.transactionId)
        : exact.length === 1
          ? exact[0]
          : undefined;
      if (choice?.transactionId && !picked) {
        return { kind: "stale" } as const;
      }
      if (!picked && exact.length > 1) {
        return { kind: "choose", candidates: exact.map((c) => c.row) } as const;
      }
      if (picked) {
        const linked = await convertToPlan(
          tx,
          ctx.ownerId,
          picked.row,
          {
            type: plan.type,
            targetAccountId: plan.targetAccountId,
            categoryId: plan.categoryId,
            notes: existing.notes,
          },
          scope,
        );
        await tx
          .update(financeSettlementItems)
          .set({
            // The bank's figure is the real one.
            amount: linked.amount,
            ...(linked.amount === amount ? conversion : NO_CONVERSION),
            transactionId: linked.id,
            matchedAt: new Date(),
            updatedAt: new Date(),
          })
          .where(eq(financeSettlementItems.id, id));
        await pairIfCardBill(tx, ctx.ownerId, linked);
        return { kind: "matched", transactionId: linked.id } as const;
      }
    }

    await recordTransactions(tx, [
      {
        id: transactionId,
        userId: ctx.ownerId,
        ...scope,
        type: plan.type,
        accountId: payerId,
        settledAccountId:
          plan.type === "transaction" ? null : plan.targetAccountId,
        categoryId: plan.type === "transaction" ? plan.categoryId : null,
        direction: "debit",
        amount,
        currency: account?.currency ?? "INR",
        ...conversion,
        occurredAt: paidAt,
        description: plan.name,
        notes: existing.notes,
        status: "confirmed",
        source: "manual",
      },
    ]);
    await tx
      .update(financeSettlementItems)
      .set({
        amount,
        ...conversion,
        transactionId,
        matchedAt: null,
        updatedAt: new Date(),
      })
      .where(eq(financeSettlementItems.id, id));
    await pairIfCardBill(tx, ctx.ownerId, {
      id: transactionId,
      type: plan.type,
      settledAccountId: plan.targetAccountId,
      amount,
      occurredAt: paidAt,
    });
    return { kind: "recorded", transactionId } as const;
  });

  switch (outcome.kind) {
    case "gone":
      return { ok: false, error: "That item no longer exists." };
    case "paid":
      return paid(
        outcome.matched ? "matched" : "recorded",
        outcome.transactionId,
      );
    case "done":
      return paid("done");
    case "stale":
      return {
        ok: false,
        error:
          "That payment no longer matches this line. Read the line again for the payments that do.",
      };
    case "choose":
      return {
        ok: false,
        error: `${outcome.candidates.length} payments already imported could be this one. Choose one to link, or record a new payment.`,
        candidates: outcome.candidates.map((row) => ({
          id: row.id,
          description: row.description,
          counterparty: row.counterparty,
          reference: row.reference,
          occurredAt: toWallClock(row.occurredAt),
          status: row.status,
        })),
      };
    case "matched":
      await audit(
        ctx.user.id,
        ctx.ownerId,
        "finance.settlement.item.matched",
        "finance_settlement_item",
        id,
        { transactionId: outcome.transactionId },
      );
      return paid("matched", outcome.transactionId);
    case "recorded":
      await audit(
        ctx.user.id,
        ctx.ownerId,
        "finance.transaction.created",
        "finance_transaction",
        outcome.transactionId,
      );
      return paid("recorded", outcome.transactionId);
  }
}

/**
 * A card bill payment is paired with the card's own "payment received"
 * credit when that mail is already imported, so the card is paid down once.
 */
async function pairIfCardBill(
  tx: Tx,
  ownerId: string,
  payment: {
    id: string;
    type: FinanceTransactionType;
    settledAccountId: string | null;
    amount: number;
    occurredAt: Date;
  },
) {
  if (payment.type !== "bill_settlement" || !payment.settledAccountId) return;
  await pairCardCredits(tx, ownerId, {
    id: payment.id,
    cardId: payment.settledAccountId,
    amount: payment.amount,
    at: payment.occurredAt,
  });
}

/**
 * What ticking a line did: `matched` linked a payment that was already
 * imported, `recorded` made a new one (the bank's alert will merge into it),
 * `done` only marked the line done. `recorded` is true when a transaction
 * backs the line either way.
 */
export type Paid = {
  recorded: boolean;
  outcome: "matched" | "recorded" | "done";
  transactionId: string | null;
};

/** How to settle a tick that could be several imported payments. */
export type PayChoice = { transactionId?: string; recordNew?: boolean };

/** A payment a tick could be, for the owner to pick from. */
export type PayCandidate = {
  id: string;
  description: string;
  counterparty: string | null;
  reference: string | null;
  occurredAt: string;
  status: string;
};

/** Failure, or "which payment is this?" with the rows to choose from. */
export type PayResult =
  | ActionResult<Paid>
  | { ok: false; error: string; candidates: PayCandidate[] };

function paid(
  outcome: Paid["outcome"],
  transactionId: string | null = null,
): ActionResult<Paid> {
  done();
  return {
    ok: true,
    data: { recorded: outcome !== "done", outcome, transactionId },
  };
}

/**
 * Ticks a line that records no transaction: it is done, and no balance moves,
 * since a payment entered after the fact is in the balances already.
 */
async function markDone(
  ctx: NonNullable<Awaited<ReturnType<typeof authorize>>>,
  id: string,
  ledger: LedgerAmount | null,
  payAt: Date | null,
): Promise<ActionResult<Paid>> {
  const updated = await db
    .update(financeSettlementItems)
    .set({
      ...(ledger ? ledger : {}),
      doneAt: payAt ?? new Date(),
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(financeSettlementItems.id, id),
        eq(financeSettlementItems.userId, ctx.ownerId),
        isNull(financeSettlementItems.transactionId),
        isNull(financeSettlementItems.doneAt),
      ),
    )
    .returning({ id: financeSettlementItems.id });
  if (updated.length > 0) {
    await audit(
      ctx.user.id,
      ctx.ownerId,
      "finance.settlement.item.done",
      "finance_settlement_item",
      id,
    );
  }
  // Lost a race to a payment: report what the line holds now.
  const now = updated.length > 0 ? null : await loadItem(ctx.ownerId, id);
  return now?.transactionId
    ? paid(now.matchedAt ? "matched" : "recorded", now.transactionId)
    : paid("done");
}

/** What "Pay remaining" did, line by line. */
export type PaidTally = {
  /** Lines with a transaction behind them now: matched plus recorded. */
  paid: number;
  /** Lines ticked done with no transaction. */
  done: number;
  /** Of `paid`, linked to a bank alert already imported. */
  matched: number;
  /** Of `paid`, recorded and waiting for the bank's alert. */
  waiting: number;
  /** Card bills with nothing owed, left alone. */
  skipped: number;
};

/**
 * "Pay remaining" on the sheet: pays each item in turn, as ticking them one
 * by one would. A line with a single suggested bank alert (even a near one)
 * takes it when `confirmSuggestions` is on, as pressing Confirm would. A
 * send-later line is paid as its set-aside transfer only and never marked
 * sent. It stops at the first that can't be paid, or whose alert is
 * ambiguous, so what was paid stays paid and the error names the line.
 */
export async function paySettlementItems(
  ids: string[],
  options: { confirmSuggestions?: boolean } = {},
): Promise<ActionResult<PaidTally>> {
  // Lines ticked without a transaction are counted apart: calling them paid
  // would suggest the balances moved.
  const tally: PaidTally = {
    paid: 0,
    done: 0,
    matched: 0,
    waiting: 0,
    skipped: 0,
  };
  const ctx = await authorize("finance.settlement.item.pay");
  if (!ctx) return { ok: false, error: ACCESS_DENIED_ERROR };
  for (const id of ids) {
    const line = await loadItem(ctx.ownerId, id);
    // A card with nothing owed is not paid, and does not stop the rest.
    if (line && !isSettled(line) && nothingDue(line)) {
      tally.skipped += 1;
      continue;
    }
    const suggestion =
      options.confirmSuggestions && line
        ? await suggestFor(db, ctx.ownerId, line)
        : null;
    const result = await paySettlementItem(
      id,
      undefined,
      undefined,
      suggestion ? { transactionId: suggestion.row.id } : undefined,
    );
    if (!result.ok) {
      const name = await nameOf(id);
      const so = settledSummary(tally.paid, tally.done);
      const before = so ? `${so}, then stopped. ` : "";
      return {
        ok: false,
        error: `${before}${name ? `${name}: ` : ""}${result.error}`,
      };
    }
    if (result.data.recorded) tally.paid += 1;
    else tally.done += 1;
    if (result.data.outcome === "matched") tally.matched += 1;
    if (result.data.outcome === "recorded") tally.waiting += 1;
  }
  return { ok: true, data: tally };
}

/** The owner says a suggested alert is not this line's payment. */
export async function dismissSettlementMatch(
  id: string,
  transactionId: string,
): Promise<ActionResult> {
  const ctx = await authorize("finance.settlement.item.pay");
  if (!ctx) return { ok: false, error: ACCESS_DENIED_ERROR };
  const line = await loadItem(ctx.ownerId, id);
  if (!line) return { ok: false, error: "That item no longer exists." };
  if (!line.dismissedMatches.includes(transactionId)) {
    await db
      .update(financeSettlementItems)
      .set({
        dismissedMatches: [...line.dismissedMatches, transactionId],
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(financeSettlementItems.id, id),
          eq(financeSettlementItems.userId, ctx.ownerId),
        ),
      );
  }
  return done();
}

/**
 * Family money leaving: marks a set-aside line sent. `transactionIds` are the
 * later debits from the parking account that were the money going out (ATM
 * cash, UPI to family; one or several, they keep their own category); none
 * is fine, for money sent with no alert yet. Nothing is recorded or moved.
 */
export async function markSettlementItemSent(
  id: string,
  transactionIds: string[] = [],
): Promise<ActionResult> {
  const ctx = await authorize("finance.settlement.item.pay");
  if (!ctx) return { ok: false, error: ACCESS_DENIED_ERROR };
  const line = await loadItem(ctx.ownerId, id);
  if (!line || !line.sendLater) {
    return { ok: false, error: "That isn't a send-later line." };
  }
  if (!line.transactionId) {
    return { ok: false, error: "Set the money aside first." };
  }
  if (line.sentAt) return done();
  const wanted = [...new Set(transactionIds)];
  const outcome = await db.transaction(async (tx) => {
    // Locking the line makes a double tap mark it once.
    const [locked] = await tx
      .select({ sentAt: financeSettlementItems.sentAt })
      .from(financeSettlementItems)
      .where(eq(financeSettlementItems.id, id))
      .for("update");
    if (!locked || locked.sentAt) return "done" as const;
    if (wanted.length > 0) {
      // The same rules as the picker: money out of the account the money
      // was set aside in, from the moment it was, not ignored, not a
      // balance adjustment, and not the payment of any line or any other
      // line's send.
      const [setAside] = await tx
        .select({ at: financeTransactions.occurredAt })
        .from(financeTransactions)
        .where(eq(financeTransactions.id, line.transactionId as string));
      const since = new Date(
        (setAside?.at ?? new Date()).getTime() - 60 * 60_000,
      );
      const rows = await tx
        .select()
        .from(financeTransactions)
        .where(
          and(
            inArray(financeTransactions.id, wanted),
            eq(financeTransactions.userId, ctx.ownerId),
            eq(financeTransactions.accountId, line.targetAccountId ?? ""),
            eq(financeTransactions.direction, "debit"),
            eq(financeTransactions.balanceCheck, false),
            inArray(financeTransactions.status, ["needs_review", "confirmed"]),
            gte(financeTransactions.occurredAt, since),
            notExists(
              tx
                .select({ one: sql`1` })
                .from(financeSettlementItems)
                .where(
                  eq(
                    financeSettlementItems.transactionId,
                    financeTransactions.id,
                  ),
                ),
            ),
            notExists(
              tx
                .select({ one: sql`1` })
                .from(financeSettlementItemSends)
                .where(
                  eq(
                    financeSettlementItemSends.transactionId,
                    financeTransactions.id,
                  ),
                ),
            ),
          ),
        )
        .for("update");
      if (rows.length !== wanted.length) return "refused" as const;
      try {
        await tx.insert(financeSettlementItemSends).values(
          wanted.map((transactionId) => ({
            itemId: id,
            transactionId,
            userId: ctx.ownerId,
          })),
        );
      } catch (error) {
        if (isUniqueViolation(error)) return "refused" as const;
        throw error;
      }
    }
    await tx
      .update(financeSettlementItems)
      .set({ sentAt: new Date(), updatedAt: new Date() })
      .where(eq(financeSettlementItems.id, id));
    return "marked" as const;
  });
  if (outcome === "refused") {
    return {
      ok: false,
      error:
        "Those payments can't be linked. Each must be money out of the account the money was set aside in, made after it was set aside, not ignored, not a balance adjustment, and not already used for another line or send.",
    };
  }
  if (outcome === "marked") {
    await audit(
      ctx.user.id,
      ctx.ownerId,
      "finance.settlement.item.sent",
      "finance_settlement_item",
      id,
      { linked: wanted.length },
    );
  }
  return done();
}

/** Takes "sent" back: the line is set aside again and its links are dropped. */
export async function unmarkSettlementItemSent(
  id: string,
): Promise<ActionResult> {
  const ctx = await authorize("finance.settlement.item.undo");
  if (!ctx) return { ok: false, error: ACCESS_DENIED_ERROR };
  const line = await loadItem(ctx.ownerId, id);
  if (!line) return { ok: false, error: "That item no longer exists." };
  await db.transaction(async (tx) => {
    await tx
      .delete(financeSettlementItemSends)
      .where(eq(financeSettlementItemSends.itemId, id));
    await tx
      .update(financeSettlementItems)
      .set({ sentAt: null, updatedAt: new Date() })
      .where(eq(financeSettlementItems.id, id));
  });
  await audit(
    ctx.user.id,
    ctx.ownerId,
    "finance.settlement.item.unsent",
    "finance_settlement_item",
    id,
  );
  return done();
}

/** "Paid 2, marked 1 done", or the half that happened. */
function settledSummary(paid: number, marked: number): string {
  return [
    paid > 0 ? `Paid ${paid}` : null,
    marked > 0 ? `${paid > 0 ? "marked" : "Marked"} ${marked} done` : null,
  ]
    .filter(Boolean)
    .join(", ");
}

async function nameOf(id: string): Promise<string | null> {
  const ctx = await authorize("finance.settlement.item.pay");
  if (!ctx) return null;
  return (await loadItem(ctx.ownerId, id))?.name ?? null;
}

/**
 * Takes a payment back, and the item is pending again. A payment the tick
 * recorded is deleted, which restores the balances. A payment the tick was
 * matched to (the bank's alert) is unlinked and returned to review as an
 * uncategorised ordinary payment instead, so the real transaction stays.
 */
export async function undoSettlementItem(id: string): Promise<ActionResult> {
  const ctx = await authorize("finance.settlement.item.undo");
  if (!ctx) return { ok: false, error: ACCESS_DENIED_ERROR };

  const existing = await loadItem(ctx.ownerId, id);
  if (!existing) return { ok: false, error: "That item no longer exists." };
  if (existing.doneAt) {
    await db
      .update(financeSettlementItems)
      // The date stays for the next tick. "Done without a payment" is the
      // only thing that ever turns recording off (the sheet saves the line
      // with it off, then ticks it), so undoing it turns recording back on:
      // the next tick records a payment, or links the bank's alert.
      .set({
        doneAt: null,
        payAt: existing.doneAt,
        recordTransaction: true,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(financeSettlementItems.id, id),
          eq(financeSettlementItems.userId, ctx.ownerId),
        ),
      );
    await audit(
      ctx.user.id,
      ctx.ownerId,
      "finance.settlement.item.undone",
      "finance_settlement_item",
      id,
    );
    return done();
  }
  if (!existing.transactionId) return done();
  if (existing.sentAt) {
    return {
      ok: false,
      error: "Mark it as not sent first, then undo the set-aside.",
    };
  }

  // Which way to undo depends on what the payment is NOW, so it is decided
  // under the same locks a merge takes: the payer's advisory lock first, then
  // the line and its row. A tick's own row is deleted with its balances
  // restored; a row the bank's alert made (matched, or merged into since the
  // page was read) is unlinked and returned to review, never deleted.
  let transactionId = existing.transactionId;
  let billIds: string[] = [];
  const outcome = await db.transaction(async (tx) => {
    if (existing.accountId) {
      await lockPayments(tx, ctx.ownerId, existing.accountId);
    }
    const [item] = await tx
      .select()
      .from(financeSettlementItems)
      .where(eq(financeSettlementItems.id, id))
      .for("update");
    if (!item?.transactionId) return "none" as const;
    if (item.sentAt) return "sent" as const;
    transactionId = item.transactionId;
    const [row] = await tx
      .select()
      .from(financeTransactions)
      .where(
        and(
          eq(financeTransactions.id, transactionId),
          eq(financeTransactions.userId, ctx.ownerId),
        ),
      )
      .for("update");
    const bankRow = item.matchedAt !== null || row?.emailImportId != null;
    if (bankRow) {
      await tx
        .update(financeSettlementItems)
        .set({
          transactionId: null,
          matchedAt: null,
          // The date stays for the next tick.
          payAt: row?.occurredAt ?? item.payAt,
          updatedAt: new Date(),
        })
        .where(eq(financeSettlementItems.id, id));
      if (!row) return "unlinked" as const;
      await postToBalance(tx, ctx.ownerId, row, -1);
      await settleChecks(tx, ctx.ownerId, row, null);
      await tx
        .update(financeTransactions)
        .set({
          type: "transaction",
          settledAccountId: null,
          categoryId: null,
          status: "needs_review",
          ...PERSONAL,
          updatedAt: new Date(),
        })
        .where(eq(financeTransactions.id, transactionId));
      await reopenPairedCredits(tx, ctx.ownerId, transactionId);
      return "unlinked" as const;
    }
    billIds = (
      await tx
        .select({ id: financeAttachments.id })
        .from(financeAttachments)
        .where(
          and(
            eq(financeAttachments.transactionId, transactionId),
            eq(financeAttachments.userId, ctx.ownerId),
          ),
        )
    ).map((bill) => bill.id);
    const [deleted] = await tx
      .delete(financeTransactions)
      .where(
        and(
          eq(financeTransactions.id, transactionId),
          eq(financeTransactions.userId, ctx.ownerId),
        ),
      )
      .returning();
    // The foreign key clears the item's link as the row goes.
    if (deleted) {
      await postToBalance(tx, ctx.ownerId, deleted, -1);
      await settleChecks(tx, ctx.ownerId, deleted, null);
      // The date stays for the next tick.
      await tx
        .update(financeSettlementItems)
        .set({ payAt: deleted.occurredAt, updatedAt: new Date() })
        .where(eq(financeSettlementItems.id, id));
      await reopenPairedCredits(tx, ctx.ownerId, transactionId);
    }
    return "deleted" as const;
  });
  if (outcome === "none") return done();
  if (outcome === "sent") {
    return {
      ok: false,
      error: "Mark it as not sent first, then undo the set-aside.",
    };
  }
  if (outcome === "unlinked") {
    await audit(
      ctx.user.id,
      ctx.ownerId,
      "finance.settlement.item.unmatched",
      "finance_settlement_item",
      id,
      { transactionId },
    );
    return done();
  }
  await deleteBills(ctx.ownerId, billIds);
  await audit(
    ctx.user.id,
    ctx.ownerId,
    "finance.transaction.deleted",
    "finance_transaction",
    transactionId,
  );
  return done();
}

/** How many lines one bulk action takes. */
const BULK_MAX = 200;

/**
 * Bulk "Remove" and "Undo" on the sheet: each line in turn, as its own button
 * would. Like "Pay all", it stops at the first line that fails, so what was
 * done stays done and the error names the line.
 */
async function eachItem(
  ids: string[],
  run: (id: string) => Promise<ActionResult>,
  verb: string,
): Promise<ActionResult<{ count: number }>> {
  const wanted = [...new Set(ids)];
  if (wanted.length === 0 || wanted.length > BULK_MAX) {
    return { ok: false, error: `Choose between 1 and ${BULK_MAX} lines.` };
  }
  let count = 0;
  for (const id of wanted) {
    const result = await run(id);
    if (!result.ok) {
      const name = await nameOf(id);
      const before = count > 0 ? `${verb} ${count}, then stopped. ` : "";
      return {
        ok: false,
        error: `${before}${name ? `${name}: ` : ""}${result.error}`,
      };
    }
    count += 1;
  }
  return { ok: true, data: { count } };
}

export async function deleteSettlementItems(
  ids: string[],
): Promise<ActionResult<{ count: number }>> {
  return eachItem(ids, deleteSettlementItem, "Removed");
}

export async function undoSettlementItems(
  ids: string[],
): Promise<ActionResult<{ count: number }>> {
  return eachItem(ids, undoSettlementItem, "Undid");
}

export type AlertChoice = {
  id: string;
  description: string;
  counterparty: string | null;
  reference: string | null;
  /** Wall-clock `YYYY-MM-DDTHH:mm`. */
  occurredAt: string;
  /** Minor units, as every amount on the screen. */
  amount: number;
  /** The alert's amount less the line's, minor units. */
  difference: number;
  /** An alert the importer set aside is still a real payment. */
  ignored: boolean;
};

const choiceOf = (c: AlertCandidate): AlertChoice => ({
  id: c.id,
  description: c.description,
  counterparty: c.counterparty,
  reference: c.reference,
  occurredAt: toWallClock(c.occurredAt),
  amount: c.amount,
  difference: c.difference,
  ignored: c.status === "ignored",
});

/**
 * The imported payments a ticked line that no alert has matched could be:
 * same account, within a week, ignored ones included, nearest amount first.
 */
export async function findBankAlerts(
  itemId: string,
): Promise<ActionResult<{ candidates: AlertChoice[] }>> {
  const ctx = await authorize("finance.settlement.item.pay");
  if (!ctx) return { ok: false, error: ACCESS_DENIED_ERROR };
  const found = await findAlertCandidates(db, ctx.ownerId, itemId);
  return { ok: true, data: { candidates: found.map(choiceOf) } };
}

/**
 * Links a ticked line to the bank alert a person picked: the payment takes
 * the alert's time, amount and reference and the line becomes matched.
 */
export async function linkBankAlert(
  itemId: string,
  transactionId: string,
): Promise<ActionResult> {
  const ctx = await authorize("finance.settlement.item.pay");
  if (!ctx) return { ok: false, error: ACCESS_DENIED_ERROR };
  const found = await findAlertCandidates(db, ctx.ownerId, itemId);
  if (!found.some((c) => c.id === transactionId)) {
    return {
      ok: false,
      error: "That alert is not one this line can be matched to any more.",
    };
  }
  const folded = await db.transaction((tx) =>
    foldAlertIntoTick(tx, ctx.ownerId, itemId, transactionId, new Date()),
  );
  if (!folded) {
    return {
      ok: false,
      error: "That line was matched already, or the alert was taken.",
    };
  }
  await audit(
    ctx.user.id,
    ctx.ownerId,
    "finance.settlement.item.alert_linked",
    "finance_settlement_item",
    itemId,
    { transactionId: folded.ticked, alertTransactionId: folded.alert },
  );
  return done();
}
