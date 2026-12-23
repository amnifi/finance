import { createHash } from "node:crypto";
import { and, desc, eq, gte, inArray, lt, ne } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { type ActionResult, impersonatorId } from "@/lib/actions";
import { ACCESS_DENIED_ERROR, requireApp } from "@/lib/app-access";
import { recordAudit } from "@/lib/audit";
import { type DbTransaction, db } from "@/lib/db";
import { member, user } from "@/lib/db/schema/auth";
import {
  type FinanceAccountType,
  financeAccountShare,
  financeAccounts,
  financeCategories,
  financeTransactions,
} from "@/lib/db/schema/finance";
import { BASE_CURRENCY } from "@/lib/finance/currencies";
import { addDays, parseDay } from "@/lib/finance/cycle";
import { changeStatus } from "@/lib/finance/ledger";
import {
  FINANCE_TIME_ZONE,
  financeDayKey,
  isDeposit,
} from "@/lib/finance/model";
import { isOrdinarySpending } from "@/lib/finance/scope";
import { newFinanceTransactionId } from "@/lib/ids";
import { consumeRateLimit } from "@/lib/rate-limit";
import { wallClockToUtc } from "@/lib/wall-clock";
import { auditFamilyDenied, type FamilyCaller, familyIdOf } from "./access";
import type { PersonRef } from "./finance-queries";
import { FamilyError, lockFamily } from "./membership";
import { cancelPendingSpends } from "./pending-spends";
import {
  familySharingState,
  readFamilySharingState,
  sharingOffMessage,
} from "./sharing";

/**
 * A member spending on another member's account, from submission to the
 * owner's decision.
 *
 * The pending row is a normal transaction in the account OWNER's ledger:
 * status `awaiting_approval`, scope `family` bound to the family it was made
 * in, `spent_by_user_id` the submitter, an ordinary debit on the granted
 * account, no category (the submitter never sees the owner's catalog).
 * Nothing posts until approval; `changeStatus` posts only on the approval
 * path, so neither the generic Confirm, the bulk form nor the Gmail
 * automation can confirm one.
 *
 * Every operation here follows one order: take the family's lock, then the
 * row's, then (on approval) the account's. The family lock is the one a
 * removal, a grant change and a family deletion hold too, so a submission is
 * never decided while the permission it depends on is being taken away, and
 * two approvals of one row run one after the other: the second finds it
 * already confirmed and posts nothing. Plain server functions: the Family
 * route's actions and phase 6's tools both call them with the verified
 * caller, and each re-checks everything itself.
 */

const DESCRIPTION_MAX = 80;
/** Ten crore rupees: above any one spend, below anything a bigint minds. */
const AMOUNT_MAX_RUPEES = 100_000_000;

export const SPEND_SUBMIT_LIMIT = { max: 30, windowSeconds: 3600 };

const NOT_ALLOWED =
  "You can't add family spending to that account. Ask its owner for Can use.";
const NOT_PENDING =
  "That spend isn't waiting for approval any more. Refresh the page.";
const CHANGED = "This spend changed since you opened it — review it again.";
const STALE =
  "That spend can't be approved any more: its submitter no longer has Can use on the account. It has been removed.";

const fail = (error: string): ActionResult<never> => ({ ok: false, error });

/** Runs `work`; a deliberate refusal becomes a failed result, anything else a
 * generic one (logged, never shown). */
async function attempt<T>(work: () => Promise<ActionResult<T>>) {
  try {
    return await work();
  } catch (error) {
    if (error instanceof FamilyError) return fail(error.message);
    console.error("[family] unexpected spend failure", error);
    return fail("Something went wrong. Try again.");
  }
}

/** Audit for a spend: the ledger owner is the entry's user, the caller its
 * actor. Ids only: never the amount, the description or a name. */
async function auditSpend(
  actorId: string,
  ownerId: string,
  action: string,
  id: string,
  metadata: Record<string, unknown>,
) {
  const impersonatedBy = await impersonatorId();
  await recordAudit({
    actorType: "user",
    actorId,
    userId: ownerId,
    action,
    targetType: "finance_transaction",
    targetId: id,
    metadata: { ...metadata, ...(impersonatedBy ? { impersonatedBy } : {}) },
  });
}

