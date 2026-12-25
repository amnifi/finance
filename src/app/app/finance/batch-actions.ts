"use server";

import { and, eq, gte, inArray, lt, ne, or } from "drizzle-orm";
import { ACCESS_DENIED_ERROR } from "@/lib/app-access";
import { db } from "@/lib/db";
import {
  financeAccounts,
  financeAttachments,
  financeCategories,
  financeTransactionDirectionEnum,
  financeTransactions,
  financeTransactionTypeEnum,
} from "@/lib/db/schema/finance";
import { audit, authorize, done } from "@/lib/finance/action-context";
import { deleteBills } from "@/lib/finance/attachments";
import { settleChecks } from "@/lib/finance/balance-check";
import { type BatchRow, sameCharge } from "@/lib/finance/batch";
import { BASE_CURRENCY } from "@/lib/finance/currencies";
import { type LedgerAmount, ledgerConverter } from "@/lib/finance/fx";
import {
  type NewTransaction,
  postToBalance,
  recordTransactions,
} from "@/lib/finance/ledger";
import {
  FINANCE_TIME_ZONE,
  financeDayKey,
  formatMoney,
  validateCounterpart,
} from "@/lib/finance/model";
import { learnRules, suggestMany } from "@/lib/finance/rules";
import { PERSONAL, type ScopeChoice } from "@/lib/finance/scope";
import {
  loadScopeContext,
  sharingFor,
  sharingOrAnswer,
} from "@/lib/finance/scope-store";
import { newFinanceTransactionId } from "@/lib/ids";
import { wallClockToUtc } from "@/lib/wall-clock";

const NAME_MAX = 80;
const NOTES_MAX = 500;
const BATCH_MAX = 500;
const DAY_MS = 86_400_000;

export type SheetResult =
  | { ok: true; created: number; updated: number; deleted: number }
  | {
      ok: false;
      error: string;
      /** Problems by the sheet's row key; the sheet marks those rows. */
      rowErrors?: Record<number, string>;
      /**
       * New rows that look already recorded, by row key, with what they
       * match. Saving again with `allowDuplicates` records them anyway.
       */
      duplicates?: Record<number, string>;
    };

/** One row of the sheet to write: `id` is set when it edits a saved one. */
export type SheetChange = { key: number; id?: string; row: BatchRow };

function rowError(row: BatchRow): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(row.date)) return "Enter a date.";
  const description = row.description.trim();
  if (!description) return "Enter a description.";
  if (description.length > NAME_MAX) {
    return `Keep the description to ${NAME_MAX} characters.`;
  }
  if (!financeTransactionTypeEnum.enumValues.includes(row.type)) {
    return "Choose out, in, transfer or card bill.";
  }
  if (!financeTransactionDirectionEnum.enumValues.includes(row.direction)) {
    return "Choose money in or money out.";
  }
  if (row.type !== "transaction" && !row.settledAccountId) {
    return row.type === "bill_settlement"
      ? "Choose the card being paid."
      : "Choose the account the money moved to.";
  }
  if (!Number.isSafeInteger(row.amount) || row.amount <= 0) {
    return "Enter an amount more than zero.";
  }
  if (!row.accountId) return "Choose an account.";
  if ((row.counterparty?.trim().length ?? 0) > NAME_MAX) {
    return `Keep the payee to ${NAME_MAX} characters.`;
  }
  if ((row.notes?.trim().length ?? 0) > NOTES_MAX) {
    return `Keep notes to ${NOTES_MAX} characters.`;
  }
  if (!/^[A-Z]{3}$/.test(row.currency)) return "Choose a currency.";
  return null;
}

/** Noon on the day: the sheet records dates, not times. */
function occurredAt(day: string): Date | null {
  return wallClockToUtc(`${day}T12:00`, FINANCE_TIME_ZONE);
}

