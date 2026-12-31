"use server";

import { and, eq, inArray } from "drizzle-orm";
import type { ActionResult } from "@/lib/actions";
import { ACCESS_DENIED_ERROR } from "@/lib/app-access";
import { db } from "@/lib/db";
import {
  financeAttachments as bills,
  type FinanceTransaction,
  financeSettlementItems as items,
  financeSettlementItemSends as sends,
  financeTransactions as t,
} from "@/lib/db/schema/finance";
import { audit, authorize, done } from "@/lib/finance/action-context";
import { loadCycles } from "@/lib/finance/analytics";
import { settleChecks } from "@/lib/finance/balance-check";
import { categoryPath } from "@/lib/finance/categories";
import { fromWallClock, monthLabel } from "@/lib/finance/cycle";
import { postToBalance } from "@/lib/finance/ledger";
import {
  amountInputValue,
  parseAmount,
  toWallClock,
} from "@/lib/finance/model";
import {
  listTransactions,
  loadCategories,
  loadFinance,
} from "@/lib/finance/queries";
import { PERSONAL } from "@/lib/finance/scope";
import {
  convertToPlan,
  lockPayments,
  pairCardCredits,
  reopenPairedCredits,
} from "@/lib/finance/settlement-link";
import { parseAmountFilter } from "@/lib/finance/sheet-query";
import {
  browseFilters,
  transactionQuery,
} from "@/lib/finance/transaction-query";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
const stale =
  "This line is no longer waiting for a payment. Refresh the settlement.";
async function waiting(
  reader: Tx | typeof db,
  ownerId: string,
  id: string,
  lock = false,
) {
  const query = reader
    .select({ line: items, payment: t })
    .from(items)
    .innerJoin(t, eq(items.transactionId, t.id))
    .where(
      and(eq(items.userId, ownerId), eq(items.id, id), eq(t.userId, ownerId)),
    );
  const [found] = await (lock ? query.for("update") : query);
  if (!found || found.line.matchedAt || found.line.sentAt) return null;
  const p = found.payment;
  if (
    !p.accountId ||
    p.status !== "confirmed" ||
    p.source !== "manual" ||
    p.emailImportId ||
    p.balanceCheck ||
    p.direction !== "debit"
  )
    return null;
  return found;
}

type WaitingPayment = NonNullable<Awaited<ReturnType<typeof waiting>>>;

// Use the same bill defaults for the form and for tool calls that omit fields.
function billDefaults({ line, payment }: WaitingPayment) {
  return {
    amount: line.amount ?? payment.amount,
    at: toWallClock(payment.occurredAt),
    description: line.name,
    payee: payment.counterparty || line.name,
    reference: payment.reference,
    notes: line.notes ?? payment.notes,
  };
}

async function linked(reader: Tx | typeof db, ids: string[]) {
  if (!ids.length) return new Set<string>();
  const [paid, sent] = await Promise.all([
    reader
      .select({ id: items.transactionId })
      .from(items)
      .where(inArray(items.transactionId, ids)),
    reader
      .select({ id: sends.transactionId })
      .from(sends)
      .where(inArray(sends.transactionId, ids)),
  ]);
  return new Set([...paid, ...sent].map((r) => r.id));
}

function unavailable(
  p: FinanceTransaction,
  r: FinanceTransaction,
  used: Set<string | null>,
) {
  if (r.id === p.id) return "Current settlement payment";
  if (r.mergedInto || used.has(r.id)) return "Already linked";
  if (r.balanceCheck) return "Balance adjustment";
  if (r.spentByUserId || r.status === "awaiting_approval")
    return "Family member payment";
  if (r.direction !== "debit") return "Money in";
  if (r.accountId !== p.accountId) return "Different paying account";
  if (r.currency !== p.currency) return "Different currency";
  if (
    r.type !== "transaction" &&
    (r.type !== p.type || r.settledAccountId !== p.settledAccountId)
  )
    return "Different destination";
  if (r.scope === "family" && r.sharedFamilyId !== p.sharedFamilyId)
    return "Different sharing settings";
  return null;
}

type Option = { id: string; name: string };
export type BrowserData = {
  accounts: Option[];
  categories: Option[];
  cycles: Option[];
  payment: {
    id: string;
    accountId: string;
    amount: number;
    currency: string;
    at: string;
    description: string;
    payee: string | null;
    reference: string | null;
    notes: string | null;
    account: string;
    plan: string;
    scope: FinanceTransaction["scope"];
  };
  more: boolean;
  rows: {
    id: string;
    amount: number;
    currency: string;
    at: string;
    description: string;
    payee: string | null;
    reference: string | null;
    account: string;
    accountId: string | null;
    destination: string;
    destinationId: string | null;
    categoryId: string | null;
    category: string;
    status: string;
    source: string;
    direction: string;
    type: string;
    reason: string | null;
  }[];
};