/** Spending can go on money held or a card, never a deposit or a loan. */
function canTakeSpending(type: FinanceAccountType): boolean {
  return !isDeposit(type) && type !== "loan";
}

function toMinor(rupees: number): number | null {
  if (!Number.isFinite(rupees) || rupees <= 0 || rupees > AMOUNT_MAX_RUPEES) {
    return null;
  }
  const minor = Math.round(rupees * 100);
  return minor > 0 ? minor : null;
}

function toInstant(day: string): Date | null {
  const parsed = parseDay(day);
  if (!parsed) return null;
  return wallClockToUtc(`${parsed}T12:00`, FINANCE_TIME_ZONE) as Date | null;
}

function cleanDescription(value: string): string | null {
  const text = value.trim();
  return text && text.length <= DESCRIPTION_MAX ? text : null;
}

const DESCRIPTION_ERROR = `Describe the spend in up to ${DESCRIPTION_MAX} characters.`;
const AMOUNT_ERROR = "Enter an amount more than zero.";
const DATE_ERROR = "Enter the day it happened.";

// ---------------------------------------------------------------------------
// in-transaction checks
// ---------------------------------------------------------------------------

async function isMember(
  tx: DbTransaction,
  familyId: string,
  userId: string,
): Promise<boolean> {
  const [row] = await tx
    .select({ id: member.id })
    .from(member)
    .where(and(eq(member.organizationId, familyId), eq(member.userId, userId)))
    .limit(1);
  return Boolean(row);
}

/** Whether `granteeId` holds Can use on `accountId` from `familyId`'s owner. */
async function holdsUse(
  tx: DbTransaction,
  familyId: string,
  accountId: string,
  granteeId: string,
): Promise<boolean> {
  const [grant] = await tx
    .select({ level: financeAccountShare.level })
    .from(financeAccountShare)
    .where(
      and(
        eq(financeAccountShare.familyId, familyId),
        eq(financeAccountShare.accountId, accountId),
        eq(financeAccountShare.granteeId, granteeId),
      ),
    );
  return grant?.level === "use";
}

type LockedSpend = typeof financeTransactions.$inferSelect;

/**
 * A fingerprint of everything an owner reads before approving: who spent,
 * on which account, how much, when and what for. The owner passes back the
 * one they reviewed and approval compares it under the row lock, so an edit
 * the submitter makes after the owner opened it (or after the model listed
 * it) can never post unseen. A hash of the content rather than `updated_at`:
 * that column is stamped at millisecond precision, so two changes in one
 * tick could share a value, while the content cannot.
 */
export function spendVersion(
  row: {
    accountId: string | null;
    spentByUserId: string | null;
    amount: number;
    currency: string;
    occurredAt: Date;
    description: string;
  },
  /** The ids of the rows the owner was shown as possible duplicates. They
   * are part of what was reviewed: one that turns up afterwards changes the
   * version, so approval can't post past a match the owner never saw. */
  duplicateIds: readonly string[] = [],
): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        row.accountId,
        row.spentByUserId,
        row.amount,
        row.currency,
        row.occurredAt.toISOString(),
        row.description,
        ...(duplicateIds.length > 0 ? [[...duplicateIds].sort()] : []),
      ]),
    )
    .digest("hex")
    .slice(0, 32);
}

/** A row on the owner's own ledger that may be the same purchase as a
 * pending spend: already recorded by Gmail, or by the owner. */
export type PossibleDuplicate = {
  id: string;
  /** `YYYY-MM-DD`. */
  date: string;
  /** Rupees. */
  amount: number;
  description: string;
  status: "confirmed" | "needs_review";
};

/** How far apart, in days, two records of one charge may be dated. */
const DUPLICATE_DAYS = 2;

type PendingFacts = Pick<
  LockedSpend,
  "id" | "userId" | "accountId" | "amount" | "occurredAt" | "currency"
>;

/**
 * Likely duplicates of a pending spend on the owner's ledger: an ordinary
 * debit on the same account for the same amount, dated within two days,
 * confirmed or waiting for review, and not the pending row itself. A card
 * charge the owner (or Gmail) already recorded would otherwise post twice.
 */