/** The columns a row of the sheet sets, whether new or edited. */
function sheetValues(
  row: BatchRow,
  currency: string,
  categoryId: string | null,
) {
  const twoLeg = row.type !== "transaction";
  return {
    type: row.type,
    accountId: row.accountId,
    // A settlement or transfer moves money out of the first account into the
    // second, and is neither spending nor income, so it has no category.
    settledAccountId: twoLeg ? row.settledAccountId : null,
    // A transfer can be filed, to tell one kind of move from another; a card
    // bill cannot.
    categoryId: row.type === "bill_settlement" ? null : categoryId,
    direction: twoLeg ? ("debit" as const) : row.direction,
    amount: row.amount,
    currency,
    description: row.description.trim(),
    counterparty: twoLeg ? null : row.counterparty?.trim() || null,
    notes: row.notes?.trim() || null,
  };
}

/**
 * Saves the transactions sheet in one go: new rows are recorded as confirmed
 * manual transactions, edited rows are rewritten, and rows marked for removal
 * are deleted. All or nothing, so one bad row saves none and a half-saved
 * month never has to be picked apart. Every write goes back through the
 * balances, as the transaction form does.
 *
 * New spending rows take the account's default and then the owner's
 * preference; `scope` answers the ones that would still have to be asked,
 * and any left unanswered are refused with the others. An edited row keeps its scope (unless it stops
 * being spending), and its review status.
 *
 * A new row is held back as a likely duplicate when the same account already
 * has a transaction for the same amount and direction within a day of it,
 * which is what an email-imported alert for the same payment looks like.
 */
