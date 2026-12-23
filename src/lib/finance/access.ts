import { requireApp } from "@/lib/app-access";

/**
 * The gate for anything that edits Finance: the caller needs the Finance app,
 * and the resources they act on are always their own ledger. Nothing is
 * delegated to another account, so `ownerId` is the caller.
 */
export async function requireFinanceAccess(
  user: { id: string; role?: string | null },
  action: string,
): Promise<{ ownerId: string } | null> {
  if (!(await requireApp(user, "finance", action))) return null;
  return { ownerId: user.id };
}