async function findDuplicates(
  x: DbTransaction | typeof db,
  row: PendingFacts,
): Promise<(PossibleDuplicate & { spentByUserId: string | null })[]> {
  if (!row.accountId) return [];
  const day = financeDayKey(row.occurredAt);
  const start = wallClockToUtc(
    `${addDays(day, -DUPLICATE_DAYS)}T00:00`,
    FINANCE_TIME_ZONE,
  ) as Date | null;
  const end = wallClockToUtc(
    `${addDays(day, DUPLICATE_DAYS + 1)}T00:00`,
    FINANCE_TIME_ZONE,
  ) as Date | null;
  if (!start || !end) return [];
  const t = financeTransactions;
  const found = await x
    .select()
    .from(t)
    .where(
      and(
        eq(t.userId, row.userId),
        eq(t.accountId, row.accountId),
        eq(t.amount, row.amount),
        eq(t.currency, row.currency),
        eq(t.type, "transaction"),
        eq(t.direction, "debit"),
        eq(t.balanceCheck, false),
        inArray(t.status, ["confirmed", "needs_review"]),
        ne(t.id, row.id),
        gte(t.occurredAt, start),
        lt(t.occurredAt, end),
      ),
    )
    .orderBy(desc(t.occurredAt), desc(t.id));
  return found.map((r) => ({
    id: r.id,
    date: financeDayKey(r.occurredAt),
    amount: r.amount / 100,
    description: r.description,
    status: r.status as "confirmed" | "needs_review",
    spentByUserId: r.spentByUserId,
  }));
}

/**
 * Locks the family and then the pending row `id` on `ledgerOwnerId`'s ledger
 * (or, for the submitter, any ledger), returning it only while it is still
 * awaiting approval and bound to a family. `who` says whose door this is:
 * the owner's or the submitter's.
 */
async function lockPending(
  tx: DbTransaction,
  id: string,
  who: { owner: string } | { submitter: string },
): Promise<LockedSpend | null> {
  const t = financeTransactions;
  const [peek] = await tx
    .select({ familyId: t.sharedFamilyId })
    .from(t)
    .where(
      and(
        eq(t.id, id),
        eq(t.status, "awaiting_approval"),
        "owner" in who
          ? eq(t.userId, who.owner)
          : eq(t.spentByUserId, who.submitter),
      ),
    );
  if (!peek?.familyId) return null;
  await lockFamily(tx, peek.familyId);
  const [row] = await tx
    .select()
    .from(t)
    .where(
      and(
        eq(t.id, id),
        eq(t.status, "awaiting_approval"),
        "owner" in who
          ? eq(t.userId, who.owner)
          : eq(t.spentByUserId, who.submitter),
      ),
    )
    .for("update");
  return row?.sharedFamilyId === peek.familyId ? row : null;
}

/**
 * Whether the facts the submission rests on still hold: owner and submitter
 * both still in the bound family, and the submitter's Can use on the
 * account. Read after the locks, so nothing can change under it.
 */
async function stillValid(tx: DbTransaction, row: LockedSpend) {
  const familyId = row.sharedFamilyId;
  const submitter = row.spentByUserId;
  if (!familyId || !submitter || !row.accountId) return false;
  return (
    (await isMember(tx, familyId, row.userId)) &&
    (await isMember(tx, familyId, submitter)) &&
    (await holdsUse(tx, familyId, row.accountId, submitter))
  );
}

// ---------------------------------------------------------------------------
// the submitter
// ---------------------------------------------------------------------------

/** Refuses new or changed spending while sharing is off. Pending rows are
 * kept, and withdrawing or rejecting them stays open: those only remove. */
async function sharingOffFor(
  tx: DbTransaction,
  familyId: string | null,
): Promise<ActionResult<never> | null> {
  const state = await readFamilySharingState(familyId, tx);
  return state.enabled ? null : fail(sharingOffMessage(state));
}

export type SubmitSpendInput = {
  accountId: string;
  /** Rupees. */
  amount: number;
  /** `YYYY-MM-DD`. */
  date: string;
  description: string;
};

/**
 * Submits an ordinary expense on another member's account for that owner to
 * approve. Needs a current Can use grant from a member of the caller's own
 * family. Returns the pending row's id.
 */
