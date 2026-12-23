"use server";

import {
  and,
  eq,
  inArray,
  isNull,
  ne,
  notInArray,
  or,
  sql,
  TransactionRollbackError,
} from "drizzle-orm";
import type { ActionResult } from "@/lib/actions";
import { ACCESS_DENIED_ERROR } from "@/lib/app-access";
import { db } from "@/lib/db";
import {
  type FinanceAccountType,
  type FinanceCategoryKind,
  type FinanceInstrumentType,
  type FinanceTransactionDirection,
  type FinanceTransactionStatus,
  type FinanceTransactionType,
  financeAccounts,
  financeAccountTypeEnum,
  financeAttachments,
  financeCategories,
  financeCategoryKindEnum,
  financeCategoryRules,
  financeCreditLimitGroups,
  financeInstitutions,
  financeInstruments,
  financeInstrumentTypeEnum,
  financeRecurringBills,
  financeSettlementItems,
  financeSettlementTemplateItems,
  financeTransactionDirectionEnum,
  financeTransactions,
  financeTransactionTypeEnum,
} from "@/lib/db/schema/finance";
import { audit, authorize, done } from "@/lib/finance/action-context";
import { today } from "@/lib/finance/analytics";
import { deleteBills } from "@/lib/finance/attachments";
import { billCards, currentBill, validateCardDays } from "@/lib/finance/cards";
import {
  descendantIds,
  validateCategoryParent,
} from "@/lib/finance/categories";
import { BASE_CURRENCY } from "@/lib/finance/currencies";
import { type LedgerAmount, ledgerConverter } from "@/lib/finance/fx";
import {
  changeStatus,
  postToBalance,
  recordTransactions,
} from "@/lib/finance/ledger";
import {
  canFund,
  FINANCE_TIME_ZONE,
  financeDayKey,
  hasInterestRate,
  isDeposit,
  isLiability,
  NO_CONVERSION,
  parseAmount,
  parseDateInput,
  parseRate,
  SHARE_WITH_CARD_PREFIX,
  validateAccount,
  validateCounterpart,
} from "@/lib/finance/model";
import { learnRules, suggestMany } from "@/lib/finance/rules";
import {
  PERSONAL,
  parseScopeChoice,
  type ScopeChoice,
  type Sharing,
} from "@/lib/finance/scope";
import {
  loadScopeContext,
  sharingFor,
  sharingOrAnswer,
} from "@/lib/finance/scope-store";
import { addDefaultCategories } from "@/lib/finance/seed";
import {
  newFinanceAccountId,
  newFinanceCategoryId,
  newFinanceInstitutionId,
  newFinanceInstrumentId,
  newFinanceLimitGroupId,
  newFinanceTransactionId,
} from "@/lib/ids";
import { getBillUploadSettings } from "@/lib/settings/store";
import { isWallClockFormat, wallClockToUtc } from "@/lib/wall-clock";

const NAME_MAX = 80;
const NOTES_MAX = 500;

function text(formData: FormData, key: string): string {
  return String(formData.get(key) ?? "").trim();
}

/** Empty string means "not set" for every optional field on these forms. */
function optional(formData: FormData, key: string): string | null {
  return text(formData, key) || null;
}

function requireName(value: string, what: string): string | null {
  if (!value) return `A ${what} is required.`;
  if (value.length > NAME_MAX) {
    return `Keep the ${what} to ${NAME_MAX} characters.`;
  }
  return null;
}

/** Reads an optional amount field: undefined when invalid, null when blank. */
function amount(formData: FormData, key: string): number | null | undefined {
  const raw = text(formData, key);
  if (!raw) return null;
  return parseAmount(raw) ?? undefined;
}

function isUniqueViolation(error: unknown): boolean {
  const cause = (error as { cause?: { code?: string } })?.cause;
  return (
    (error as { code?: string })?.code === "23505" || cause?.code === "23505"
  );
}

// ---------------------------------------------------------------- institutions

export async function saveInstitution(
  formData: FormData,
): Promise<ActionResult> {
  const ctx = await authorize("finance.institution.save");
  if (!ctx) return { ok: false, error: ACCESS_DENIED_ERROR };

  const id = optional(formData, "id");
  const targetId = id ?? newFinanceInstitutionId();
  const name = text(formData, "name");
  const nameError = requireName(name, "bank name");
  if (nameError) return { ok: false, error: nameError };

  try {
    if (id) {
      const updated = await db
        .update(financeInstitutions)
        .set({ name })
        .where(
          and(
            eq(financeInstitutions.id, id),
            eq(financeInstitutions.userId, ctx.ownerId),
          ),
        )
        .returning({ id: financeInstitutions.id });
      if (updated.length === 0) {
        return { ok: false, error: "That bank no longer exists." };
      }
    } else {
      await db.insert(financeInstitutions).values({
        id: targetId,
        userId: ctx.ownerId,
        name,
      });
    }
  } catch (error) {
    if (isUniqueViolation(error)) {
      return { ok: false, error: `You already have a bank called ${name}.` };
    }
    throw error;
  }

  await audit(
    ctx.user.id,
    ctx.ownerId,
    id ? "finance.institution.updated" : "finance.institution.created",
    "finance_institution",
    targetId,
  );
  return done();
}

export async function deleteInstitution(id: string): Promise<ActionResult> {
  const ctx = await authorize("finance.institution.delete");
  if (!ctx) return { ok: false, error: ACCESS_DENIED_ERROR };

  // Cascades to the bank's accounts, their instruments and its shared limits.
  const deleted = await db
    .delete(financeInstitutions)
    .where(
      and(
        eq(financeInstitutions.id, id),
        eq(financeInstitutions.userId, ctx.ownerId),
      ),
    )
    .returning({ id: financeInstitutions.id });
  if (deleted.length === 0) {
    return { ok: false, error: "That bank no longer exists." };
  }

  await audit(
    ctx.user.id,
    ctx.ownerId,
    "finance.institution.deleted",
    "finance_institution",
    id,
  );
  return done();
}

// ---------------------------------------------------------------- limit groups

export async function saveLimitGroup(
  formData: FormData,
): Promise<ActionResult> {
  const ctx = await authorize("finance.limit_group.save");
  if (!ctx) return { ok: false, error: ACCESS_DENIED_ERROR };

  const id = optional(formData, "id");
  const targetId = id ?? newFinanceLimitGroupId();
  const name = text(formData, "name");
  const nameError = requireName(name, "name");
  if (nameError) return { ok: false, error: nameError };

  const creditLimit = amount(formData, "creditLimit");
  if (creditLimit == null || creditLimit <= 0) {
    return { ok: false, error: "Enter the shared credit limit." };
  }

  if (id) {
    // The bank is fixed once created: moving a pool would strand its cards
    // in a pool from another bank.
    const updated = await db
      .update(financeCreditLimitGroups)
      .set({ name, creditLimit })
      .where(
        and(
          eq(financeCreditLimitGroups.id, id),
          eq(financeCreditLimitGroups.userId, ctx.ownerId),
        ),
      )
      .returning({ id: financeCreditLimitGroups.id });
    if (updated.length === 0) {
      return { ok: false, error: "That shared limit no longer exists." };
    }
  } else {
    const institutionId = text(formData, "institutionId");
    const [institution] = await db
      .select({ id: financeInstitutions.id })
      .from(financeInstitutions)
      .where(
        and(
          eq(financeInstitutions.id, institutionId),
          eq(financeInstitutions.userId, ctx.ownerId),
        ),
      );
    if (!institution) {
      return { ok: false, error: "Choose the bank that issued these cards." };
    }
    await db.insert(financeCreditLimitGroups).values({
      id: targetId,
      userId: ctx.ownerId,
      institutionId,
      name,
      creditLimit,
    });
  }

  await audit(
    ctx.user.id,
    ctx.ownerId,
    id ? "finance.limit_group.updated" : "finance.limit_group.created",
    "finance_credit_limit_group",
    targetId,
  );
  return done();
}