export async function saveTransactionSheet(
  changes: SheetChange[],
  deletedIds: string[],
  allowDuplicates = false,
  scope?: ScopeChoice | null,
): Promise<SheetResult> {
  const ctx = await authorize("finance.transaction.sheet");
  if (!ctx) return { ok: false, error: ACCESS_DENIED_ERROR };

  const deleting = [...new Set(deletedIds)];
  if (changes.length === 0 && deleting.length === 0) {
    return { ok: false, error: "Nothing to save." };
  }
  if (changes.length + deleting.length > BATCH_MAX) {
    return {
      ok: false,
      error: `Save up to ${BATCH_MAX} rows at a time.`,
    };
  }

  const rowErrors: Record<number, string> = {};
  const instants = new Map<number, Date>();
  for (const { key, id, row } of changes) {
    const error = rowError(row);
    const at = error ? null : occurredAt(row.date);
    if (error || !at) rowErrors[key] = error ?? "Enter a real date.";
    else instants.set(key, at);
    if (id && deleting.includes(id)) {
      rowErrors[key] = "This row is being removed.";
    }
  }

  const rows = changes.map((c) => c.row);
  const accountIds = [
    ...new Set(
      rows
        .flatMap((r) => [r.accountId, r.settledAccountId])
        .filter((id): id is string => !!id),
    ),
  ];
  const categoryIds = [
    ...new Set(
      rows.map((r) => r.categoryId).filter((id): id is string => !!id),
    ),
  ];
  const editIds = changes.flatMap((c) => (c.id ? [c.id] : []));
  const [accounts, categories, editing, scopeContext] = await Promise.all([
    accountIds.length > 0
      ? db
          .select({
            id: financeAccounts.id,
            type: financeAccounts.type,
            currency: financeAccounts.currency,
          })
          .from(financeAccounts)
          .where(
            and(
              inArray(financeAccounts.id, accountIds),
              eq(financeAccounts.userId, ctx.ownerId),
            ),
          )
      : [],
    categoryIds.length > 0
      ? db
          .select({ id: financeCategories.id })
          .from(financeCategories)
          .where(
            and(
              inArray(financeCategories.id, categoryIds),
              eq(financeCategories.userId, ctx.ownerId),
            ),
          )
      : [],
    editIds.length > 0
      ? db
          .select({
            id: financeTransactions.id,
            amount: financeTransactions.amount,
            occurredAt: financeTransactions.occurredAt,
            originalAmount: financeTransactions.originalAmount,
            originalCurrency: financeTransactions.originalCurrency,
            exchangeRate: financeTransactions.exchangeRate,
            exchangeRateDate: financeTransactions.exchangeRateDate,
          })
          .from(financeTransactions)
          .where(
            and(
              inArray(financeTransactions.id, editIds),
              eq(financeTransactions.userId, ctx.ownerId),
            ),
          )
      : [],
    loadScopeContext(db, ctx.ownerId, accountIds),
  ]);
  for (const { key, id, row } of changes) {
    if (rowErrors[key]) continue;
    const from = accounts.find((a) => a.id === row.accountId);
    const to = accounts.find((a) => a.id === row.settledAccountId);
    if (id && !editing.some((e) => e.id === id)) {
      rowErrors[key] = "This transaction no longer exists.";
    } else if (!from || (row.settledAccountId && !to)) {
      rowErrors[key] = "That account no longer exists.";
    } else if (row.type !== "transaction" && to) {
      const invalid = validateCounterpart(row.type, from, to);
      if (invalid) rowErrors[key] = invalid;
    } else if (
      row.categoryId &&
      !categories.some((c) => c.id === row.categoryId)
    ) {
      rowErrors[key] = "That category no longer exists.";
    } else if (!id) {
      const decided = sharingOrAnswer(scopeContext, row, scope);
      if (!decided.ok) rowErrors[key] = decided.error;
    }
    // Checked apart from the chain above: a transfer row takes the
    // counterpart branch, yet still carries a categoryId, which must be the
    // owner's own.
    if (
      !rowErrors[key] &&
      row.categoryId &&
      !categories.some((c) => c.id === row.categoryId)
    ) {
      rowErrors[key] = "That category no longer exists.";
    }
  }

  // The ledger is in rupees: a row typed in another currency is converted at
  // the rate for its day. An edit that leaves the amount, currency and day
  // alone keeps the rate it was saved at rather than drifting with a new one.
  const convert = ledgerConverter();
  const ledger = new Map<number, LedgerAmount>();
  await Promise.all(
    changes.map(async ({ key, id, row }) => {
      if (rowErrors[key]) return;
      const before = id ? editing.find((e) => e.id === id) : undefined;
      if (
        before?.originalCurrency &&
        before.originalCurrency === row.currency &&
        before.originalAmount === row.amount &&
        financeDayKey(before.occurredAt) === row.date
      ) {
        ledger.set(key, {
          amount: before.amount,
          originalAmount: before.originalAmount,
          originalCurrency: before.originalCurrency,
          exchangeRate: before.exchangeRate,
          exchangeRateDate: before.exchangeRateDate,
        });
        return;
      }
      const result = await convert(
        row.currency || BASE_CURRENCY,
        row.amount,
        row.date,
      );
      if (typeof result === "string") rowErrors[key] = result;
      else ledger.set(key, result);
    }),
  );

  const errorCount = Object.keys(rowErrors).length;
  if (errorCount > 0) {
    return {
      ok: false,
      error: `Fix ${errorCount} ${errorCount === 1 ? "row" : "rows"} before saving.`,
      rowErrors,
    };
  }

  // From here on a row's amount is what the ledger holds: rupees.
  const booked = changes.map((c) => ({
    ...c,
    row: { ...c.row, amount: (ledger.get(c.key) as LedgerAmount).amount },
  }));
  const created = booked.filter((c) => !c.id);
  const updated = booked.filter(
    (c): c is SheetChange & { id: string } => !!c.id,
  );

  if (!allowDuplicates && created.length > 0) {
    const typed = new Map(changes.map((c) => [c.key, c.row]));
    const duplicates = await findDuplicates(
      ctx.ownerId,
      created,
      created.map((c) => instants.get(c.key) as Date),
      created.map((c) => typed.get(c.key) as BatchRow),
    );
    const count = Object.keys(duplicates).length;
    if (count > 0) {
      return {
        ok: false,
        error: `${count} ${count === 1 ? "row looks" : "rows look"} already recorded. Remove ${count === 1 ? "it" : "them"}, or save anyway.`,
        duplicates,
      };
    }
  }

  // New rows left uncategorised are filed the way their merchant was before;
  // rows filed here teach the next import. An edited row keeps exactly what
  // the sheet says, so clearing a category sticks.
  const typeOf = (id: string) =>
    accounts.find((a) => a.id === id)?.type ?? null;
  const currencyOf = (id: string) =>
    accounts.find((a) => a.id === id)?.currency ?? "INR";
  const unfiled = created.filter(
    ({ row }) => row.type === "transaction" && !row.categoryId,
  );
  const suggested = await suggestMany(
    ctx.ownerId,
    unfiled.map(({ row }) => ({
      counterparty: row.counterparty?.trim() || null,
      description: row.description.trim(),
      direction: row.direction,
      accountType: typeOf(row.accountId),
    })),
  );
  const filedAt = new Map(
    [...suggested].map(([i, categoryId]) => [unfiled[i].key, categoryId]),
  );

  const inserts: NewTransaction[] = created.map(({ key, row }) => ({
    id: newFinanceTransactionId(),
    userId: ctx.ownerId,
    ...sheetValues(
      row,
      currencyOf(row.accountId),
      row.categoryId ?? filedAt.get(key) ?? null,
    ),
    ...ledger.get(key),
    occurredAt: instants.get(key) as Date,
    status: "confirmed",
    source: "manual",
  }));

  // The stored bill files go once the rows they belong to are gone.
  const bills =
    deleting.length > 0
      ? await db
          .select({ id: financeAttachments.id })
          .from(financeAttachments)
          .where(
            and(
              inArray(financeAttachments.transactionId, deleting),
              eq(financeAttachments.userId, ctx.ownerId),
            ),
          )
      : [];

  const t = financeTransactions;
  const deleted = await db.transaction(async (tx) => {
    const removed =
      deleting.length > 0
        ? await tx
            .delete(t)
            .where(and(inArray(t.id, deleting), eq(t.userId, ctx.ownerId)))
            .returning()
        : [];
    for (const row of removed) {
      await postToBalance(tx, ctx.ownerId, row, -1);
      await settleChecks(tx, ctx.ownerId, row, null);
    }

    for (const { key, id, row } of updated) {
      const [existing] = await tx
        .select()
        .from(t)
        .where(and(eq(t.id, id), eq(t.userId, ctx.ownerId)))
        .for("update");
      // A member's spend awaiting approval is corrected on the Family page.
      if (!existing || existing.status === "awaiting_approval") continue;
      const kept = sharingFor(
        scopeContext,
        { ...row, balanceCheck: existing.balanceCheck },
        null,
        existing.status === "confirmed" ? existing : null,
      );
      const values = {
        ...sheetValues(row, currencyOf(row.accountId), row.categoryId),
        // Only a confirmed row is shared; one awaiting review stays private.
        ...(existing.status === "confirmed" && kept.ok
          ? kept.sharing
          : PERSONAL),
        // The sheet shows only the day: an unchanged day keeps its time.
        occurredAt:
          financeDayKey(existing.occurredAt) === row.date
            ? existing.occurredAt
            : (instants.get(key) as Date),
        // A payment method spends from one account, so it goes with it.
        instrumentId:
          existing.accountId === row.accountId ? existing.instrumentId : null,
      };
      await postToBalance(tx, ctx.ownerId, existing, -1);
      await tx
        .update(t)
        .set({
          ...values,
          ...ledger.get(key),
          updatedAt: new Date(),
        })
        .where(and(eq(t.id, id), eq(t.userId, ctx.ownerId)));
      // Its review status is left alone: confirming stays a separate step.
      const saved = { ...existing, ...values, ...ledger.get(key) };
      await postToBalance(tx, ctx.ownerId, saved, 1);
      await settleChecks(tx, ctx.ownerId, existing, saved);
    }

    // Bound here, in the transaction that writes the rows, to the family the
    // owner is in as they commit.
    const fresh = await loadScopeContext(tx, ctx.ownerId, accountIds);
    await recordTransactions(
      tx,
      inserts.map((row) => {
        const decided = sharingOrAnswer(
          fresh,
          {
            accountId: row.accountId ?? null,
            type: row.type ?? "transaction",
            direction: row.direction,
          },
          scope,
        );
        return { ...row, ...(decided.ok ? decided.sharing : PERSONAL) };
      }),
    );
    return removed.length;
  });
  await deleteBills(
    ctx.ownerId,
    bills.map((bill) => bill.id),
  );
  await learnRules(
    ctx.ownerId,
    rows
      .filter((row) => row.type === "transaction" && row.categoryId)
      .map((row) => ({
        counterparty: row.counterparty?.trim() || null,
        description: row.description.trim(),
        categoryId: row.categoryId,
      })),
  );

  await Promise.all([
    ...inserts.map((row) =>
      audit(
        ctx.user.id,
        ctx.ownerId,
        "finance.transaction.created",
        "finance_transaction",
        row.id,
      ),
    ),
    ...updated.map(({ id }) =>
      audit(
        ctx.user.id,
        ctx.ownerId,
        "finance.transaction.updated",
        "finance_transaction",
        id,
      ),
    ),
    ...deleting.map((id) =>
      audit(
        ctx.user.id,
        ctx.ownerId,
        "finance.transaction.deleted",
        "finance_transaction",
        id,
      ),
    ),
  ]);
  done();
  return {
    ok: true,
    created: inserts.length,
    updated: updated.length,
    deleted,
  };
}

