import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { user } from "@/lib/db/schema/auth";
import { financeTransactions } from "@/lib/db/schema/finance";
import { formatMoney } from "@/lib/finance/model";
import { newFinanceTransactionId } from "@/lib/ids";
import { latestTransactionsFor } from "./overview-data";

let owner: string;

beforeEach(async () => {
  owner = randomUUID();
  await db
    .insert(user)
    .values({ id: owner, name: "Test User", email: `${owner}@example.com` });
});

describe("latestTransactionsFor", () => {
  it("keeps the currency of an import still waiting for review", async () => {
    // An imported card charge in dollars that has not been converted yet.
    const id = newFinanceTransactionId();
    await db.insert(financeTransactions).values({
      id,
      userId: owner,
      direction: "debit",
      amount: 20_00,
      currency: "USD",
      status: "needs_review",
      source: "gmail",
      occurredAt: new Date("2026-11-07T10:00:00Z"),
      description: "APPLE MEDIA SERVICES",
    });

    const [row] = await latestTransactionsFor(owner);

    expect(row?.id).toBe(id);
    expect(row?.currency).toBe("USD");
    // The overview formats with the row's own currency, never rupees.
    const shown = formatMoney(row.amount, row.currency);
    expect(shown).not.toContain("₹");
    expect(shown).toBe(formatMoney(20_00, "USD"));
  });

  it("returns rupee rows as INR", async () => {
    await db.insert(financeTransactions).values({
      id: newFinanceTransactionId(),
      userId: owner,
      direction: "debit",
      amount: 486_00,
      occurredAt: new Date("2026-11-07T10:00:00Z"),
      description: "Swiggy",
    });

    const [row] = await latestTransactionsFor(owner);

    expect(row?.currency).toBe("INR");
  });
});