export async function deleteLimitGroup(id: string): Promise<ActionResult> {
  const ctx = await authorize("finance.limit_group.delete");
  if (!ctx) return { ok: false, error: ACCESS_DENIED_ERROR };

  return db.transaction(async (tx) => {
    // A card with no pool and no limit of its own would fail validation the
    // next time it is edited, so refuse rather than leave it in that state.
    // Cards with a limit of their own simply become standalone (set null).
    const orphans = await tx
      .select({ name: financeAccounts.name })
      .from(financeAccounts)
      .where(
        and(
          eq(financeAccounts.limitGroupId, id),
          eq(financeAccounts.userId, ctx.ownerId),
          isNull(financeAccounts.creditLimit),
        ),
      );
    const withoutOwnLimit = orphans.length;
    if (withoutOwnLimit > 0) {
      const [first] = orphans;
      return {
        ok: false as const,
        error: `Move ${first.name}${withoutOwnLimit > 1 ? ` and ${withoutOwnLimit - 1} more` : ""} off this shared limit first.`,
      };
    }

    const deleted = await tx
      .delete(financeCreditLimitGroups)
      .where(
        and(
          eq(financeCreditLimitGroups.id, id),
          eq(financeCreditLimitGroups.userId, ctx.ownerId),
        ),
      )
      .returning({ id: financeCreditLimitGroups.id });
    if (deleted.length === 0) {
      return {
        ok: false as const,
        error: "That shared limit no longer exists.",
      };
    }

    await audit(
      ctx.user.id,
      ctx.ownerId,
      "finance.limit_group.deleted",
      "finance_credit_limit_group",
      id,
    );
    return done();
  });
}

// -------------------------------------------------------------------- accounts

export async function saveAccount(formData: FormData): Promise<ActionResult> {
  const ctx = await authorize("finance.account.save");
  if (!ctx) return { ok: false, error: ACCESS_DENIED_ERROR };

  const id = optional(formData, "id");
  const targetId = id ?? newFinanceAccountId();
  const type = text(formData, "type") as FinanceAccountType;
  if (!financeAccountTypeEnum.enumValues.includes(type)) {
    return { ok: false, error: "Choose what kind of account this is." };
  }

  const name = text(formData, "name");
  const nameError = requireName(name, "name");
  if (nameError) return { ok: false, error: nameError };

  const last4 = optional(formData, "last4");
  if (last4 && !/^\d{4}$/.test(last4)) {
    return { ok: false, error: "Last four digits must be four numbers." };
  }

  const balance = amount(formData, "balance");
  if (balance === undefined) {
    return { ok: false, error: "The balance is not a valid amount." };
  }
  const creditLimit =
    type === "credit_card" ? amount(formData, "creditLimit") : null;
  if (creditLimit === undefined) {
    return { ok: false, error: "The credit limit is not a valid amount." };
  }

  const day = (key: string, types: FinanceAccountType[]) => {
    const raw = types.includes(type) ? text(formData, key) : "";
    return raw ? Number(raw) : null;
  };
  const statementDay = day("statementDay", ["credit_card"]);
  // A loan's EMI day is its due day.
  const dueDay = day("dueDay", ["credit_card", "loan"]);
  const badDay = validateCardDays(statementDay, dueDay);
  if (badDay) return { ok: false, error: badDay };

  const depositDate = (key: string) => {
    const raw = isDeposit(type) ? text(formData, key) : "";
    return raw ? parseDateInput(raw, new Date().getFullYear()) : null;
  };
  const startDate = depositDate("startDate");
  if (isDeposit(type) && text(formData, "startDate") && !startDate) {
    return { ok: false, error: "The start date is not a valid date." };
  }
  const maturityDate = depositDate("maturityDate");
  if (isDeposit(type) && text(formData, "maturityDate") && !maturityDate) {
    return { ok: false, error: "The maturity date is not a valid date." };
  }
  if (startDate && maturityDate && startDate >= maturityDate) {
    return { ok: false, error: "A deposit matures after the day it starts." };
  }

  const rateRaw = hasInterestRate(type) ? text(formData, "interestRate") : "";
  const interestRate = rateRaw ? parseRate(rateRaw) : null;
  if (rateRaw && interestRate == null) {
    return {
      ok: false,
      error: "Enter the interest rate as a yearly percentage, like 7.25.",
    };
  }
  const installment =
    type === "recurring_deposit" || type === "loan"
      ? amount(formData, "installment")
      : null;
  const loanAmount = type === "loan" ? amount(formData, "loanAmount") : null;
  if (installment === undefined || (installment != null && installment <= 0)) {
    return {
      ok: false,
      error:
        type === "loan"
          ? "The EMI must be more than zero."
          : "The monthly installment must be more than zero.",
    };
  }
  if (loanAmount === undefined || (loanAmount != null && loanAmount <= 0)) {
    return { ok: false, error: "The loan amount must be more than zero." };
  }

  const institutionId =
    type === "cash" ? null : optional(formData, "institutionId");
  const limitGroupChoice =
    type === "credit_card" ? optional(formData, "limitGroupId") : null;
  // Picking a standalone card starts a new pool from that card's limit.
  const partnerId = limitGroupChoice?.startsWith(SHARE_WITH_CARD_PREFIX)
    ? limitGroupChoice.slice(SHARE_WITH_CARD_PREFIX.length)
    : null;
  const limitGroupId = partnerId ? newFinanceLimitGroupId() : limitGroupChoice;

  const [institution] = institutionId
    ? await db
        .select({ id: financeInstitutions.id })
        .from(financeInstitutions)
        .where(
          and(
            eq(financeInstitutions.id, institutionId),
            eq(financeInstitutions.userId, ctx.ownerId),
          ),
        )
    : [];
  if (institutionId && !institution) {
    return { ok: false, error: "That bank no longer exists." };
  }

  const [partner] = partnerId
    ? await db
        .select({
          name: financeAccounts.name,
          institutionId: financeAccounts.institutionId,
          creditLimit: financeAccounts.creditLimit,
        })
        .from(financeAccounts)
        .where(
          and(
            eq(financeAccounts.id, partnerId),
            eq(financeAccounts.userId, ctx.ownerId),
            eq(financeAccounts.type, "credit_card"),
            isNull(financeAccounts.limitGroupId),
          ),
        )
    : [];
  if (partnerId) {
    if (!partner || partner.creditLimit == null || partnerId === id) {
      return {
        ok: false,
        error: "That card can no longer start a shared limit. Pick again.",
      };
    }
    if (partner.institutionId !== institutionId) {
      return {
        ok: false,
        error: "A card can only share a limit with cards from the same bank.",
      };
    }
  }

  const [group] = partner
    ? [{ id: limitGroupId ?? "", institutionId: partner.institutionId ?? "" }]
    : limitGroupId
      ? await db
          .select({
            id: financeCreditLimitGroups.id,
            institutionId: financeCreditLimitGroups.institutionId,
          })
          .from(financeCreditLimitGroups)
          .where(
            and(
              eq(financeCreditLimitGroups.id, limitGroupId),
              eq(financeCreditLimitGroups.userId, ctx.ownerId),
            ),
          )
      : [];

  const invalid = validateAccount(
    { type, institutionId, creditLimit, limitGroupId },
    group ?? null,
  );
  if (invalid) return { ok: false, error: invalid };

  // The partner keeps its own limit as a cap inside the pool, so deleting the
  // pool later leaves it standalone with the limit it had.
  const startPool = async (tx: Tx) => {
    if (
      !partner ||
      !partnerId ||
      !limitGroupId ||
      partner.creditLimit == null
    ) {
      return;
    }
    await tx.insert(financeCreditLimitGroups).values({
      id: limitGroupId,
      userId: ctx.ownerId,
      institutionId: partner.institutionId ?? "",
      name: `${partner.name} & ${name}`.slice(0, NAME_MAX),
      creditLimit: partner.creditLimit,
    });
    await tx
      .update(financeAccounts)
      .set({ limitGroupId, updatedAt: new Date() })
      .where(
        and(
          eq(financeAccounts.id, partnerId),
          eq(financeAccounts.userId, ctx.ownerId),
          isNull(financeAccounts.limitGroupId),
        ),
      );
  };

  const values = {
    type,
    name,
    last4,
    institutionId,
    balance: balance ?? 0,
    creditLimit,
    limitGroupId,
    statementDay,
    dueDay,
    startDate,
    maturityDate,
    interestRate,
    installment,
    loanAmount,
  };

  let gap = 0;
  if (id) {
    // Changing the type could leave a debit card spending from a credit card.
    const instruments = await db
      .select({
        type: financeInstruments.type,
        label: financeInstruments.label,
      })
      .from(financeInstruments)
      .where(
        and(
          eq(financeInstruments.accountId, id),
          eq(financeInstruments.userId, ctx.ownerId),
        ),
      );
    const stranded = instruments.find((i) => !canFund(i.type, type));
    if (stranded) {
      return {
        ok: false,
        error: `${stranded.label} can't be linked to this kind of account. Remove it first.`,
      };
    }

    // A debit lowers a bank balance but raises what a card owes, so the
    // transactions already posted would have moved the balance the wrong way,
    // and a settlement's card would no longer be a card.
    const [current] = await db
      .select({ type: financeAccounts.type })
      .from(financeAccounts)
      .where(
        and(
          eq(financeAccounts.id, id),
          eq(financeAccounts.userId, ctx.ownerId),
        ),
      );
    if (current && current.type !== type) {
      const [posted] = await db
        .select({ id: financeTransactions.id })
        .from(financeTransactions)
        .where(
          and(
            eq(financeTransactions.userId, ctx.ownerId),
            or(
              eq(financeTransactions.accountId, id),
              eq(financeTransactions.settledAccountId, id),
            ),
          ),
        )
        .limit(1);
      if (posted) {
        return {
          ok: false,
          error: "This account has transactions, so its type can't change.",
        };
      }
    }

    // Asked to, a changed bank or cash balance is recorded as the gap rather
    // than overwritten, the way a balance check records it. The balance is
    // then left out of the update so posting the gap is what moves it.
    const reconcile =
      current !== undefined &&
      text(formData, "recordBalanceChange") === "1" &&
      current.type === type &&
      !isLiability(type);
    const { balance: _balance, ...withoutBalance } = values;

    const saved = await db
      .transaction(async (tx) => {
        await startPool(tx);
        const updated = await tx
          .update(financeAccounts)
          .set({
            ...(reconcile ? withoutBalance : values),
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(financeAccounts.id, id),
              eq(financeAccounts.userId, ctx.ownerId),
            ),
          )
          .returning({ id: financeAccounts.id });
        // Rolling back also undoes the pool started for a card that is gone.
        if (updated.length === 0) tx.rollback();
        if (reconcile) {
          gap = await recordBalanceGap(tx, ctx.ownerId, id, values.balance);
        }
        return true;
      })
      .catch((error) => {
        if (error instanceof TransactionRollbackError) return false;
        throw error;
      });
    if (!saved) {
      return { ok: false, error: "That account no longer exists." };
    }
  } else {
    await db.transaction(async (tx) => {
      await startPool(tx);
      await tx.insert(financeAccounts).values({
        id: targetId,
        userId: ctx.ownerId,
        ...values,
      });
    });
  }

  if (partner && limitGroupId) {
    await audit(
      ctx.user.id,
      ctx.ownerId,
      "finance.limit_group.created",
      "finance_credit_limit_group",
      limitGroupId,
    );
  }
  await audit(
    ctx.user.id,
    ctx.ownerId,
    id ? "finance.account.updated" : "finance.account.created",
    "finance_account",
    targetId,
  );
  if (gap) {
    await audit(
      ctx.user.id,
      ctx.ownerId,
      "finance.account.reconciled",
      "finance_account",
      targetId,
    );
  }
  return done();
}