export async function submitSpend(
  caller: FamilyCaller,
  input: SubmitSpendInput,
): Promise<ActionResult<{ id: string }>> {
  if (!(await requireApp(caller, "finance", "family.spend.submit"))) {
    return fail(ACCESS_DENIED_ERROR);
  }
  const amount = toMinor(input.amount);
  if (amount === null) return fail(AMOUNT_ERROR);
  const occurredAt = toInstant(input.date);
  if (!occurredAt) return fail(DATE_ERROR);
  const description = cleanDescription(input.description);
  if (!description) return fail(DESCRIPTION_ERROR);

  const limit = await consumeRateLimit(
    `family.spend.submit:${caller.id}`,
    SPEND_SUBMIT_LIMIT.max,
    SPEND_SUBMIT_LIMIT.windowSeconds,
  );
  if (!limit.allowed) {
    return fail(
      `Too many spends submitted. Try again in ${Math.ceil(limit.retryAfterSeconds / 60)} minutes.`,
    );
  }

  const outcome = await attempt(() =>
    db.transaction(async (tx) => {
      const familyId = await familyIdOf(caller.id, tx);
      if (!familyId) return fail(NOT_ALLOWED);
      await lockFamily(tx, familyId);
      const off = await sharingOffFor(tx, familyId);
      if (off) return off;
      // Read again under the lock: a removal holds it while it ends the seat.
      if (!(await isMember(tx, familyId, caller.id))) return fail(NOT_ALLOWED);

      const [account] = await tx
        .select({
          id: financeAccounts.id,
          ownerId: financeAccounts.userId,
          type: financeAccounts.type,
          currency: financeAccounts.currency,
        })
        .from(financeAccounts)
        .where(eq(financeAccounts.id, input.accountId));
      if (
        !account ||
        account.ownerId === caller.id ||
        !(await isMember(tx, familyId, account.ownerId)) ||
        !(await holdsUse(tx, familyId, account.id, caller.id))
      ) {
        return fail(NOT_ALLOWED);
      }
      if (
        !canTakeSpending(account.type) ||
        account.currency !== BASE_CURRENCY
      ) {
        return fail("That account can't take family spending.");
      }

      const id = newFinanceTransactionId();
      await tx.insert(financeTransactions).values({
        id,
        userId: account.ownerId,
        accountId: account.id,
        type: "transaction",
        direction: "debit",
        amount,
        currency: BASE_CURRENCY,
        occurredAt,
        description,
        status: "awaiting_approval",
        scope: "family",
        sharedFamilyId: familyId,
        spentByUserId: caller.id,
        source: "manual",
      });
      return {
        ok: true as const,
        data: { id, familyId, ownerId: account.ownerId, accountId: account.id },
      };
    }),
  );
  if (!outcome.ok) {
    if (outcome.error === NOT_ALLOWED) {
      await auditFamilyDenied(caller, "family.spend.submit", {
        accountId: input.accountId,
      });
    }
    return outcome;
  }
  const { id, familyId, ownerId, accountId } = outcome.data;
  await auditSpend(caller.id, ownerId, "family.spend.submitted", id, {
    familyId,
    accountId,
  });
  return { ok: true, data: { id } };
}

export type EditSpendInput = {
  /** Rupees. */
  amount?: number;
  /** `YYYY-MM-DD`. */
  date?: string;
  description?: string;
};

/**
 * Changes a submission the caller made, while it is still pending, both
 * people are still in the family and the Can use grant is current. Only the
 * fields passed change.
 */
export async function editPendingSpend(
  caller: FamilyCaller,
  id: string,
  changes: EditSpendInput,
): Promise<ActionResult> {
  if (!(await requireApp(caller, "finance", "family.spend.edit"))) {
    return fail(ACCESS_DENIED_ERROR);
  }
  const patch: Partial<typeof financeTransactions.$inferInsert> = {};
  if (changes.amount !== undefined) {
    const amount = toMinor(changes.amount);
    if (amount === null) return fail(AMOUNT_ERROR);
    patch.amount = amount;
  }
  if (changes.date !== undefined) {
    const at = toInstant(changes.date);
    if (!at) return fail(DATE_ERROR);
    patch.occurredAt = at;
  }
  if (changes.description !== undefined) {
    const description = cleanDescription(changes.description);
    if (!description) return fail(DESCRIPTION_ERROR);
    patch.description = description;
  }

  const outcome = await attempt(() =>
    db.transaction(async (tx) => {
      const row = await lockPending(tx, id, { submitter: caller.id });
      if (!row) return fail(NOT_PENDING);
      const off = await sharingOffFor(tx, row.sharedFamilyId);
      if (off) return off;
      if (!(await stillValid(tx, row))) return fail(NOT_PENDING);
      await tx
        .update(financeTransactions)
        .set({ ...patch, updatedAt: new Date() })
        .where(eq(financeTransactions.id, row.id));
      return {
        ok: true as const,
        data: { ownerId: row.userId, familyId: row.sharedFamilyId },
      };
    }),
  );
  if (!outcome.ok) return outcome;
  await auditSpend(caller.id, outcome.data.ownerId, "family.spend.edited", id, {
    familyId: outcome.data.familyId,
    fields: Object.keys(changes).filter(
      (key) => changes[key as keyof EditSpendInput] !== undefined,
    ),
  });
  return { ok: true };
}