export async function browseSettlementTransactions(
  id: string,
  input: Record<string, string>,
  offset = 0,
  limit = 20,
): Promise<ActionResult<BrowserData>> {
  const ctx = await authorize("finance.settlement.item.pay");
  if (!ctx) return { ok: false, error: ACCESS_DENIED_ERROR };
  const { ownerId } = ctx;
  const parsed = browseFilters.safeParse(input);
  if (
    !parsed.success ||
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 20
  )
    return { ok: false, error: "Check the transaction filters." };
  if (parsed.data.amount && !parseAmountFilter(parsed.data.amount))
    return { ok: false, error: "Enter an amount or range, such as 100-500." };
  const current = await waiting(db, ownerId, id);
  if (!current) return { ok: false, error: stale };
  const p = current.payment;
  const [data, categories, cycles] = await Promise.all([
    loadFinance(ownerId),
    loadCategories(ownerId),
    loadCycles(ownerId),
  ]);
  // Omitted filters use the bill. Explicit empty strings keep cleared fields clear.
  const accountFilter = parsed.data.account ?? p.accountId ?? "";
  const amount =
    parsed.data.amount ?? amountInputValue(current.line.amount ?? p.amount);
  const { filters, order } = await transactionQuery(
    ownerId,
    { sort: "date", ...parsed.data, account: accountFilter, amount },
    data,
    categories,
    cycles,
  );
  const rows = await listTransactions(
    ownerId,
    {
      ...filters,
      includeIgnored: true,
      paymentOnly: true,
      excludeTransactionId: filters.accountId && amount ? p.id : undefined,
    },
    { limit: limit + 1, offset },
    order,
  );
  const used = await linked(
    db,
    rows.map((r) => r.transaction.id),
  );
  const account = (id: string | null) =>
    data.accounts.find((a) => a.id === id)?.name ?? "";
  const category = (id: string | null) =>
    id ? categoryPath(categories, id).join(" / ") : "";
  return {
    ok: true,
    data: {
      accounts: data.accounts.map(({ id, name }) => ({ id, name })),
      categories: categories.map(({ id }) => ({ id, name: category(id) })),
      cycles: cycles.map((c) => ({ id: c.month, name: monthLabel(c.month) })),
      payment: {
        id: p.id,
        accountId: p.accountId ?? "",
        ...billDefaults(current),
        currency: p.currency,
        account: account(p.accountId),
        scope: p.scope,
        plan:
          account(p.settledAccountId) ||
          category(p.categoryId) ||
          p.description,
      },
      more: rows.length > limit,
      rows: rows.slice(0, limit).map(({ transaction: r }) => ({
        id: r.id,
        amount: r.amount,
        currency: r.currency,
        at: toWallClock(r.occurredAt),
        description: r.description,
        payee: r.counterparty,
        reference: r.reference,
        account: account(r.accountId),
        accountId: r.accountId,
        destinationId: r.settledAccountId,
        categoryId: r.categoryId,
        destination: account(r.settledAccountId),
        category: category(r.categoryId),
        status: r.status,
        source: r.source,
        direction: r.direction,
        type: r.type,
        reason: unavailable(p, r, used),
      })),
    },
  };
}

