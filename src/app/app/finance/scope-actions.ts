"use server";

import { and, eq, inArray } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/lib/actions";
import { ACCESS_DENIED_ERROR } from "@/lib/app-access";
import { db } from "@/lib/db";
import { member } from "@/lib/db/schema/auth";
import {
  type FinanceAccountShareLevel,
  type FinanceFamilyDefault,
  financeAccountShare,
  financeAccounts,
  financeFamilyDefaultEnum,
  financePreferences,
  financeTransactions,
} from "@/lib/db/schema/finance";
import { getFamilyFor } from "@/lib/family/access";
import { lockFamily } from "@/lib/family/membership";
import { cancelPendingSpends } from "@/lib/family/pending-spends";
import {
  readFamilySharingState,
  sharingOffMessage,
} from "@/lib/family/sharing";
import { audit, authorize, done } from "@/lib/finance/action-context";
import { DEFAULT_FINANCE_PREFS } from "@/lib/finance/preferences";
import {
  type Eligibility,
  NOT_IN_FAMILY_MESSAGE,
  parseScopeChoice,
  reclassifyEligibility,
  type ScopeChoice,
} from "@/lib/finance/scope";

/** Pages outside Finance that show a sharing setting. */
const SHARING_PAGES = ["/app/organization", "/app/organization/setup"] as const;

/** `done()` for a setting the Family pages also show. */
function doneEverywhere(): ActionResult {
  for (const path of SHARING_PAGES) revalidatePath(path);
  return done();
}

/** Rows one bulk reclassification takes: a screenful, so the preview is real. */
const SCOPE_BULK_MAX = 50;

export type ScopePreview = {
  target: ScopeChoice;
  /** Rows the change would apply to. */
  willChange: number;
  notSpending: number;
  notConfirmed: number;
  already: number;
  /** Ids that are not this owner's transactions. */
  missing: number;
  /** Who can see Family rows: the family and its size. Null for Personal. */
  audience: { familyName: string; memberCount: number } | null;
  /** The family the preview was for (the audience); Family needs it back on
   * apply so the confirmation is bound to who was shown. Null for Personal. */
  familyId: string | null;
};

const FAMILY_CHANGED_MESSAGE = "Your family changed — preview again.";

const idError = `Choose between 1 and ${SCOPE_BULK_MAX} transactions.`;

function tally(
  eligibility: Eligibility[],
  wanted: number,
  target: ScopeChoice,
  audience: ScopePreview["audience"],
  familyId: string | null,
): ScopePreview {
  const count = (kind: Eligibility) =>
    eligibility.filter((e) => e === kind).length;
  return {
    target,
    willChange: count("change"),
    notSpending: count("not_spending"),
    notConfirmed: count("not_confirmed"),
    already: count("already"),
    missing: wanted - eligibility.length,
    audience,
    familyId: audience ? familyId : null,
  };
}

/**
 * What changing these transactions' scope would do, changing nothing. Only
 * confirmed ordinary spending can be shared; the rest are counted so the
 * person sees why a row was left out. The audience is the family that would
 * see the rows.
 */
export async function previewTransactionScope(
  ids: string[],
  scope: ScopeChoice,
): Promise<ActionResult<ScopePreview>> {
  const ctx = await authorize("finance.transaction.scope.preview");
  if (!ctx) return { ok: false, error: ACCESS_DENIED_ERROR };
  const target = parseScopeChoice(scope);
  const wanted = [...new Set(ids)];
  if (!target) return { ok: false, error: "Choose Personal or Family." };
  if (wanted.length === 0 || wanted.length > SCOPE_BULK_MAX) {
    return { ok: false, error: idError };
  }

  const family = await getFamilyFor(ctx.ownerId);
  if (target === "family" && !family) {
    return { ok: false, error: NOT_IN_FAMILY_MESSAGE };
  }
  if (target === "family" && family) {
    const state = await readFamilySharingState(family.familyId);
    if (!state.enabled) return { ok: false, error: sharingOffMessage(state) };
  }
  const rows = await db
    .select()
    .from(financeTransactions)
    .where(
      and(
        inArray(financeTransactions.id, wanted),
        eq(financeTransactions.userId, ctx.ownerId),
      ),
    );
  return {
    ok: true,
    data: tally(
      rows.map((row) =>
        reclassifyEligibility(row, target, family?.familyId ?? null),
      ),
      wanted.length,
      target,
      target === "family" && family
        ? { familyName: family.name, memberCount: family.members.length }
        : null,
      family?.familyId ?? null,
    ),
  };
}