/** Takes back a submission the caller made, while it is still pending. */
export async function withdrawPendingSpend(
  caller: FamilyCaller,
  id: string,
): Promise<ActionResult> {
  if (!(await requireApp(caller, "finance", "family.spend.withdraw"))) {
    return fail(ACCESS_DENIED_ERROR);
  }
  const outcome = await attempt(() =>
    db.transaction(async (tx) => {
      const row = await lockPending(tx, id, { submitter: caller.id });
      if (!row) return fail(NOT_PENDING);
      if (!(await stillValid(tx, row))) return fail(NOT_PENDING);
      await tx
        .delete(financeTransactions)
        .where(eq(financeTransactions.id, row.id));
      return {
        ok: true as const,
        data: { ownerId: row.userId, familyId: row.sharedFamilyId },
      };
    }),
  );
  if (!outcome.ok) return outcome;
  await auditSpend(
    caller.id,
    outcome.data.ownerId,
    "family.spend.withdrawn",
    id,
    { familyId: outcome.data.familyId },
  );
  return { ok: true };
}

// ---------------------------------------------------------------------------
// the owner
// ---------------------------------------------------------------------------

/**
 * What the owner decides when a pending spend looks already recorded:
 * approve it anyway (it posts, the other row stays), or link it to the
 * existing row (that row becomes the Family spend and the pending one is
 * removed without posting, so nothing is counted twice).
 */
export type DuplicateChoice =
  | { action: "approve_anyway" }
  | { action: "link"; transactionId: string };

const DUPLICATE_CHOICE_NEEDED =
  "This looks like it was already recorded on your account. Choose Approve anyway, or link it to the existing entry, then try again.";
const NOT_A_DUPLICATE =
  "That entry isn't a likely duplicate of this spend any more. Refresh the page.";
const CANT_LINK =
  "That entry can't be linked: it must be a confirmed ordinary spend on this account. Confirm it first, or approve anyway.";

export type ApproveSpendInput = {
  /** What to do about likely duplicates; required when there are any. */
  duplicate?: DuplicateChoice;
  /** One of the owner's own categories. */
  categoryId?: string | null;
  description?: string;
  /** Rupees. */
  amount?: number;
};

/**
 * Approves a spend on the caller's own account: verifies, under locks, that
 * it is still pending and that its submitter is still in the family with Can
 * use, then confirms it through `changeStatus` so it posts to the balance
 * exactly once, all in one database transaction. The spender stays on
 * record. Corrections (category, description, amount) are applied first, so
 * what posts is what the owner approved.
 *
 * `reviewedVersion` must match the row as it is now, read under the row lock;
 * if the submitter edited it after the owner looked, nothing posts.
 *
 * Racing calls serialise on the family lock; whichever comes second finds
 * the row confirmed (or gone, or cancelled) and posts nothing.
 */
