import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { user } from "@/lib/db/schema/auth";
import {
  type FinanceAccountShareLevel,
  financeAccountShare,
  financeAccounts,
} from "@/lib/db/schema/finance";

/** One member's access to one of the owner's accounts. No grant is Hidden. */
export type AccountGrant = {
  granteeId: string;
  granteeName: string;
  level: FinanceAccountShareLevel;
  showBalance: boolean;
};

/**
 * The grants the owner has given on their own accounts, by account id. Only
 * the owner ever reads these: a grantee's view of what they were given is the
 * Family book's business.
 */
export async function loadAccountGrants(
  ownerId: string,
): Promise<Map<string, AccountGrant[]>> {
  const rows = await db
    .select({
      accountId: financeAccountShare.accountId,
      granteeId: financeAccountShare.granteeId,
      granteeName: user.name,
      level: financeAccountShare.level,
      showBalance: financeAccountShare.showBalance,
    })
    .from(financeAccountShare)
    .innerJoin(
      financeAccounts,
      eq(financeAccountShare.accountId, financeAccounts.id),
    )
    .innerJoin(user, eq(financeAccountShare.granteeId, user.id))
    .where(eq(financeAccounts.userId, ownerId))
    .orderBy(user.name);
  const byAccount = new Map<string, AccountGrant[]>();
  for (const { accountId, ...grant } of rows) {
    byAccount.set(accountId, [...(byAccount.get(accountId) ?? []), grant]);
  }
  return byAccount;
}