/** Where spending that was never recorded is filed when a balance is checked. */
const UNACCOUNTED = "Unaccounted spending";

/**
 * Records the gap between what an account holds and what it really has as one
 * confirmed transaction, which posts it to the balance. Money missing goes
 * under "Unaccounted spending"; money found is money in.
 *
 * The balance is read here, locked, rather than passed in: a transaction
 * posted between the caller's read and this one would otherwise make the gap
 * wrong by its amount. Returns the gap recorded, 0 when there was none.
 */
async function recordBalanceGap(
  tx: Tx,
  ownerId: string,
  accountId: string,
  actual: number,
): Promise<number> {
  const [account] = await tx
    .select({
      balance: financeAccounts.balance,
      currency: financeAccounts.currency,
    })
    .from(financeAccounts)
    .where(
      and(
        eq(financeAccounts.id, accountId),
        eq(financeAccounts.userId, ownerId),
      ),
    )
    .for("update");
  const gap = account ? actual - account.balance : 0;
  if (!account || gap === 0) return 0;

  let categoryId: string | null = null;
  if (gap < 0) {
    const [existing] = await tx
      .select({ id: financeCategories.id })
      .from(financeCategories)
      .where(
        and(
          eq(financeCategories.userId, ownerId),
          eq(financeCategories.name, UNACCOUNTED),
          isNull(financeCategories.parentId),
        ),
      );
    if (existing) {
      categoryId = existing.id;
    } else {
      // A concurrent check may create it first; then that one is used.
      const [created] = await tx
        .insert(financeCategories)
        .values({
          id: newFinanceCategoryId(),
          userId: ownerId,
          kind: "expense",
          name: UNACCOUNTED,
          essential: false,
        })
        .onConflictDoNothing()
        .returning({ id: financeCategories.id });
      categoryId = created?.id ?? null;
    }
  }

  await recordTransactions(tx, [
    {
      id: newFinanceTransactionId(),
      userId: ownerId,
      type: "transaction",
      accountId,
      categoryId,
      direction: gap < 0 ? "debit" : "credit",
      amount: Math.abs(gap),
      currency: account.currency,
      occurredAt: new Date(),
      description:
        gap < 0
          ? "Balance check: spending not recorded"
          : "Balance check: money not recorded",
      balanceAfter: actual,
      status: "confirmed",
      source: "manual",
      balanceCheck: true,
    },
  ]);
  return gap;
}

/**
 * Checks a bank or cash balance against the real one and records the gap.
 * Money missing is spending nobody wrote down (cash drifts this way, a spend
 * at a time), so it is filed under "Unaccounted spending" where the budget
 * and insights count it rather than letting it vanish. Money found is
 * recorded as money in.
 */
export async function reconcileAccount(
  formData: FormData,
): Promise<ActionResult> {
  const ctx = await authorize("finance.account.reconcile");
  if (!ctx) return { ok: false, error: ACCESS_DENIED_ERROR };
  const id = text(formData, "id");
  const actual = amount(formData, "actual");
  if (actual == null)
    return { ok: false, error: "Enter the balance you have." };

  const [account] = await db
    .select({
      id: financeAccounts.id,
      type: financeAccounts.type,
      balance: financeAccounts.balance,
      currency: financeAccounts.currency,
    })
    .from(financeAccounts)
    .where(
      and(eq(financeAccounts.id, id), eq(financeAccounts.userId, ctx.ownerId)),
    );
  if (!account) return { ok: false, error: "That account no longer exists." };
  if (isLiability(account.type)) {
    return {
      ok: false,
      error: "Edit what a card or a loan owes from its statement instead.",
    };
  }
  const gap = actual - account.balance;
  if (gap === 0)
    return { ok: false, error: "That's already the balance here." };

  const recorded = await db.transaction((tx) =>
    recordBalanceGap(tx, ctx.ownerId, account.id, actual),
  );
  // Something posted meanwhile already brought it to the balance given.
  if (recorded === 0)
    return { ok: false, error: "That's already the balance here." };
  await audit(
    ctx.user.id,
    ctx.ownerId,
    "finance.account.reconciled",
    "finance_account",
    account.id,
  );
  return done();
}

/**
 * Marks a card's current bill paid without recording a payment, or takes the
 * mark back. For a bill settled outside what is tracked here: nothing posts
 * and no balance moves. The mark holds for that statement only, so the next
 * one is owed as usual.
 */
export async function setCardBillPaid(
  id: string,
  paid: boolean,
): Promise<ActionResult<{ statementDay: string }>> {
  const ctx = await authorize("finance.account.bill_paid");
  if (!ctx) return { ok: false, error: ACCESS_DENIED_ERROR };

  const accounts = await db
    .select({
      id: financeAccounts.id,
      type: financeAccounts.type,
      statementDay: financeAccounts.statementDay,
      dueDay: financeAccounts.dueDay,
      limitGroupId: financeAccounts.limitGroupId,
    })
    .from(financeAccounts)
    .where(eq(financeAccounts.userId, ctx.ownerId));
  // A card on a shared statement is marked through the card that carries it.
  const billCardId = billCards(accounts).get(id) ?? id;
  const card = accounts.find((a) => a.id === billCardId);
  if (!card) return { ok: false, error: "That card no longer exists." };
  if (card.type !== "credit_card") {
    return {
      ok: false,
      error: "Only a credit card's bill can be marked paid.",
    };
  }
  const bill = currentBill(card, today());
  if (!bill) {
    return { ok: false, error: "Set the card's due day to track its bills." };
  }

  await db
    .update(financeAccounts)
    .set({
      billMarkedPaid: paid ? bill.statementDay : null,
      updatedAt: new Date(),
    })
    .where(eq(financeAccounts.id, card.id));
  await audit(
    ctx.user.id,
    ctx.ownerId,
    paid
      ? "finance.account.bill_marked_paid"
      : "finance.account.bill_mark_removed",
    "finance_account",
    card.id,
  );
  done();
  return { ok: true, data: { statementDay: bill.statementDay } };
}