/**
 * Marks confirmed spending Family or Personal. Visibility only: no balance is
 * touched. Family binds each row to the family the owner is in now, so a row
 * shared with an earlier family needs this to move to the current one. Call
 * `previewTransactionScope` first; this applies exactly what that counted.
 * Family needs the `familyId` the preview returned: it is checked under the
 * family lock, so rows are never shared with a family the person wasn't shown.
 */
export async function applyTransactionScope(
  ids: string[],
  scope: ScopeChoice,
  previewedFamilyId: string | null = null,
): Promise<ActionResult<ScopePreview>> {
  const ctx = await authorize("finance.transaction.scope");
  if (!ctx) return { ok: false, error: ACCESS_DENIED_ERROR };
  const target = parseScopeChoice(scope);
  const wanted = [...new Set(ids)];
  if (!target) return { ok: false, error: "Choose Personal or Family." };
  if (wanted.length === 0 || wanted.length > SCOPE_BULK_MAX) {
    return { ok: false, error: idError };
  }

  const outcome = await db.transaction(
    async (
      tx,
    ): Promise<
      { error: string } | { preview: ScopePreview; changed: string[] }
    > => {
      const [mine] = await tx
        .select({ familyId: member.organizationId })
        .from(member)
        .where(eq(member.userId, ctx.ownerId))
        .limit(1);
      const familyId = mine?.familyId ?? null;
      if (target === "family" && !familyId) {
        return { error: NOT_IN_FAMILY_MESSAGE };
      }
      if (target === "family") {
        // Moving to Personal stays open while sharing is off: it only hides.
        const state = await readFamilySharingState(familyId, tx);
        if (!state.enabled) return { error: sharingOffMessage(state) };
      }
      // Held so the family can't be deleted or the owner leave between
      // reading it and binding rows to it.
      if (familyId) await lockFamily(tx, familyId);
      if (target === "family") {
        // Read again under the lock, and held to the audience previewed.
        const [held] = await tx
          .select({ familyId: member.organizationId })
          .from(member)
          .where(eq(member.userId, ctx.ownerId))
          .limit(1);
        if (held?.familyId !== familyId || previewedFamilyId !== familyId) {
          return { error: FAMILY_CHANGED_MESSAGE };
        }
      }
      const rows = await tx
        .select()
        .from(financeTransactions)
        .where(
          and(
            inArray(financeTransactions.id, wanted),
            eq(financeTransactions.userId, ctx.ownerId),
          ),
        )
        .for("update");
      const eligibility = rows.map((row) =>
        reclassifyEligibility(row, target, familyId),
      );
      const changing = rows.filter((_, i) => eligibility[i] === "change");
      if (changing.length > 0) {
        await tx
          .update(financeTransactions)
          .set(
            target === "family" && familyId
              ? { scope: "family", sharedFamilyId: familyId }
              : { scope: "personal", sharedFamilyId: null },
          )
          .where(
            inArray(
              financeTransactions.id,
              changing.map((row) => row.id),
            ),
          );
      }
      return {
        preview: tally(eligibility, wanted.length, target, null, null),
        changed: changing.map((row) => row.id),
      };
    },
  );
  if ("error" in outcome) return { ok: false, error: outcome.error };

  for (const id of outcome.changed) {
    await audit(
      ctx.user.id,
      ctx.ownerId,
      "finance.transaction.scope_changed",
      "finance_transaction",
      id,
      { scope: target },
    );
  }
  done();
  return { ok: true, data: outcome.preview };
}

export type ShareLevel = FinanceAccountShareLevel | "hidden";

/**
 * Sets what one member of the owner's family may do with one of the owner's
 * accounts. Hidden removes the grant. `showBalance` is a separate opt-in that
 * only goes with Can see or Can use: left out it keeps what the grant has
 * (off for a new one), so changing the level never switches a balance on.
 */