export async function mapSettlementTransaction(
  form: FormData,
): Promise<ActionResult<{ transactionId: string }>> {
  const ctx = await authorize("finance.settlement.item.pay");
  if (!ctx) return { ok: false, error: ACCESS_DENIED_ERROR };
  const { ownerId } = ctx;
  const value = (key: string) => String(form.get(key) ?? "").trim();
  const id = value("id"),
    selected = value("transactionId");
  // A malformed link request must never fall through to manual creation.
  if (form.has("transactionId") && !selected)
    return { ok: false, error: "Select a transaction to link." };
  const current = await waiting(db, ownerId, id);
  if (!current?.payment.accountId || current.payment.id !== value("paymentId"))
    return { ok: false, error: stale };
  const accountId = current.payment.accountId;
  const manual = (fresh: WaitingPayment) => {
    const defaults = billDefaults(fresh);
    const description = form.has("description")
      ? value("description")
      : defaults.description;
    const counterparty = form.has("payee")
      ? value("payee") || null
      : defaults.payee;
    const reference = form.has("reference")
      ? value("reference") || null
      : defaults.reference;
    const notes = form.has("notes") ? value("notes") || null : defaults.notes;
    const amount = form.has("amount")
      ? parseAmount(value("amount"))
      : defaults.amount;
    const occurredAt =
      !form.has("at") || value("at") === defaults.at
        ? fresh.payment.occurredAt
        : fromWallClock(value("at"));
    if (
      !amount ||
      amount < 0 ||
      !occurredAt ||
      !description ||
      description.length > 80 ||
      (counterparty?.length ?? 0) > 80 ||
      (reference?.length ?? 0) > 80 ||
      (notes?.length ?? 0) > 500
    )
      return null;
    return { amount, occurredAt, description, counterparty, reference, notes };
  };
  const outcome = await db
    .transaction(async (tx) => {
      await lockPayments(tx, ownerId, accountId);
      const fresh = await waiting(tx, ownerId, id, true);
      if (
        !fresh ||
        fresh.payment.id !== current.payment.id ||
        fresh.payment.accountId !== accountId
      )
        return { error: stale };
      const p = fresh.payment;
      let payment: FinanceTransaction;
      if (!selected) {
        const details = manual(fresh);
        if (!details)
          return {
            error:
              "Enter a positive amount, date, time and description. Use up to two decimal places.",
          };
        if (p.originalCurrency && p.amount !== details.amount)
          return {
            error: "Edit the converted amount on the settlement first.",
          };
        await postToBalance(tx, ownerId, p, -1);
        [payment] = await tx
          .update(t)
          .set({ ...details, updatedAt: new Date() })
          .where(eq(t.id, p.id))
          .returning();
        await postToBalance(tx, ownerId, payment, 1);
        await settleChecks(tx, ownerId, p, payment);
      } else {
        const [r] = await tx
          .select()
          .from(t)
          .where(and(eq(t.id, selected), eq(t.userId, ownerId)))
          .for("update");
        if (!r || unavailable(p, r, await linked(tx, [selected])))
          return {
            error:
              "That transaction cannot be linked. Refresh the results and select another debit.",
          };
        // Keep the selected transaction's identity, statement links and attachments.
        await postToBalance(tx, ownerId, p, -1);
        await settleChecks(tx, ownerId, p, null);
        await tx
          .update(t)
          .set({
            status: "ignored",
            mergedInto: r.id,
            ...PERSONAL,
            updatedAt: new Date(),
          })
          .where(eq(t.id, p.id));
        await tx
          .update(bills)
          .set({ transactionId: r.id })
          .where(and(eq(bills.userId, ownerId), eq(bills.transactionId, p.id)));
        payment = await convertToPlan(
          tx,
          ownerId,
          r,
          {
            type: p.type,
            targetAccountId: p.settledAccountId,
            categoryId: p.categoryId,
            notes: r.notes ?? p.notes,
          },
          p.scope === "family" && p.sharedFamilyId
            ? { scope: "family", sharedFamilyId: p.sharedFamilyId }
            : PERSONAL,
        );
      }
      await tx
        .update(items)
        .set({
          transactionId: payment.id,
          amount: payment.amount,
          originalAmount: payment.originalAmount,
          originalCurrency: payment.originalCurrency,
          exchangeRate: payment.exchangeRate,
          exchangeRateDate: payment.exchangeRateDate,
          matchedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(items.id, id));
      if (payment.type === "bill_settlement" && payment.settledAccountId) {
        await reopenPairedCredits(tx, ownerId, p.id);
        await pairCardCredits(tx, ownerId, {
          id: payment.id,
          cardId: payment.settledAccountId,
          amount: payment.amount,
          at: payment.occurredAt,
        });
      }
      return { transactionId: payment.id };
    })
    .catch((error) => {
      if ((error.cause?.code ?? error.code) === "23505")
        return {
          transactionId: undefined,
          error:
            "That reference is already recorded. Browse transactions to link it.",
        };
      throw error;
    });
  if (!outcome.transactionId)
    return { ok: false, error: outcome.error ?? stale };
  const { transactionId } = outcome;
  await audit(
    ctx.user.id,
    ownerId,
    selected
      ? "finance.settlement.item.transaction_linked"
      : "finance.settlement.item.transaction_created",
    "finance_settlement_item",
    id,
    { transactionId, paymentId: current.payment.id },
  );
  done();
  return { ok: true, data: { transactionId } };
}
