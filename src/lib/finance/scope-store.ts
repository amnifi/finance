import { and, eq, inArray } from "drizzle-orm";
import type { DbTransaction, db } from "@/lib/db";
import { member } from "@/lib/db/schema/auth";
import {
  type FinanceFamilyDefault,
  financeAccounts,
  financePreferences,
} from "@/lib/db/schema/finance";
import {
  readFamilySharingState,
  sharingOffMessage,
} from "@/lib/family/sharing";
import {
  decideSharing,
  type EffectiveScope,
  effectiveScope,
  type ScopeChoice,
  type SharingDecision,
} from "./scope";

type Executor = typeof db | DbTransaction;

/** What decides a new row's scope, read once per action. */
export type ScopeContext = {
  /** The family sharing is live for: null when the owner is in none, and
   * also while Family sharing is off, which then behaves as "no family". */
  familyId: string | null;
  /** The refusal for an explicit Family request when the owner is in a
   * family whose sharing is off; null otherwise. */
  sharingOff: string | null;
  familyDefault: FinanceFamilyDefault;
  /** `default_scope` of each account asked about; null follows the preference. */
  accountDefaults: Map<string, ScopeChoice | null>;
};

/**
 * Loads the owner's family, preference and the defaults of `accountIds`. Run
 * it inside the transaction that writes the rows, so the family the rows are
 * bound to is the one the owner is in as they commit.
 */
export async function loadScopeContext(
  x: Executor,
  ownerId: string,
  accountIds: readonly (string | null)[] = [],
): Promise<ScopeContext> {
  const ids = [...new Set(accountIds.filter((id): id is string => !!id))];
  // One after another: inside a transaction these share a single connection.
  const [mine] = await x
    .select({ familyId: member.organizationId })
    .from(member)
    .where(eq(member.userId, ownerId))
    .limit(1);
  const [prefs] = await x
    .select({ familyDefault: financePreferences.familyDefault })
    .from(financePreferences)
    .where(eq(financePreferences.userId, ownerId));
  const accounts =
    ids.length === 0
      ? []
      : await x
          .select({
            id: financeAccounts.id,
            defaultScope: financeAccounts.defaultScope,
          })
          .from(financeAccounts)
          .where(
            and(
              inArray(financeAccounts.id, ids),
              eq(financeAccounts.userId, ownerId),
            ),
          );
  // Fresh and inside `x`: the switch is read as the rows commit.
  const state = await readFamilySharingState(mine?.familyId ?? null, x);
  return {
    familyId: state.enabled ? (mine?.familyId ?? null) : null,
    sharingOff:
      mine?.familyId && !state.enabled ? sharingOffMessage(state) : null,
    familyDefault: prefs?.familyDefault ?? "ask",
    accountDefaults: new Map(accounts.map((a) => [a.id, a.defaultScope])),
  };
}

/** The scope `row` takes under `context`, for a row on `accountId`. */
export function scopeFor(
  context: ScopeContext,
  row: Parameters<typeof effectiveScope>[0]["row"] & {
    accountId: string | null;
  },
  choice?: ScopeChoice | null,
): EffectiveScope {
  return effectiveScope({
    choice,
    accountDefault: row.accountId
      ? (context.accountDefaults.get(row.accountId) ?? null)
      : null,
    familyDefault: context.familyDefault,
    familyId: context.familyId,
    sharingOff: context.sharingOff,
    row,
  });
}

/**
 * The sharing a row takes when it is saved as confirmed, or an error the
 * person should read. `existing` is the stored row being edited, if any.
 */
export function sharingFor(
  context: ScopeContext,
  row: Parameters<typeof scopeFor>[1],
  choice?: ScopeChoice | null,
  existing?: Parameters<typeof decideSharing>[0]["existing"],
): SharingDecision {
  return decideSharing({
    choice,
    accountDefault: row.accountId
      ? (context.accountDefaults.get(row.accountId) ?? null)
      : null,
    familyDefault: context.familyDefault,
    familyId: context.familyId,
    sharingOff: context.sharingOff,
    row,
    existing,
  });
}

/**
 * `sharingFor`, with `answer` as the reply to a question the rule would
 * otherwise have to ask. Bulk paths use it: one answer for many rows covers
 * the ones that needed asking and never overrides an account's own default.
 */
export function sharingOrAnswer(
  context: ScopeContext,
  row: Parameters<typeof scopeFor>[1],
  answer: ScopeChoice | null | undefined,
): SharingDecision {
  const ruled = sharingFor(context, row);
  return ruled.ok || !answer ? ruled : sharingFor(context, row, answer);
}