export async function deleteAccount(id: string): Promise<ActionResult> {
  const ctx = await authorize("finance.account.delete");
  if (!ctx) return { ok: false, error: ACCESS_DENIED_ERROR };

  const deleted = await db
    .delete(financeAccounts)
    .where(
      and(eq(financeAccounts.id, id), eq(financeAccounts.userId, ctx.ownerId)),
    )
    .returning({ id: financeAccounts.id });
  if (deleted.length === 0) {
    return { ok: false, error: "That account no longer exists." };
  }

  await audit(
    ctx.user.id,
    ctx.ownerId,
    "finance.account.deleted",
    "finance_account",
    id,
  );
  return done();
}

// ----------------------------------------------------------------- instruments

export async function saveInstrument(
  formData: FormData,
): Promise<ActionResult> {
  const ctx = await authorize("finance.instrument.save");
  if (!ctx) return { ok: false, error: ACCESS_DENIED_ERROR };

  const id = optional(formData, "id");
  const targetId = id ?? newFinanceInstrumentId();
  const type = text(formData, "type") as FinanceInstrumentType;
  if (!financeInstrumentTypeEnum.enumValues.includes(type)) {
    return { ok: false, error: "Choose a debit card or a UPI ID." };
  }

  const label = text(formData, "label");
  const labelError = requireName(label, "name");
  if (labelError) return { ok: false, error: labelError };

  const identifier = optional(formData, "identifier");
  if (identifier && type === "upi" && !/^[\w.-]+@[\w.-]+$/.test(identifier)) {
    return { ok: false, error: "A UPI ID looks like name@bank." };
  }
  if (identifier && type === "debit_card" && !/^\d{4}$/.test(identifier)) {
    return { ok: false, error: "Last four digits must be four numbers." };
  }

  const accountId = text(formData, "accountId");
  const [account] = await db
    .select({ type: financeAccounts.type })
    .from(financeAccounts)
    .where(
      and(
        eq(financeAccounts.id, accountId),
        eq(financeAccounts.userId, ctx.ownerId),
      ),
    );
  if (!account) {
    return { ok: false, error: "Choose the account it spends from." };
  }
  if (!canFund(type, account.type)) {
    return {
      ok: false,
      error:
        type === "debit_card"
          ? "A debit card must be linked to a savings or current account."
          : "UPI must be linked to a bank account or a credit card.",
    };
  }

  const values = { type, label, identifier, accountId };
  if (id) {
    const updated = await db
      .update(financeInstruments)
      .set(values)
      .where(
        and(
          eq(financeInstruments.id, id),
          eq(financeInstruments.userId, ctx.ownerId),
        ),
      )
      .returning({ id: financeInstruments.id });
    if (updated.length === 0) {
      return { ok: false, error: "That payment method no longer exists." };
    }
  } else {
    await db.insert(financeInstruments).values({
      id: targetId,
      userId: ctx.ownerId,
      ...values,
    });
  }

  await audit(
    ctx.user.id,
    ctx.ownerId,
    id ? "finance.instrument.updated" : "finance.instrument.created",
    "finance_instrument",
    targetId,
  );
  return done();
}

export async function deleteInstrument(id: string): Promise<ActionResult> {
  const ctx = await authorize("finance.instrument.delete");
  if (!ctx) return { ok: false, error: ACCESS_DENIED_ERROR };

  const deleted = await db
    .delete(financeInstruments)
    .where(
      and(
        eq(financeInstruments.id, id),
        eq(financeInstruments.userId, ctx.ownerId),
      ),
    )
    .returning({ id: financeInstruments.id });
  if (deleted.length === 0) {
    return { ok: false, error: "That payment method no longer exists." };
  }

  await audit(
    ctx.user.id,
    ctx.ownerId,
    "finance.instrument.deleted",
    "finance_instrument",
    id,
  );
  return done();
}

// ------------------------------------------------------------------ categories