export async function approveSpend(
  caller: FamilyCaller,
  id: string,
  /** The `version` the owner reviewed, from the pending list. */
  reviewedVersion: string,
  corrections: ApproveSpendInput = {},
): Promise<ActionResult> {
  if (!(await requireApp(caller, "finance", "family.spend.approve"))) {
    return fail(ACCESS_DENIED_ERROR);
  }
  const patch: Partial<typeof financeTransactions.$inferInsert> = {};
  if (corrections.amount !== undefined) {
    const amount = toMinor(corrections.amount);
    if (amount === null) return fail(AMOUNT_ERROR);
    patch.amount = amount;
  }
  if (corrections.description !== undefined) {
    const description = cleanDescription(corrections.description);
    if (!description) return fail(DESCRIPTION_ERROR);
    patch.description = description;
  }

  const outcome = await attempt(() =>
    db.transaction(async (tx) => {
      const row = await lockPending(tx, id, { owner: caller.id });
      if (!row) return fail(NOT_PENDING);
      const familyId = row.sharedFamilyId as string;
      const off = await sharingOffFor(tx, familyId);
      if (off) return off;
      const duplicates = await findDuplicates(tx, row);
      if (
        spendVersion(
          row,
          duplicates.map((d) => d.id),
        ) !== reviewedVersion
      ) {
        return fail(CHANGED);
      }
      if (!(await stillValid(tx, row))) {
        // The facts it rested on are gone: remove it rather than leave it
        // for someone to approve later. Committed, not rolled back.
        await cancelPendingSpends(tx, { familyId, id: row.id }, "stale");
        return { ok: false as const, error: STALE };
      }

      // Under the same locks as the post below: a likely duplicate needs an
      // explicit choice, and linking replaces posting.
      const choice = corrections.duplicate;
      if (duplicates.length > 0 && !choice) {
        return fail(DUPLICATE_CHOICE_NEEDED);
      }
      if (choice?.action === "link") {
        const match = duplicates.find((d) => d.id === choice.transactionId);
        if (!match) return fail(NOT_A_DUPLICATE);
        const [existing] = await tx
          .select()
          .from(financeTransactions)
          .where(
            and(
              eq(financeTransactions.id, match.id),
              eq(financeTransactions.userId, caller.id),
            ),
          )
          .for("update");
        if (!existing) return fail(CANT_LINK);
        if (
          existing.status !== "confirmed" ||
          existing.accountId !== row.accountId ||
          !isOrdinarySpending(existing) ||
          (existing.spentByUserId &&
            existing.spentByUserId !== row.spentByUserId)
        ) {
          return fail(CANT_LINK);
        }
        // Already posted, so no balance moves: the existing row becomes the
        // Family spend, bound to this family and attributed to the submitter,
        // and the pending row goes without ever posting.
        await tx
          .update(financeTransactions)
          .set({
            scope: "family",
            sharedFamilyId: familyId,
            spentByUserId: row.spentByUserId,
            updatedAt: new Date(),
          })
          .where(eq(financeTransactions.id, existing.id));
        await tx
          .delete(financeTransactions)
          .where(eq(financeTransactions.id, row.id));
        return {
          ok: true as const,
          data: {
            familyId,
            submittedBy: row.spentByUserId,
            corrected: [] as string[],
            linkedTo: existing.id as string | null,
            acknowledged: false,
          },
        };
      }

      if (corrections.categoryId) {
        const [category] = await tx
          .select({ id: financeCategories.id })
          .from(financeCategories)
          .where(
            and(
              eq(financeCategories.id, corrections.categoryId),
              eq(financeCategories.userId, caller.id),
            ),
          );
        if (!category) return fail("That category no longer exists.");
        patch.categoryId = category.id;
      } else if (corrections.categoryId === null) {
        patch.categoryId = null;
      }

      const [account] = await tx
        .select({
          type: financeAccounts.type,
          currency: financeAccounts.currency,
        })
        .from(financeAccounts)
        .where(
          and(
            eq(financeAccounts.id, row.accountId as string),
            eq(financeAccounts.userId, caller.id),
          ),
        );
      if (!account || account.currency !== BASE_CURRENCY) {
        return fail("That account can't take this spend.");
      }

      const corrected = { ...row, ...patch } as LockedSpend;
      if (Object.keys(patch).length > 0) {
        await tx
          .update(financeTransactions)
          .set({ ...patch, updatedAt: new Date() })
          .where(eq(financeTransactions.id, row.id));
      }
      await changeStatus(
        tx,
        caller.id,
        corrected,
        "confirmed",
        { scope: "family", sharedFamilyId: familyId },
        true,
      );
      return {
        ok: true as const,
        data: {
          familyId,
          submittedBy: row.spentByUserId,
          corrected: Object.keys(patch),
          linkedTo: null as string | null,
          acknowledged: duplicates.length > 0,
        },
      };
    }),
  );
  if (!outcome.ok) return outcome;
  if (outcome.data.linkedTo) {
    await auditSpend(caller.id, caller.id, "family.spend.linked", id, {
      familyId: outcome.data.familyId,
      submittedBy: outcome.data.submittedBy,
      linkedTo: outcome.data.linkedTo,
    });
    return { ok: true };
  }
  await auditSpend(caller.id, caller.id, "family.spend.approved", id, {
    familyId: outcome.data.familyId,
    submittedBy: outcome.data.submittedBy,
    corrected: outcome.data.corrected,
    ...(outcome.data.acknowledged ? { duplicateAcknowledged: true } : {}),
  });
  return { ok: true };
}

