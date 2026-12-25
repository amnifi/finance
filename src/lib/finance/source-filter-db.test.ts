import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { actAs } from "@/lib/actions";
import { db } from "@/lib/db";
import { user } from "@/lib/db/schema/auth";
import {
  financeAccounts,
  financeTransactionSourceEnum,
  financeTransactions,
} from "@/lib/db/schema/finance";
import { newFinanceAccountId, newFinanceTransactionId } from "@/lib/ids";
import { runTool } from "./assistant-tools";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

it("narrows a search, and its totals, to how a transaction was recorded", async () => {
  const id = randomUUID();
  const [owner] = await db
    .insert(user)
    .values({ id, name: "Owner", email: `${id}@example.com`, role: "admin" })
    .returning();
  const accountId = newFinanceAccountId();
  await db
    .insert(financeAccounts)
    .values({ id: accountId, userId: id, type: "savings", name: "Main" });
  await db.insert(financeTransactions).values(
    financeTransactionSourceEnum.enumValues.map((source) => ({
      id: newFinanceTransactionId(),
      userId: id,
      accountId,
      direction: "debit" as const,
      amount: 10_000,
      occurredAt: new Date(),
      description: source,
      source,
    })),
  );
  const search = async (input: Record<string, unknown>) =>
    actAs(owner, () => runTool("search_transactions", input, { ownerId: id }));

  expect(JSON.parse((await search({})).content).matching).toBe(3);
  for (const source of financeTransactionSourceEnum.enumValues) {
    const found = JSON.parse((await search({ source })).content);
    expect(found.matching).toBe(1);
    expect(
      found.transactions.map((t: { description: string }) => t.description),
    ).toEqual([source]);
  }
  expect((await search({ source: "bank" })).error).toBe(true);
});