export async function saveCategory(formData: FormData): Promise<ActionResult> {
  const ctx = await authorize("finance.category.save");
  if (!ctx) return { ok: false, error: ACCESS_DENIED_ERROR };

  const id = optional(formData, "id");
  const targetId = id ?? newFinanceCategoryId();
  const name = text(formData, "name");
  const nameError = requireName(name, "name");
  if (nameError) return { ok: false, error: nameError };
  const parentId = optional(formData, "parentId");

  let result: ActionResult;
  try {
    result = await db.transaction(async (tx): Promise<ActionResult> => {
      // Locking the owner's categories serialises concurrent moves, so two
      // edits can't each pass the cycle check and together form a loop.
      const categories = await tx
        .select({
          id: financeCategories.id,
          parentId: financeCategories.parentId,
          kind: financeCategories.kind,
          name: financeCategories.name,
        })
        .from(financeCategories)
        .where(eq(financeCategories.userId, ctx.ownerId))
        .for("update");

      const existing = id ? categories.find((c) => c.id === id) : undefined;
      if (id && !existing) {
        return { ok: false, error: "That category no longer exists." };
      }
      const invalid = validateCategoryParent(categories, id, parentId);
      if (invalid) return { ok: false, error: invalid };

      // A subcategory takes its parent's kind; only a top-level category
      // chooses one.
      const parent = parentId
        ? categories.find((c) => c.id === parentId)
        : undefined;
      const kind = (parent?.kind ??
        text(formData, "kind")) as FinanceCategoryKind;
      if (!financeCategoryKindEnum.enumValues.includes(kind)) {
        return { ok: false, error: "Choose expense or income." };
      }

      if (!existing) {
        await tx.insert(financeCategories).values({
          id: targetId,
          userId: ctx.ownerId,
          parentId,
          kind,
          name,
        });
        return { ok: true };
      }

      const now = new Date();
      await tx
        .update(financeCategories)
        .set({ name, parentId, kind, updatedAt: now })
        .where(
          and(
            eq(financeCategories.id, existing.id),
            eq(financeCategories.userId, ctx.ownerId),
          ),
        );
      // The whole subtree follows, so a tree never mixes expense and income.
      const below = [...descendantIds(categories, existing.id)];
      if (kind !== existing.kind && below.length > 0) {
        await tx
          .update(financeCategories)
          .set({ kind, updatedAt: now })
          .where(
            and(
              inArray(financeCategories.id, below),
              eq(financeCategories.userId, ctx.ownerId),
            ),
          );
      }
      return { ok: true };
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      return {
        ok: false,
        error: `There's already a category called ${name} ${parentId ? "under that parent" : "at the top level"}.`,
      };
    }
    throw error;
  }
  if (!result.ok) return result;

  await audit(
    ctx.user.id,
    ctx.ownerId,
    id ? "finance.category.updated" : "finance.category.created",
    "finance_category",
    targetId,
  );
  return done();
}

/**
 * Moves a category under `parentId`, or to the top level of `kind` when the
 * parent is null. Dropping it into the other tree switches its kind, and the
 * whole subtree follows, as in `saveCategory`.
 */
export async function moveCategory(
  id: string,
  parentId: string | null,
  topLevelKind: FinanceCategoryKind,
): Promise<ActionResult> {
  const ctx = await authorize("finance.category.save");
  if (!ctx) return { ok: false, error: ACCESS_DENIED_ERROR };

  let name = "";
  let result: ActionResult;
  try {
    result = await db.transaction(async (tx): Promise<ActionResult> => {
      const categories = await tx
        .select({
          id: financeCategories.id,
          parentId: financeCategories.parentId,
          kind: financeCategories.kind,
          name: financeCategories.name,
        })
        .from(financeCategories)
        .where(eq(financeCategories.userId, ctx.ownerId))
        .for("update");

      const existing = categories.find((c) => c.id === id);
      if (!existing) {
        return { ok: false, error: "That category no longer exists." };
      }
      name = existing.name;
      const invalid = validateCategoryParent(categories, id, parentId);
      if (invalid) return { ok: false, error: invalid };

      const parent = parentId
        ? categories.find((c) => c.id === parentId)
        : undefined;
      const kind = parent?.kind ?? topLevelKind;
      if (!financeCategoryKindEnum.enumValues.includes(kind)) {
        return { ok: false, error: "Choose expense or income." };
      }
      if (existing.parentId === parentId && existing.kind === kind) {
        return { ok: true };
      }

      const now = new Date();
      await tx
        .update(financeCategories)
        .set({ parentId, kind, updatedAt: now })
        .where(
          and(
            eq(financeCategories.id, existing.id),
            eq(financeCategories.userId, ctx.ownerId),
          ),
        );
      const below = [...descendantIds(categories, existing.id)];
      if (kind !== existing.kind && below.length > 0) {
        await tx
          .update(financeCategories)
          .set({ kind, updatedAt: now })
          .where(
            and(
              inArray(financeCategories.id, below),
              eq(financeCategories.userId, ctx.ownerId),
            ),
          );
      }
      return { ok: true };
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      return {
        ok: false,
        error: `There's already a category called ${name} ${parentId ? "under that parent" : "at the top level"}.`,
      };
    }
    throw error;
  }
  if (!result.ok) return result;

  await audit(
    ctx.user.id,
    ctx.ownerId,
    "finance.category.updated",
    "finance_category",
    id,
  );
  return done();
}

/** Most categories one batch move or delete takes. */
const CATEGORY_BATCH_MAX = 50;

/**
 * Moves everything filed under `from` to `to`: transactions, merchant rules,
 * recurring bills and settlement lines. Callers have checked the target.
 */
async function reassignCategoryUsage(
  tx: Tx,
  ownerId: string,
  from: string,
  to: string,
) {
  const now = new Date();
  const movedTransactions = await tx
    .update(financeTransactions)
    .set({ categoryId: to, updatedAt: now })
    .where(
      and(
        eq(financeTransactions.categoryId, from),
        eq(financeTransactions.userId, ownerId),
      ),
    )
    .returning({ id: financeTransactions.id });

  const movedRules = await tx
    .update(financeCategoryRules)
    .set({ categoryId: to, updatedAt: now })
    .where(
      and(
        eq(financeCategoryRules.categoryId, from),
        eq(financeCategoryRules.userId, ownerId),
      ),
    )
    .returning({ id: financeCategoryRules.id });

  await tx
    .update(financeRecurringBills)
    .set({ categoryId: to, updatedAt: now })
    .where(
      and(
        eq(financeRecurringBills.categoryId, from),
        eq(financeRecurringBills.userId, ownerId),
      ),
    );
  await tx
    .update(financeSettlementTemplateItems)
    .set({ categoryId: to })
    .where(
      and(
        eq(financeSettlementTemplateItems.categoryId, from),
        eq(financeSettlementTemplateItems.userId, ownerId),
      ),
    );
  // A cycle has one budget line per category, so a budget line whose
  // cycle already budgets the target stays behind and is unfiled by
  // the delete instead of colliding.
  const item = financeSettlementItems;
  await tx
    .update(financeSettlementItems)
    .set({ categoryId: to })
    .where(
      and(
        eq(item.categoryId, from),
        eq(item.userId, ownerId),
        sql`not (${item.section} = 'budget' and exists (
          select 1 from finance_settlement_items other
          where other.settlement_id = ${item.settlementId}
            and other.section = 'budget'
            and other.category_id = ${to}
        ))`,
      ),
    );
  return {
    transactions: movedTransactions.length,
    rules: movedRules.length,
  };
}

/**
 * Deletes a category. Subcategories move up a level. With `reassignTo`, its
 * transactions, merchant rules, recurring bills and settlement lines move to
 * that category first; without it, transactions, bills and lines become
 * uncategorised and its merchant rules are deleted (the database cascades).
 * The target must be the owner's, of the same kind, and neither the category
 * itself nor anything below it.
 */
export async function deleteCategory(
  id: string,
  reassignTo?: string | null,
): Promise<ActionResult> {
  const ctx = await authorize("finance.category.delete");
  if (!ctx) return { ok: false, error: ACCESS_DENIED_ERROR };

  const target = reassignTo || null;
  const moved = { transactions: 0, rules: 0 };
  let result: ActionResult;
  try {
    result = await db.transaction(async (tx): Promise<ActionResult> => {
      const categories = await tx
        .select({
          id: financeCategories.id,
          parentId: financeCategories.parentId,
          name: financeCategories.name,
          kind: financeCategories.kind,
        })
        .from(financeCategories)
        .where(eq(financeCategories.userId, ctx.ownerId))
        .for("update");
      const category = categories.find((c) => c.id === id);
      if (!category) {
        return { ok: false, error: "That category no longer exists." };
      }

      if (target) {
        const destination = categories.find((c) => c.id === target);
        if (!destination) {
          return {
            ok: false,
            error: "The category to move things to no longer exists.",
          };
        }
        if (target === id || descendantIds(categories, id).has(target)) {
          return {
            ok: false,
            error:
              "Choose a category outside this one to move its transactions to.",
          };
        }
        if (destination.kind !== category.kind) {
          return {
            ok: false,
            error: `Move them to another ${category.kind} category.`,
          };
        }
        const counts = await reassignCategoryUsage(tx, ctx.ownerId, id, target);
        moved.transactions = counts.transactions;
        moved.rules = counts.rules;
      }

      // Subcategories move up a level rather than being deleted with it.
      await tx
        .update(financeCategories)
        .set({ parentId: category.parentId, updatedAt: new Date() })
        .where(
          and(
            eq(financeCategories.parentId, id),
            eq(financeCategories.userId, ctx.ownerId),
          ),
        );
      await tx
        .delete(financeCategories)
        .where(
          and(
            eq(financeCategories.id, id),
            eq(financeCategories.userId, ctx.ownerId),
          ),
        );
      return { ok: true };
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      return {
        ok: false,
        error:
          "A subcategory has the same name as a category one level up. Rename it first.",
      };
    }
    throw error;
  }
  if (!result.ok) return result;

  await audit(
    ctx.user.id,
    ctx.ownerId,
    "finance.category.deleted",
    "finance_category",
    id,
    target
      ? {
          reassignedTo: target,
          transactionsMoved: moved.transactions,
          rulesMoved: moved.rules,
        }
      : undefined,
  );
  return done();
}

/**
 * Moves several categories under `parentId` (or to the top level of
 * `topLevelKind`) in one transaction, with the rules of `moveCategory`. The
 * target can't be a selected category or anything below one. A selected
 * category that sits under another selected one is left alone: its ancestor
 * moves and the subtree follows. Nothing moves if any check fails.
 */
export async function moveCategories(
  ids: string[],
  parentId: string | null,
  topLevelKind: FinanceCategoryKind,
): Promise<ActionResult<{ moved: number }>> {
  const ctx = await authorize("finance.category.save");
  if (!ctx) return { ok: false, error: ACCESS_DENIED_ERROR };
  const wanted = [...new Set(ids)];
  if (wanted.length === 0 || wanted.length > CATEGORY_BATCH_MAX) {
    return {
      ok: false,
      error: `Choose between 1 and ${CATEGORY_BATCH_MAX} categories.`,
    };
  }

  const changed: string[] = [];
  let result: ActionResult<{ moved: number }>;
  try {
    result = await db.transaction(
      async (tx): Promise<ActionResult<{ moved: number }>> => {
        const categories = await tx
          .select({
            id: financeCategories.id,
            parentId: financeCategories.parentId,
            kind: financeCategories.kind,
            name: financeCategories.name,
          })
          .from(financeCategories)
          .where(eq(financeCategories.userId, ctx.ownerId))
          .for("update");

        const selected = new Set(wanted);
        if (wanted.some((id) => !categories.some((c) => c.id === id))) {
          return { ok: false, error: "A category no longer exists." };
        }
        for (const id of wanted) {
          const invalid = validateCategoryParent(categories, id, parentId);
          if (invalid) return { ok: false, error: invalid };
        }

        const parent = parentId
          ? categories.find((c) => c.id === parentId)
          : undefined;
        const kind = parent?.kind ?? topLevelKind;
        if (!financeCategoryKindEnum.enumValues.includes(kind)) {
          return { ok: false, error: "Choose expense or income." };
        }

        // Only the topmost of a nested selection moves; its subtree follows.
        const roots = categories.filter((c) => {
          if (!selected.has(c.id)) return false;
          for (const other of wanted) {
            if (other !== c.id && descendantIds(categories, other).has(c.id)) {
              return false;
            }
          }
          return true;
        });

        const now = new Date();
        for (const existing of roots) {
          if (existing.parentId === parentId && existing.kind === kind) {
            continue;
          }
          await tx
            .update(financeCategories)
            .set({ parentId, kind, updatedAt: now })
            .where(
              and(
                eq(financeCategories.id, existing.id),
                eq(financeCategories.userId, ctx.ownerId),
              ),
            );
          const below = [...descendantIds(categories, existing.id)];
          if (kind !== existing.kind && below.length > 0) {
            await tx
              .update(financeCategories)
              .set({ kind, updatedAt: now })
              .where(
                and(
                  inArray(financeCategories.id, below),
                  eq(financeCategories.userId, ctx.ownerId),
                ),
              );
          }
          changed.push(existing.id);
        }
        return { ok: true, data: { moved: changed.length } };
      },
    );
  } catch (error) {
    if (isUniqueViolation(error)) {
      return {
        ok: false,
        error: `A category with the same name already exists ${parentId ? "under that parent" : "at the top level"}. Rename one first.`,
      };
    }
    throw error;
  }
  if (!result.ok) return result;

  for (const id of changed) {
    await audit(
      ctx.user.id,
      ctx.ownerId,
      "finance.category.updated",
      "finance_category",
      id,
      { batch: changed.length },
    );
  }
  done();
  return { ok: true, data: { moved: changed.length } };
}

/**
 * Deletes several categories in one transaction, as `deleteCategory` does for
 * one: subcategories move up to the nearest category that survives (so a
 * parent and its child can both be deleted), and with `reassignTo` the
 * deleted categories' transactions, merchant rules, bills and settlement
 * lines move there. The target must not be selected or below a selected
 * category, and every selected category must be its kind. Nothing is deleted
 * if any check fails.
 */
export async function deleteCategories(
  ids: string[],
  reassignTo?: string | null,
): Promise<ActionResult<{ deleted: number }>> {
  const ctx = await authorize("finance.category.delete");
  if (!ctx) return { ok: false, error: ACCESS_DENIED_ERROR };
  const wanted = [...new Set(ids)];
  if (wanted.length === 0 || wanted.length > CATEGORY_BATCH_MAX) {
    return {
      ok: false,
      error: `Choose between 1 and ${CATEGORY_BATCH_MAX} categories.`,
    };
  }

  const target = reassignTo || null;
  const moved = { transactions: 0, rules: 0 };
  let result: ActionResult<{ deleted: number }>;
  try {
    result = await db.transaction(
      async (tx): Promise<ActionResult<{ deleted: number }>> => {
        const categories = await tx
          .select({
            id: financeCategories.id,
            parentId: financeCategories.parentId,
            name: financeCategories.name,
            kind: financeCategories.kind,
          })
          .from(financeCategories)
          .where(eq(financeCategories.userId, ctx.ownerId))
          .for("update");
        const doomed = new Set(wanted);
        const members = categories.filter((c) => doomed.has(c.id));
        if (members.length !== wanted.length) {
          return { ok: false, error: "A category no longer exists." };
        }

        if (target) {
          const destination = categories.find((c) => c.id === target);
          if (!destination) {
            return {
              ok: false,
              error: "The category to move things to no longer exists.",
            };
          }
          if (
            doomed.has(target) ||
            wanted.some((id) => descendantIds(categories, id).has(target))
          ) {
            return {
              ok: false,
              error:
                "Choose a category outside the selection to move their transactions to.",
            };
          }
          if (members.some((c) => c.kind !== destination.kind)) {
            return {
              ok: false,
              error: `Move them to a ${destination.kind} category, and select only ${destination.kind} categories.`,
            };
          }
          for (const member of members) {
            const counts = await reassignCategoryUsage(
              tx,
              ctx.ownerId,
              member.id,
              target,
            );
            moved.transactions += counts.transactions;
            moved.rules += counts.rules;
          }
        }

        // Survivors move up to their nearest ancestor that is not deleted.
        const byId = new Map(categories.map((c) => [c.id, c]));
        const now = new Date();
        for (const c of categories) {
          if (doomed.has(c.id) || !c.parentId || !doomed.has(c.parentId)) {
            continue;
          }
          let up: string | null = c.parentId;
          const seen = new Set<string>();
          while (up && doomed.has(up) && !seen.has(up)) {
            seen.add(up);
            up = byId.get(up)?.parentId ?? null;
          }
          await tx
            .update(financeCategories)
            .set({ parentId: up, updatedAt: now })
            .where(
              and(
                eq(financeCategories.id, c.id),
                eq(financeCategories.userId, ctx.ownerId),
              ),
            );
        }
        await tx
          .delete(financeCategories)
          .where(
            and(
              inArray(financeCategories.id, wanted),
              eq(financeCategories.userId, ctx.ownerId),
            ),
          );
        return { ok: true, data: { deleted: wanted.length } };
      },
    );
  } catch (error) {
    if (isUniqueViolation(error)) {
      return {
        ok: false,
        error:
          "A subcategory has the same name as a category one level up. Rename it first.",
      };
    }
    throw error;
  }
  if (!result.ok) return result;

  for (const id of wanted) {
    await audit(
      ctx.user.id,
      ctx.ownerId,
      "finance.category.deleted",
      "finance_category",
      id,
      {
        batch: wanted.length,
        ...(target
          ? {
              reassignedTo: target,
              transactionsMoved: moved.transactions,
              rulesMoved: moved.rules,
            }
          : {}),
      },
    );
  }
  done();
  return { ok: true, data: { deleted: wanted.length } };
}

export async function seedCategories(): Promise<ActionResult> {
  const ctx = await authorize("finance.category.seed");
  if (!ctx) return { ok: false, error: ACCESS_DENIED_ERROR };

  const added = await addDefaultCategories(ctx.ownerId);
  if (added === 0) {
    return { ok: false, error: "You already have every suggested category." };
  }

  await audit(
    ctx.user.id,
    ctx.ownerId,
    "finance.category.seeded",
    "finance_category",
    ctx.ownerId,
  );
  return done();
}

// ---------------------------------------------------------------- transactions

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Attaches uploaded bills to a transaction; ownership was checked already. */
async function claimBills(
  tx: Tx,
  ownerId: string,
  transactionId: string,
  attachmentIds: string[],
) {
  if (attachmentIds.length === 0) return;
  await tx
    .update(financeAttachments)
    .set({ transactionId })
    .where(
      and(
        inArray(financeAttachments.id, attachmentIds),
        eq(financeAttachments.userId, ownerId),
      ),
    );
}

/**
 * Saving from the form is how a transaction gets reviewed, so the result is
 * always confirmed: an imported row is checked and corrected in the same
 * dialog that confirms it.
 *
 * A bill settlement is always money out of the paying account, carries no
 * category (it is neither spending nor income) and names the card it paid.
 */
export async function saveTransaction(
  formData: FormData,
): Promise<ActionResult> {
  const ctx = await authorize("finance.transaction.save");
  if (!ctx) return { ok: false, error: ACCESS_DENIED_ERROR };

  const id = optional(formData, "id");
  const targetId = id ?? newFinanceTransactionId();

  const type = text(formData, "type") as FinanceTransactionType;
  if (!financeTransactionTypeEnum.enumValues.includes(type)) {
    return { ok: false, error: "Choose a transaction, bill or transfer." };
  }
  // A settlement or a transfer moves money between your own accounts: always
  // out of the first, into the second, and never spending or income.
  const settlement = type === "bill_settlement";
  const twoLeg = type !== "transaction";

  const direction = twoLeg
    ? "debit"
    : (text(formData, "direction") as FinanceTransactionDirection);
  if (!financeTransactionDirectionEnum.enumValues.includes(direction)) {
    return { ok: false, error: "Choose money in or money out." };
  }
  const value = amount(formData, "amount");
  if (value == null || value <= 0) {
    return { ok: false, error: "Enter an amount more than zero." };
  }

  const when = text(formData, "occurredAt");
  const occurredAt = isWallClockFormat(when)
    ? wallClockToUtc(when, FINANCE_TIME_ZONE)
    : null;
  if (!occurredAt) return { ok: false, error: "Enter when it happened." };

  const description =
    text(formData, "description") ||
    (settlement ? "Credit card bill" : twoLeg ? "Transfer" : "");
  const descriptionError = requireName(description, "description");
  if (descriptionError) return { ok: false, error: descriptionError };

  const counterparty = twoLeg ? null : optional(formData, "counterparty");
  const balanceAfter = amount(formData, "balanceAfter");
  if (balanceAfter === undefined) {
    return { ok: false, error: "The balance after is not a valid amount." };
  }
  const reference = optional(formData, "reference");
  const notes = optional(formData, "notes");
  if ((counterparty?.length ?? 0) > NAME_MAX) {
    return { ok: false, error: `Keep the payee to ${NAME_MAX} characters.` };
  }
  if ((reference?.length ?? 0) > NAME_MAX) {
    return {
      ok: false,
      error: `Keep the reference to ${NAME_MAX} characters.`,
    };
  }
  if ((notes?.length ?? 0) > NOTES_MAX) {
    return { ok: false, error: `Keep notes to ${NOTES_MAX} characters.` };
  }

  let accountId = optional(formData, "accountId");
  const instrumentId = optional(formData, "instrumentId");
  // A transfer can be filed under any category; a card bill cannot.
  let categoryId = settlement ? null : optional(formData, "categoryId");
  /** Filed by the owner, so worth remembering for the merchant. */
  const filedByHand = !twoLeg && Boolean(categoryId);
  const settledAccountId = twoLeg
    ? optional(formData, "settledAccountId")
    : null;
  if (twoLeg && !settledAccountId) {
    return {
      ok: false,
      error: settlement
        ? "Choose the credit card being paid."
        : "Choose the account the money moved to.",
    };
  }

  if (instrumentId) {
    const [instrument] = await db
      .select({ accountId: financeInstruments.accountId })
      .from(financeInstruments)
      .where(
        and(
          eq(financeInstruments.id, instrumentId),
          eq(financeInstruments.userId, ctx.ownerId),
        ),
      );
    if (!instrument) {
      return { ok: false, error: "That payment method no longer exists." };
    }
    accountId ??= instrument.accountId;
    if (instrument.accountId !== accountId) {
      return {
        ok: false,
        error: "That payment method spends from a different account.",
      };
    }
  }
  if (!accountId) {
    return {
      ok: false,
      error: settlement
        ? "Choose the account the bill was paid from."
        : twoLeg
          ? "Choose the account the money moved from."
          : "Choose the account the money moved in.",
    };
  }

  const accounts = await db
    .select({
      id: financeAccounts.id,
      type: financeAccounts.type,
      currency: financeAccounts.currency,
    })
    .from(financeAccounts)
    .where(
      and(
        inArray(
          financeAccounts.id,
          settledAccountId ? [accountId, settledAccountId] : [accountId],
        ),
        eq(financeAccounts.userId, ctx.ownerId),
      ),
    );
  const account = accounts.find((a) => a.id === accountId);
  if (!account) return { ok: false, error: "That account no longer exists." };
  if (settledAccountId && type !== "transaction") {
    const target = accounts.find((a) => a.id === settledAccountId);
    if (!target) return { ok: false, error: "That account no longer exists." };
    const invalid = validateCounterpart(type, account, target);
    if (invalid) return { ok: false, error: invalid };
  }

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
    if (!category) {
      return { ok: false, error: "That category no longer exists." };
    }
  }

  // Bills dropped into the dialog were uploaded already; saving claims them.
  // One that belongs to another transaction, or to nobody here, is refused
  // rather than moved.
  const attachmentIds = [
    ...new Set(formData.getAll("attachmentIds").map(String).filter(Boolean)),
  ];
  if (attachmentIds.length > 0) {
    const owned = await db
      .select({
        id: financeAttachments.id,
        transactionId: financeAttachments.transactionId,
      })
      .from(financeAttachments)
      .where(
        and(
          inArray(financeAttachments.id, attachmentIds),
          eq(financeAttachments.userId, ctx.ownerId),
        ),
      );
    const claimable = owned.filter(
      (a) => a.transactionId === null || a.transactionId === id,
    );
    if (claimable.length !== attachmentIds.length) {
      return {
        ok: false,
        error: "A bill is no longer available. Remove it and upload it again.",
      };
    }
    // The cap applies to bills being added. A transaction already over a
    // since-lowered limit keeps its bills and stays editable; it just can't
    // take more until it is back under.
    const settings = await getBillUploadSettings();
    const added = claimable.filter((a) => a.transactionId === null).length;
    if (added > 0 && attachmentIds.length > settings.maxFiles) {
      return {
        ok: false,
        error: `A transaction can have up to ${settings.maxFiles} bills.`,
      };
    }
  }

  // Left uncategorised: file it the way this merchant was filed before.
  if (!twoLeg && !categoryId) {
    const [suggestion] = await suggestMany(ctx.ownerId, [
      { counterparty, description, direction, accountType: account.type },
    ]);
    categoryId = suggestion?.[1] ?? null;
  }

  const values = {
    type,
    accountId,
    settledAccountId,
    instrumentId,
    categoryId,
    direction,
    amount: value,
    currency: account.currency,
    occurredAt,
    description,
    counterparty,
    reference,
    notes,
    balanceAfter,
    status: "confirmed" as const,
  };

  const rawScope = optional(formData, "scope");
  const choice = parseScopeChoice(rawScope);
  if (rawScope && !choice) {
    return { ok: false, error: "Choose Personal or Family." };
  }

  let result: ActionResult;
  let removedBills: string[] = [];
  try {
    result = await db.transaction(async (tx): Promise<ActionResult> => {
      // Read in the transaction that writes the row, so a Family row is
      // bound to the family the owner is in as it commits.
      const scopeContext = await loadScopeContext(tx, ctx.ownerId, [accountId]);
      const shape = { accountId, type, direction };
      if (!id) {
        const decided = sharingFor(scopeContext, shape, choice);
        if (!decided.ok) return { ok: false, error: decided.error };
        await tx.insert(financeTransactions).values({
          id: targetId,
          userId: ctx.ownerId,
          source: "manual",
          ...values,
          ...decided.sharing,
        });
        await postToBalance(tx, ctx.ownerId, values, 1);
        await claimBills(tx, ctx.ownerId, targetId, attachmentIds);
        return { ok: true };
      }

      const [existing] = await tx
        .select()
        .from(financeTransactions)
        .where(
          and(
            eq(financeTransactions.id, id),
            eq(financeTransactions.userId, ctx.ownerId),
          ),
        )
        .for("update");
      if (!existing) {
        return { ok: false, error: "That transaction no longer exists." };
      }
      if (existing.status === "awaiting_approval") {
        return { ok: false, error: AWAITING_APPROVAL_MESSAGE };
      }
      // The form works in rupees; its amount would be read as rupees.
      if (existing.currency !== BASE_CURRENCY) {
        return {
          ok: false,
          error: `This is still in ${existing.currency}. Convert it to INR on the sheet first.`,
        };
      }
      // A confirmed row keeps its scope unless the owner passes one; a row
      // being confirmed from review resolves it fresh.
      const decided = sharingFor(
        scopeContext,
        { ...shape, balanceCheck: existing.balanceCheck },
        choice,
        existing,
      );
      if (!decided.ok) return { ok: false, error: decided.error };
      await postToBalance(tx, ctx.ownerId, existing, -1);
      await tx
        .update(financeTransactions)
        .set({
          ...values,
          ...decided.sharing,
          ...(values.amount === existing.amount ? {} : NO_CONVERSION),
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(financeTransactions.id, id),
            eq(financeTransactions.userId, ctx.ownerId),
          ),
        );
      await postToBalance(tx, ctx.ownerId, values, 1);
      // Bills taken out in the dialog are deleted once this commits.
      const dropped = await tx
        .select({ id: financeAttachments.id })
        .from(financeAttachments)
        .where(
          and(
            eq(financeAttachments.transactionId, id),
            eq(financeAttachments.userId, ctx.ownerId),
            attachmentIds.length > 0
              ? notInArray(financeAttachments.id, attachmentIds)
              : undefined,
          ),
        );
      removedBills = dropped.map((row) => row.id);
      await claimBills(tx, ctx.ownerId, id, attachmentIds);
      return { ok: true };
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      return {
        ok: false,
        error: `Reference ${reference} is already recorded on this account.`,
      };
    }
    throw error;
  }
  if (!result.ok) return result;
  await deleteBills(ctx.ownerId, removedBills);
  if (filedByHand) {
    await learnRules(ctx.ownerId, [{ counterparty, description, categoryId }]);
  }

  await audit(
    ctx.user.id,
    ctx.ownerId,
    id ? "finance.transaction.updated" : "finance.transaction.created",
    "finance_transaction",
    targetId,
  );
  return done();
}

const AWAITING_APPROVAL_MESSAGE =
  "A family member's spend waits for your approval. Approve, correct or reject it on the Family page.";

/**
 * Confirms, ignores or reopens a transaction without editing it. Confirming
 * spending asks Personal or Family: `scope` is that choice, and without one
 * the account's default and then the owner's preference decide.
 */
export async function setTransactionStatus(
  id: string,
  status: FinanceTransactionStatus,
  scope?: ScopeChoice | null,
): Promise<ActionResult> {
  const ctx = await authorize("finance.transaction.status");
  if (!ctx) return { ok: false, error: ACCESS_DENIED_ERROR };

  const result = await db.transaction(async (tx): Promise<ActionResult> => {
    const [existing] = await tx
      .select()
      .from(financeTransactions)
      .where(
        and(
          eq(financeTransactions.id, id),
          eq(financeTransactions.userId, ctx.ownerId),
        ),
      )
      .for("update");
    if (!existing) {
      return { ok: false, error: "That transaction no longer exists." };
    }
    if (existing.status === status) return { ok: true };
    if (
      existing.status === "awaiting_approval" ||
      status === "awaiting_approval"
    ) {
      return { ok: false, error: AWAITING_APPROVAL_MESSAGE };
    }
    if (status === "confirmed" && !existing.accountId) {
      return {
        ok: false,
        error: "Choose its account first: edit the transaction to confirm it.",
      };
    }
    if (status === "confirmed" && existing.currency !== BASE_CURRENCY) {
      return {
        ok: false,
        error: `It is in ${existing.currency}. Convert it to INR first.`,
      };
    }

    let sharing: Sharing = PERSONAL;
    if (status === "confirmed") {
      const decided = sharingFor(
        await loadScopeContext(tx, ctx.ownerId, [existing.accountId]),
        existing,
        scope,
      );
      if (!decided.ok) return { ok: false, error: decided.error };
      sharing = decided.sharing;
    }
    await changeStatus(tx, ctx.ownerId, existing, status, sharing);
    return { ok: true };
  });
  if (!result.ok) return result;

  await audit(
    ctx.user.id,
    ctx.ownerId,
    `finance.transaction.${status}`,
    "finance_transaction",
    id,
  );
  return done();
}

/** How many rows one bulk action takes: a page of the sheet, with room. */
const BULK_MAX = 200;

/**
 * Confirms, ignores or reopens several transactions at once, as their
 * Confirm and Ignore buttons would one by one, in one database transaction.
 * A row already in that status is left alone; one without an account can't
 * be confirmed and is skipped, not failed.
 *
 * Confirming applies each row's effective scope. `scope` answers the rows
 * the rule would otherwise have to ask about (spending on an account with no
 * default, for an owner who set "Ask each time"); it never overrides a
 * default. If any such row is left unanswered, nothing is confirmed.
 */
export async function setTransactionsStatus(
  ids: string[],
  status: FinanceTransactionStatus,
  scope?: ScopeChoice | null,
): Promise<ActionResult<{ changed: number; skipped: number }>> {
  const ctx = await authorize("finance.transaction.status");
  if (!ctx) return { ok: false, error: ACCESS_DENIED_ERROR };
  const wanted = [...new Set(ids)];
  if (wanted.length === 0 || wanted.length > BULK_MAX) {
    return {
      ok: false,
      error: `Choose between 1 and ${BULK_MAX} transactions.`,
    };
  }

  const outcome = await db.transaction(
    async (tx): Promise<{ error: string } | { moved: string[] }> => {
      const existing = await tx
        .select()
        .from(financeTransactions)
        .where(
          and(
            inArray(financeTransactions.id, wanted),
            eq(financeTransactions.userId, ctx.ownerId),
          ),
        )
        .for("update");
      const movable = existing.filter(
        (row) =>
          row.status !== status &&
          // Left for the owner's Approve or Reject on the Family page.
          row.status !== "awaiting_approval" &&
          // Balances are in rupees: a row still in another currency waits.
          (status !== "confirmed" ||
            (row.accountId && row.currency === BASE_CURRENCY)),
      );
      const sharings = new Map<string, Sharing>();
      if (status === "confirmed") {
        const context = await loadScopeContext(
          tx,
          ctx.ownerId,
          movable.map((row) => row.accountId),
        );
        let undecided = 0;
        for (const row of movable) {
          const decided = sharingOrAnswer(context, row, scope);
          if (decided.ok) sharings.set(row.id, decided.sharing);
          else undecided++;
        }
        if (undecided > 0) {
          return {
            error: `${undecided} of these ${undecided === 1 ? "needs" : "need"} Personal or Family chosen before ${undecided === 1 ? "it" : "they"} can be confirmed. Choose one and confirm again.`,
          };
        }
      }
      for (const row of movable) {
        await changeStatus(
          tx,
          ctx.ownerId,
          row,
          status,
          sharings.get(row.id) ?? PERSONAL,
        );
      }
      return { moved: movable.map((row) => row.id) };
    },
  );
  if ("error" in outcome) return { ok: false, error: outcome.error };
  const changed = outcome.moved;

  for (const id of changed) {
    await audit(
      ctx.user.id,
      ctx.ownerId,
      `finance.transaction.${status}`,
      "finance_transaction",
      id,
    );
  }
  done();
  return {
    ok: true,
    data: { changed: changed.length, skipped: wanted.length - changed.length },
  };
}

/**
 * Converts transactions still in the currency their email was in to rupees,
 * at the rate for each one's day, keeping what the email said beside it.
 * This is the review step before they can be confirmed. Rows already in
 * rupees are left alone; if any rate can't be had, nothing is converted.
 */
export async function convertTransactions(
  ids: string[],
): Promise<ActionResult<{ converted: number }>> {
  const ctx = await authorize("finance.transaction.convert");
  if (!ctx) return { ok: false, error: ACCESS_DENIED_ERROR };
  const wanted = [...new Set(ids)];
  if (wanted.length === 0 || wanted.length > BULK_MAX) {
    return {
      ok: false,
      error: `Choose between 1 and ${BULK_MAX} transactions.`,
    };
  }

  const t = financeTransactions;
  const foreign = await db
    .select({
      id: t.id,
      amount: t.amount,
      currency: t.currency,
      occurredAt: t.occurredAt,
    })
    .from(t)
    .where(
      and(
        inArray(t.id, wanted),
        eq(t.userId, ctx.ownerId),
        ne(t.currency, BASE_CURRENCY),
      ),
    );
  if (foreign.length === 0) {
    return { ok: false, error: "None of these is in another currency." };
  }

  // Rates are fetched before the database transaction: a slow rate service
  // must not hold row locks.
  const convert = ledgerConverter();
  const ledgers = await Promise.all(
    foreign.map((row) =>
      convert(row.currency, row.amount, financeDayKey(row.occurredAt)),
    ),
  );
  const failed = ledgers.find((l): l is string => typeof l === "string");
  if (failed) return { ok: false, error: failed };

  const converted = await db.transaction(async (tx) => {
    const moved: string[] = [];
    for (const [index, row] of foreign.entries()) {
      const ledger = ledgers[index] as LedgerAmount;
      const [existing] = await tx
        .select()
        .from(t)
        .where(
          and(
            eq(t.id, row.id),
            eq(t.userId, ctx.ownerId),
            // Changed since it was read: leave it for another try.
            eq(t.currency, row.currency),
            eq(t.amount, row.amount),
          ),
        )
        .for("update");
      if (!existing) continue;
      const next = { ...ledger, currency: BASE_CURRENCY };
      await postToBalance(tx, ctx.ownerId, existing, -1);
      await tx
        .update(t)
        .set({ ...next, updatedAt: new Date() })
        .where(eq(t.id, row.id));
      await postToBalance(tx, ctx.ownerId, { ...existing, ...next }, 1);
      moved.push(row.id);
    }
    return moved;
  });

  for (const id of converted) {
    await audit(
      ctx.user.id,
      ctx.ownerId,
      "finance.transaction.converted",
      "finance_transaction",
      id,
    );
  }
  done();
  return { ok: true, data: { converted: converted.length } };
}

export async function deleteTransaction(id: string): Promise<ActionResult> {
  const ctx = await authorize("finance.transaction.delete");
  if (!ctx) return { ok: false, error: ACCESS_DENIED_ERROR };

  // The rows cascade with the transaction; the stored files need removing too.
  const bills = await db
    .select({ id: financeAttachments.id })
    .from(financeAttachments)
    .where(
      and(
        eq(financeAttachments.transactionId, id),
        eq(financeAttachments.userId, ctx.ownerId),
      ),
    );

  const result = await db.transaction(async (tx): Promise<ActionResult> => {
    const [deleted] = await tx
      .delete(financeTransactions)
      .where(
        and(
          eq(financeTransactions.id, id),
          eq(financeTransactions.userId, ctx.ownerId),
        ),
      )
      .returning();
    if (!deleted) {
      return { ok: false, error: "That transaction no longer exists." };
    }
    await postToBalance(tx, ctx.ownerId, deleted, -1);
    return { ok: true };
  });
  if (!result.ok) return result;
  await deleteBills(
    ctx.ownerId,
    bills.map((bill) => bill.id),
  );

  await audit(
    ctx.user.id,
    ctx.ownerId,
    "finance.transaction.deleted",
    "finance_transaction",
    id,
  );
  return done();
}

/**
 * Removes a bill that was uploaded in the dialog but not saved yet. One that
 * is already on a transaction is removed by saving the transaction without
 * it instead, so closing the dialog unsaved never loses it.
 */
export async function discardBill(id: string): Promise<ActionResult> {
  const ctx = await authorize("finance.attachment.discard");
  if (!ctx) return { ok: false, error: ACCESS_DENIED_ERROR };

  const [bill] = await db
    .select({ id: financeAttachments.id })
    .from(financeAttachments)
    .where(
      and(
        eq(financeAttachments.id, id),
        eq(financeAttachments.userId, ctx.ownerId),
        isNull(financeAttachments.transactionId),
      ),
    );
  if (!bill) return { ok: true };
  await deleteBills(ctx.ownerId, [id]);
  return { ok: true };
}
