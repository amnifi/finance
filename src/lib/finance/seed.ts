import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { financeCategories } from "@/lib/db/schema/finance";
import { newFinanceCategoryId } from "@/lib/ids";
import { planDefaultCategories } from "./default-categories";

/**
 * Adds whichever default categories the owner is missing and returns how many
 * were added. Safe to repeat; the lock keeps two concurrent runs from both
 * planning the same rows.
 */
export async function addDefaultCategories(ownerId: string): Promise<number> {
  return db.transaction(async (tx) => {
    const existing = await tx
      .select({
        id: financeCategories.id,
        parentId: financeCategories.parentId,
        kind: financeCategories.kind,
        name: financeCategories.name,
      })
      .from(financeCategories)
      .where(eq(financeCategories.userId, ownerId))
      .for("update");

    const planned = planDefaultCategories(existing, newFinanceCategoryId);
    if (planned.length > 0) {
      // One statement, parents listed before children: Postgres checks the
      // self-reference at the end of the statement, so order is not load-
      // bearing, but it keeps the rows readable in a dump.
      await tx
        .insert(financeCategories)
        .values(planned.map((c) => ({ ...c, userId: ownerId })));
    }
    return planned.length;
  });
}