/**
 * Rejects a spend on the caller's own account. The row is deleted, not kept
 * as an ignored one: it never posted, and an "ignored" row would stay in the
 * owner's ledger carrying someone else's spending and no purpose. The audit
 * entry is the record, and the submitter simply sees it leave their list.
 */
export async function rejectSpend(
  caller: FamilyCaller,
  id: string,
): Promise<ActionResult> {
  if (!(await requireApp(caller, "finance", "family.spend.reject"))) {
    return fail(ACCESS_DENIED_ERROR);
  }
  const outcome = await attempt(() =>
    db.transaction(async (tx) => {
      const row = await lockPending(tx, id, { owner: caller.id });
      if (!row) return fail(NOT_PENDING);
      await tx
        .delete(financeTransactions)
        .where(eq(financeTransactions.id, row.id));
      return {
        ok: true as const,
        data: { familyId: row.sharedFamilyId, submittedBy: row.spentByUserId },
      };
    }),
  );
  if (!outcome.ok) return outcome;
  await auditSpend(caller.id, caller.id, "family.spend.rejected", id, {
    familyId: outcome.data.familyId,
    submittedBy: outcome.data.submittedBy,
  });
  return { ok: true };
}

// ---------------------------------------------------------------------------
// reads
// ---------------------------------------------------------------------------

export type PendingSpend = {
  id: string;
  /** `YYYY-MM-DD`. */
  date: string;
  /** Rupees. */
  amount: number;
  description: string;
  account: { id: string; name: string };
  owner: PersonRef;
  submittedBy: PersonRef;
  /** What the owner reviewed; pass it back to `approveSpend`. */
  version: string;
  /** Rows on the owner's ledger that may be this same purchase, so approving
   * would post it twice. Filled only for the owner's list; when it isn't
   * empty, approval needs a choice (`DuplicateChoice`). */
  possibleDuplicates?: PossibleDuplicate[];
};

/**
 * Spends waiting on `side`: the caller's own submissions (`submitter`) or
 * those on the caller's accounts (`owner`). A row is returned only while its
 * facts still hold (both in the bound family, Can use current), so a stale
 * one is never offered for approval even before cleanup removes it.
 */
