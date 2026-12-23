import type {
  FinanceFamilyDefault,
  FinanceTransactionDirection,
  FinanceTransactionScope,
  FinanceTransactionStatus,
  FinanceTransactionType,
} from "@/lib/db/schema/finance";

/**
 * Whether a transaction is Personal (private to its owner) or Family (shared
 * with the family the owner was in when they marked it).
 *
 * Scope is visibility only: nothing here, and nothing that applies a scope,
 * touches a balance. Every path that confirms or creates a confirmed
 * transaction resolves its scope through `effectiveScope`, so a manual save,
 * a review, the batch sheet, the assistant and Gmail auto-confirm all agree.
 */

export type ScopeChoice = FinanceTransactionScope;

/** What a transaction row stores: `family` and a family id go together. */
export type Sharing =
  | { scope: "personal"; sharedFamilyId: null }
  | { scope: "family"; sharedFamilyId: string };

export const PERSONAL: Sharing = { scope: "personal", sharedFamilyId: null };

export type EffectiveScope =
  | { kind: "personal" }
  | { kind: "family"; familyId: string }
  | { kind: "needs_choice" };

/**
 * Ordinary spending: money out to someone else. Income, transfers, card bill
 * settlements and balance reconciliations stay Personal in this release:
 * sharing income would expose what someone earns, and the others are moves
 * between the owner's own accounts, not spending.
 */
export function isOrdinarySpending(row: {
  type: FinanceTransactionType;
  direction: FinanceTransactionDirection;
  /** A balance check's reconciliation row (`finance_transactions.balance_check`). */
  balanceCheck?: boolean | null;
}): boolean {
  return (
    row.type === "transaction" && row.direction === "debit" && !row.balanceCheck
  );
}

export type ScopeInput = {
  /** What the person picked for this row, if they did. */
  choice?: ScopeChoice | null;
  /** The account's `default_scope`; null follows the person's preference. */
  accountDefault: ScopeChoice | null;
  familyDefault: FinanceFamilyDefault;
  /** The family sharing is live for, or null when the owner is in none or
   * Family sharing is off (the two behave alike: everything is Personal). */
  familyId: string | null;
  /** Why `familyId` is null though the owner is in a family: the refusal an
   * explicit Family request gets while sharing is off. */
  sharingOff?: string | null;
  row: Parameters<typeof isOrdinarySpending>[0];
};

/**
 * The scope a transaction takes when it is confirmed:
 *
 * 1. Not ordinary spending, or the owner has no family: Personal.
 * 2. An explicit choice wins.
 * 3. Otherwise the account's default.
 * 4. Otherwise the owner's preference; `ask` means they must choose.
 */
export function effectiveScope(input: ScopeInput): EffectiveScope {
  const { familyId } = input;
  if (!familyId || !isOrdinarySpending(input.row)) return { kind: "personal" };
  const picked =
    input.choice ??
    input.accountDefault ??
    (input.familyDefault === "ask" ? null : input.familyDefault);
  if (picked === null) return { kind: "needs_choice" };
  return picked === "family"
    ? { kind: "family", familyId }
    : { kind: "personal" };
}

/**
 * Refuses an explicit choice that cannot be honoured, so a request for
 * Family on a transfer, or by someone in no family, fails loudly instead of
 * quietly saving Personal. Null when the choice is fine or absent.
 */
export function choiceError(
  choice: ScopeChoice | null | undefined,
  row: ScopeInput["row"],
  familyId: string | null,
  sharingOff?: string | null,
): string | null {
  if (choice !== "family") return null;
  if (sharingOff) return sharingOff;
  if (!familyId) return NOT_IN_FAMILY_MESSAGE;
  if (!isOrdinarySpending(row)) {
    return "Only spending can be shared with the family. Transfers, card bills and income stay Personal.";
  }
  return null;
}

export const NOT_IN_FAMILY_MESSAGE =
  "You aren't in a family, so this can only be Personal.";

export const NEEDS_CHOICE_MESSAGE =
  "Choose Personal or Family for this spending.";

/** The columns to store for a resolved scope; `needs_choice` has none. */
export function sharingOf(
  effective: Exclude<EffectiveScope, { kind: "needs_choice" }>,
): Sharing {
  return effective.kind === "family"
    ? { scope: "family", sharedFamilyId: effective.familyId }
    : PERSONAL;
}

/** Parses a form or tool value into a choice; anything else is "no choice". */
export function parseScopeChoice(value: unknown): ScopeChoice | null {
  return value === "personal" || value === "family" ? value : null;
}

export type ReclassifyRow = {
  type: FinanceTransactionType;
  direction: FinanceTransactionDirection;
  balanceCheck?: boolean | null;
  status: FinanceTransactionStatus;
  scope: FinanceTransactionScope;
  sharedFamilyId: string | null;
};

export type Eligibility =
  | "change"
  | "not_spending"
  | "not_confirmed"
  | "already";

/**
 * What a bulk reclassification would do to one row. Marking Family on a row
 * already Family in an older family counts as a change: it rebinds to the
 * current family, the explicit re-mark that moving families requires.
 */
export function reclassifyEligibility(
  row: ReclassifyRow,
  target: ScopeChoice,
  familyId: string | null,
): Eligibility {
  if (!isOrdinarySpending(row)) return "not_spending";
  if (row.status !== "confirmed") return "not_confirmed";
  if (target === "personal") {
    return row.scope === "personal" ? "already" : "change";
  }
  return row.scope === "family" && row.sharedFamilyId === familyId
    ? "already"
    : "change";
}

export type SharingDecision =
  | { ok: true; sharing: Sharing }
  | { ok: false; error: string };

/**
 * The sharing to store when a row is confirmed or saved as confirmed.
 *
 * A row that is already confirmed keeps its scope across an edit unless the
 * owner passes a choice (or the edit makes it something that cannot be
 * shared), so changing a payee never silently flips who can see it. Everything
 * else, including a row coming back from review, resolves through
 * `effectiveScope`. A row bound to an earlier family keeps that binding: only
 * an explicit choice rebinds it to the family the owner is in now.
 */
export function decideSharing(
  input: ScopeInput & {
    existing?: {
      status: FinanceTransactionStatus;
      scope: FinanceTransactionScope;
      sharedFamilyId: string | null;
    } | null;
  },
): SharingDecision {
  const refused = choiceError(
    input.choice,
    input.row,
    input.familyId,
    input.sharingOff,
  );
  if (refused) return { ok: false, error: refused };

  const { existing } = input;
  if (existing?.status === "confirmed" && !input.choice) {
    // The check constraint ties `family` to a family id, so both hold or
    // neither does.
    if (
      !isOrdinarySpending(input.row) ||
      existing.scope !== "family" ||
      !existing.sharedFamilyId
    ) {
      return { ok: true, sharing: PERSONAL };
    }
    return {
      ok: true,
      sharing: { scope: "family", sharedFamilyId: existing.sharedFamilyId },
    };
  }

  const effective = effectiveScope(input);
  if (effective.kind === "needs_choice") {
    return { ok: false, error: NEEDS_CHOICE_MESSAGE };
  }
  return { ok: true, sharing: sharingOf(effective) };
}
