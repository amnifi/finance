import { db } from "@/lib/db";
import type { FinanceFamilyDefault } from "@/lib/db/schema/finance";
import { getFamilyFor } from "@/lib/family/access";
import { familySharingState } from "@/lib/family/sharing";
import type { ScopeChoice } from "./scope";
import { loadScopeContext } from "./scope-store";

/**
 * What the Finance screens need to offer Personal and Family: the owner's
 * family, their default and each account's, or null for someone in no family
 * (the screens then offer Personal only). Plain data, safe to hand to the
 * client.
 *
 * While Family sharing is off (the site's switch or the family's own) this is
 * null, exactly like someone in no family, so every Personal/Family control
 * stays hidden. The Family page passes `includeOff` to still show and edit
 * the person's own settings, which take effect when sharing is on.
 */
export type FamilyScope = {
  /** False only for a scope loaded with `includeOff`: sharing is switched
   * off, so nothing is offered. */
  sharingEnabled: boolean;
  familyId: string;
  familyName: string;
  memberCount: number;
  familyDefault: FinanceFamilyDefault;
  /** `default_scope` by account id; absent or null follows `familyDefault`. */
  accountDefaults: Record<string, ScopeChoice | null>;
  /** The other people in the family, for the sharing sheet. */
  members: { id: string; name: string }[];
};

export async function loadFamilyScope(
  ownerId: string,
  accounts: readonly { id: string; defaultScope: ScopeChoice | null }[],
  options: { includeOff?: boolean } = {},
): Promise<FamilyScope | null> {
  const [family, context] = await Promise.all([
    getFamilyFor(ownerId),
    loadScopeContext(db, ownerId),
  ]);
  if (!family) return null;
  const state = await familySharingState(family.familyId);
  if (!state.enabled && !options.includeOff) return null;
  return {
    sharingEnabled: state.enabled,
    familyId: family.familyId,
    familyName: family.name,
    memberCount: family.members.length,
    familyDefault: context.familyDefault,
    accountDefaults: Object.fromEntries(
      accounts.map((a) => [a.id, a.defaultScope]),
    ),
    members: family.members
      .filter((m) => m.userId !== ownerId)
      .map((m) => ({ id: m.userId, name: m.name })),
  };
}