async function pendingFor(
  caller: FamilyCaller,
  side: "submitter" | "owner",
  action: string,
): Promise<ActionResult<PendingSpend[]>> {
  if (!(await requireApp(caller, "finance", action))) {
    return fail(ACCESS_DENIED_ERROR);
  }
  const familyId = await familyIdOf(caller.id);
  if (!familyId) return { ok: true, data: [] };

  const t = financeTransactions;
  const ownerSeat = alias(member, "pending_owner_seat");
  const submitterSeat = alias(member, "pending_submitter_seat");
  const ownerUser = alias(user, "pending_owner");
  const submitterUser = alias(user, "pending_submitter");
  const rows = await db
    .select({
      id: t.id,
      occurredAt: t.occurredAt,
      amount: t.amount,
      description: t.description,
      accountId: financeAccounts.id,
      accountName: financeAccounts.name,
      currency: t.currency,
      ownerId: ownerUser.id,
      ownerName: ownerUser.name,
      submitterId: submitterUser.id,
      submitterName: submitterUser.name,
    })
    .from(t)
    .innerJoin(financeAccounts, eq(financeAccounts.id, t.accountId))
    .innerJoin(ownerUser, eq(ownerUser.id, t.userId))
    .innerJoin(submitterUser, eq(submitterUser.id, t.spentByUserId))
    .innerJoin(
      ownerSeat,
      and(
        eq(ownerSeat.userId, t.userId),
        eq(ownerSeat.organizationId, familyId),
      ),
    )
    .innerJoin(
      submitterSeat,
      and(
        eq(submitterSeat.userId, t.spentByUserId),
        eq(submitterSeat.organizationId, familyId),
      ),
    )
    .innerJoin(
      financeAccountShare,
      and(
        eq(financeAccountShare.accountId, t.accountId),
        eq(financeAccountShare.granteeId, t.spentByUserId),
        eq(financeAccountShare.familyId, familyId),
        eq(financeAccountShare.level, "use"),
      ),
    )
    .where(
      and(
        eq(t.status, "awaiting_approval"),
        eq(t.sharedFamilyId, familyId),
        side === "owner"
          ? eq(t.userId, caller.id)
          : eq(t.spentByUserId, caller.id),
      ),
    )
    .orderBy(desc(t.occurredAt), desc(t.id));
  const duplicates = new Map<string, PossibleDuplicate[]>();
  if (side === "owner") {
    for (const row of rows) {
      const found = await findDuplicates(db, {
        id: row.id,
        userId: caller.id,
        accountId: row.accountId,
        amount: row.amount,
        occurredAt: row.occurredAt,
        currency: row.currency,
      });
      duplicates.set(
        row.id,
        found.map(({ spentByUserId: _spentBy, ...rest }) => rest),
      );
    }
  }
  return {
    ok: true,
    data: rows.map((row) => ({
      id: row.id,
      date: financeDayKey(row.occurredAt),
      amount: row.amount / 100,
      description: row.description,
      account: { id: row.accountId, name: row.accountName },
      owner: { id: row.ownerId, name: row.ownerName },
      submittedBy: { id: row.submitterId, name: row.submitterName },
      version: spendVersion(
        {
          accountId: row.accountId,
          spentByUserId: row.submitterId,
          amount: row.amount,
          currency: row.currency,
          occurredAt: row.occurredAt,
          description: row.description,
        },
        (duplicates.get(row.id) ?? []).map((d) => d.id),
      ),
      ...(side === "owner"
        ? { possibleDuplicates: duplicates.get(row.id) ?? [] }
        : {}),
    })),
  };
}

/** The caller's own submissions still waiting for an owner. */
export function listMyPendingSpends(caller: FamilyCaller) {
  return pendingFor(caller, "submitter", "family.spend.list_mine");
}

/** Spends on the caller's accounts waiting for the caller's decision. */
export function listSpendsAwaitingMe(caller: FamilyCaller) {
  return pendingFor(caller, "owner", "family.spend.list_awaiting");
}

/** The accounts the caller may submit spending on: a current Can use grant,
 * from an owner still in the family, on an account that takes spending. */
export async function listSpendableAccounts(
  caller: FamilyCaller,
): Promise<ActionResult<{ id: string; name: string; owner: PersonRef }[]>> {
  if (!(await requireApp(caller, "finance", "family.spend.accounts"))) {
    return fail(ACCESS_DENIED_ERROR);
  }
  const familyId = await familyIdOf(caller.id);
  if (!familyId) return { ok: true, data: [] };
  const state = await familySharingState(familyId);
  if (!state.enabled) return fail(sharingOffMessage(state));
  const ownerSeat = alias(member, "spendable_owner_seat");
  const ownerUser = alias(user, "spendable_owner");
  const rows = await db
    .select({
      id: financeAccounts.id,
      name: financeAccounts.name,
      type: financeAccounts.type,
      currency: financeAccounts.currency,
      ownerId: ownerUser.id,
      ownerName: ownerUser.name,
    })
    .from(financeAccountShare)
    .innerJoin(
      financeAccounts,
      eq(financeAccounts.id, financeAccountShare.accountId),
    )
    .innerJoin(ownerUser, eq(ownerUser.id, financeAccounts.userId))
    .innerJoin(
      ownerSeat,
      and(
        eq(ownerSeat.userId, financeAccounts.userId),
        eq(ownerSeat.organizationId, familyId),
      ),
    )
    .where(
      and(
        eq(financeAccountShare.granteeId, caller.id),
        eq(financeAccountShare.familyId, familyId),
        eq(financeAccountShare.level, "use"),
      ),
    )
    .orderBy(ownerUser.name, financeAccounts.name);
  return {
    ok: true,
    data: rows
      .filter(
        (row) => canTakeSpending(row.type) && row.currency === BASE_CURRENCY,
      )
      .map((row) => ({
        id: row.id,
        name: row.name,
        owner: { id: row.ownerId, name: row.ownerName },
      })),
  };
}