export async function setAccountShare(
  accountId: string,
  granteeId: string,
  options: { level: ShareLevel; showBalance?: boolean },
): Promise<ActionResult> {
  const ctx = await authorize("finance.account.share");
  if (!ctx) return { ok: false, error: ACCESS_DENIED_ERROR };
  const { level, showBalance } = options;
  if (level !== "hidden" && level !== "view" && level !== "use") {
    return { ok: false, error: "Choose Hidden, Can see or Can use." };
  }
  if (level === "hidden" && showBalance) {
    return {
      ok: false,
      error: "A hidden account can't show its balance. Choose Can see first.",
    };
  }
  if (granteeId === ctx.ownerId) {
    return { ok: false, error: "That account is already yours." };
  }

  const outcome = await db.transaction(
    async (tx): Promise<{ error: string } | { familyId: string }> => {
      const [mine] = await tx
        .select({ familyId: member.organizationId })
        .from(member)
        .where(eq(member.userId, ctx.ownerId))
        .limit(1);
      if (!mine) return { error: "Join or create a family to share accounts." };
      // The lock orders this with a removal: a member who leaves holds it
      // while their grants go, so a grant is never written for someone who
      // is already gone.
      await lockFamily(tx, mine.familyId);
      const [account] = await tx
        .select({ id: financeAccounts.id })
        .from(financeAccounts)
        .where(
          and(
            eq(financeAccounts.id, accountId),
            eq(financeAccounts.userId, ctx.ownerId),
          ),
        );
      if (!account) return { error: "That account no longer exists." };
      const [grantee] = await tx
        .select({ id: member.userId })
        .from(member)
        .where(
          and(
            eq(member.organizationId, mine.familyId),
            eq(member.userId, granteeId),
          ),
        );
      if (!grantee) return { error: "That person isn't in your family." };

      // Only Can use allows a spend to be submitted, so anything less ends
      // the submissions still waiting under the old grant, unposted.
      if (level !== "use") {
        await cancelPendingSpends(
          tx,
          { familyId: mine.familyId, submitterId: granteeId, accountId },
          "grant_revoked",
        );
      }
      if (level === "hidden") {
        await tx
          .delete(financeAccountShare)
          .where(
            and(
              eq(financeAccountShare.accountId, accountId),
              eq(financeAccountShare.granteeId, granteeId),
            ),
          );
        return { familyId: mine.familyId };
      }
      await tx
        .insert(financeAccountShare)
        .values({
          familyId: mine.familyId,
          accountId,
          granteeId,
          level,
          showBalance: showBalance ?? false,
        })
        .onConflictDoUpdate({
          target: [
            financeAccountShare.accountId,
            financeAccountShare.granteeId,
          ],
          set: {
            level,
            ...(showBalance === undefined ? {} : { showBalance }),
            updatedAt: new Date(),
          },
        });
      return { familyId: mine.familyId };
    },
  );
  if ("error" in outcome) return { ok: false, error: outcome.error };

  await audit(
    ctx.user.id,
    ctx.ownerId,
    "finance.account.share_changed",
    "finance_account",
    accountId,
    {
      familyId: outcome.familyId,
      granteeId,
      level,
      ...(showBalance === undefined ? {} : { showBalance }),
    },
  );
  return doneEverywhere();
}

/** Whether new spending on the account is shared; null follows the owner's preference. */
export async function setAccountDefaultScope(
  accountId: string,
  scope: ScopeChoice | null,
): Promise<ActionResult> {
  const ctx = await authorize("finance.account.default_scope");
  if (!ctx) return { ok: false, error: ACCESS_DENIED_ERROR };
  if (scope !== null && !parseScopeChoice(scope)) {
    return {
      ok: false,
      error: "Choose Family, Personal or follow your setting.",
    };
  }
  const [updated] = await db
    .update(financeAccounts)
    .set({ defaultScope: scope, updatedAt: new Date() })
    .where(
      and(
        eq(financeAccounts.id, accountId),
        eq(financeAccounts.userId, ctx.ownerId),
      ),
    )
    .returning({ id: financeAccounts.id });
  if (!updated) return { ok: false, error: "That account no longer exists." };
  await audit(
    ctx.user.id,
    ctx.ownerId,
    "finance.account.default_scope_changed",
    "finance_account",
    accountId,
    { defaultScope: scope },
  );
  return doneEverywhere();
}

/** What new spending does when its account has no default of its own. */
export async function setFamilyDefault(
  preference: FinanceFamilyDefault,
): Promise<ActionResult> {
  const ctx = await authorize("finance.preferences.save");
  if (!ctx) return { ok: false, error: ACCESS_DENIED_ERROR };
  if (!financeFamilyDefaultEnum.enumValues.includes(preference)) {
    return { ok: false, error: "Choose Family, Personal or Ask each time." };
  }
  await db
    .insert(financePreferences)
    .values({
      userId: ctx.ownerId,
      ...DEFAULT_FINANCE_PREFS,
      familyDefault: preference,
    })
    .onConflictDoUpdate({
      target: financePreferences.userId,
      set: { familyDefault: preference, updatedAt: new Date() },
    });
  await audit(
    ctx.user.id,
    ctx.ownerId,
    "finance.preferences.family_default_changed",
    "finance_preferences",
    ctx.ownerId,
    { familyDefault: preference },
  );
  return doneEverywhere();
}
