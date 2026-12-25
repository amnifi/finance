import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { user } from "@/lib/db/schema/auth";
import {
  type FinanceMailbox,
  financeAccounts,
  financeTransactions,
} from "@/lib/db/schema/finance";
import { newFinanceAccountId, newFinanceTransactionId } from "@/lib/ids";
import { emptySyncStats, runQueries } from "./mail-automation";
import { importMail } from "./mail-importer";
import { cardSideNote } from "./settlement-match";

vi.mock("./mail-importer", () => ({ importMail: vi.fn() }));

/** One imported credit waiting for review, on an account of its own. */
async function seedImported(notes: string | null = null) {
  const owner = randomUUID();
  await db
    .insert(user)
    .values({ id: owner, name: "Test User", email: `${owner}@example.com` });
  const accountId = newFinanceAccountId();
  await db.insert(financeAccounts).values({
    id: accountId,
    userId: owner,
    type: "savings",
    name: "Salary",
  });
  const id = newFinanceTransactionId();
  await db.insert(financeTransactions).values({
    id,
    userId: owner,
    accountId,
    direction: "credit",
    amount: 50_000,
    occurredAt: new Date("2026-10-30T06:09:00Z"),
    description: "Refund",
    status: "needs_review",
    source: "gmail",
    notes,
  });
  return { owner, id };
}

/** The transaction's status after an auto-confirming rule imported it. */
async function statusAfter(
  sender: string | null,
  senders: string[],
  notes?: string,
) {
  const { owner, id } = await seedImported(notes);
  vi.mocked(importMail).mockResolvedValue({
    scanned: 1,
    imported: 1,
    skipped: 0,
    failed: 0,
    alreadyRead: 0,
    more: false,
    transactionIds: [id],
    verifiedSenders: sender ? { [id]: sender } : {},
    error: null,
  });
  await runQueries(
    { id: "mb1", userId: owner } as FinanceMailbox,
    [{ id: "q", name: "q", gmailQuery: "q", autoConfirm: true, senders }],
    emptySyncStats(),
  );
  const [row] = await db
    .select({ status: financeTransactions.status })
    .from(financeTransactions)
    .where(eq(financeTransactions.id, id));
  return row.status;
}

describe("confirming without review", () => {
  beforeEach(() => vi.mocked(importMail).mockReset());

  it("confirms mail proven to come from a sender the rule names", async () => {
    expect(await statusAfter("alerts@bank.example", ["bank.example"])).toBe(
      "confirmed",
    );
  });

  it("holds mail whose sender could not be verified", async () => {
    expect(await statusAfter(null, ["bank.example"])).toBe("needs_review");
  });

  it("holds verified mail from anyone else", async () => {
    expect(await statusAfter("x@evil.example", ["bank.example"])).toBe(
      "needs_review",
    );
  });

  it("holds everything when the rule names no sender", async () => {
    expect(await statusAfter("alerts@bank.example", [])).toBe("needs_review");
  });

  it("holds a payment whose card side is already confirmed", async () => {
    expect(
      await statusAfter(
        "alerts@bank.example",
        ["bank.example"],
        cardSideNote("needs_review"),
      ),
    ).toBe("needs_review");
  });
});