/**
 * `changes` are in rupees; `entered` are the same rows as typed, so a row in
 * another currency also finds an email import of it that is still in that
 * currency, waiting for review.
 */
async function findDuplicates(
  ownerId: string,
  changes: SheetChange[],
  instants: Date[],
  entered: BatchRow[],
): Promise<Record<number, string>> {
  const rows = changes.map((c) => c.row);
  const foreign = entered.filter((r) => r.currency !== BASE_CURRENCY);
  const times = instants.map((d) => d.getTime());
  const t = financeTransactions;
  const existing = await db
    .select({
      accountId: t.accountId,
      direction: t.direction,
      amount: t.amount,
      currency: t.currency,
      originalAmount: t.originalAmount,
      originalCurrency: t.originalCurrency,
      occurredAt: t.occurredAt,
      description: t.description,
    })
    .from(t)
    .where(
      and(
        eq(t.userId, ownerId),
        ne(t.status, "ignored"),
        inArray(t.accountId, [...new Set(rows.map((r) => r.accountId))]),
        or(
          inArray(t.amount, [
            ...new Set([
              ...rows.map((r) => r.amount),
              ...foreign.map((r) => r.amount),
            ]),
          ]),
          foreign.length > 0
            ? inArray(t.originalAmount, [
                ...new Set(foreign.map((r) => r.amount)),
              ])
            : undefined,
        ),
        gte(t.occurredAt, new Date(Math.min(...times) - 2 * DAY_MS)),
        lt(t.occurredAt, new Date(Math.max(...times) + 2 * DAY_MS)),
      ),
    );

  const duplicates: Record<number, string> = {};
  rows.forEach((row, index) => {
    const day = Date.parse(row.date);
    const match = existing.find(
      (e) =>
        e.accountId === row.accountId &&
        e.direction === row.direction &&
        sameCharge(e, row.amount, entered[index]) &&
        Math.abs(Date.parse(financeDayKey(e.occurredAt)) - day) <= DAY_MS,
    );
    if (match) {
      duplicates[changes[index].key] =
        `Matches “${match.description}”, ${formatMoney(match.amount, match.currency)} on ${financeDayKey(match.occurredAt)}.`;
    }
  });
  return duplicates;
}
