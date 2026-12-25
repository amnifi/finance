import { randomUUID } from "node:crypto";
import { asc, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { user } from "@/lib/db/schema/auth";
import {
  type FinanceMailbox,
  financeAccounts,
  financeEmailImports,
  financeMailboxes,
  financeSettlementItems,
  financeSettlements,
  financeTransactions,
} from "@/lib/db/schema/finance";
import type { GmailMessageDetail } from "@/lib/google/gmail";
import {
  newFinanceAccountId,
  newFinanceEmailImportId,
  newFinanceSettlementId,
  newFinanceSettlementItemId,
  newFinanceTransactionId,
} from "@/lib/ids";
import { aiExtractTransactions } from "./ai";
import { importMail } from "./mail-importer";
import { rematchTickedLines } from "./settlement-rematch";

const inbox = vi.hoisted(() => ({ messages: [] as unknown[] }));

vi.mock("./mailboxes", () => ({ mailboxAccessToken: async () => "token" }));
vi.mock("./ai", async (original) => ({
  ...(await original<typeof import("./ai")>()),
  aiExtractTransactions: vi.fn(),
}));
vi.mock("@/lib/google/gmail", async (original) => ({
  ...(await original<typeof import("@/lib/google/gmail")>()),
  listGmailMessageIds: async () => ({
    ids: (inbox.messages as GmailMessageDetail[]).map((m) => m.id),
    nextPageToken: null,
  }),
  getGmailMessage: async (_token: string, id: string) =>
    (inbox.messages as GmailMessageDetail[]).find((m) => m.id === id),
}));

beforeEach(() => {
  inbox.messages = [];
  vi.mocked(aiExtractTransactions).mockReset();
});

const AMOUNT = 200_000;

async function seed() {
  const owner = randomUUID();
  await db.insert(user).values({
    id: owner,
    name: "Asha Sample",
    email: `${owner}@example.com`,
  });
  const bank = newFinanceAccountId();
  const card = newFinanceAccountId();
  await db.insert(financeAccounts).values([
    {
      id: bank,
      userId: owner,
      type: "savings",
      name: "Salary",
      last4: "1234",
      balance: 1_000_000,
      createdAt: new Date("2026-01-01T00:00:00Z"),
    },
    {
      id: card,
      userId: owner,
      type: "credit_card",
      name: "Card",
      last4: "4321",
      balance: 200_000,
      createdAt: new Date("2026-01-01T00:00:00Z"),
    },
  ]);
  const [mailbox] = await db
    .insert(financeMailboxes)
    .values({
      id: randomUUID(),
      userId: owner,
      email: `${owner}@example.com`,
      refreshTokenEncrypted: "x",
      scope: "x",
    })
    .returning();
  return { owner, bank, card, mailbox };
}
type Seeded = Awaited<ReturnType<typeof seed>>;

async function seedRow(
  s: Seeded,
  accountId: string,
  extra: Partial<typeof financeTransactions.$inferInsert> = {},
) {
  const id = newFinanceTransactionId();
  await db.insert(financeTransactions).values({
    id,
    userId: s.owner,
    accountId,
    direction: "debit",
    amount: AMOUNT,
    occurredAt: new Date("2026-12-03T06:30:00Z"),
    description: "Row",
    ...extra,
  });
  return id;
}

const rowOf = async (id: string) =>
  (
    await db
      .select()
      .from(financeTransactions)
      .where(eq(financeTransactions.id, id))
  )[0];

const booksOf = (s: Seeded) =>
  db
    .select()
    .from(financeTransactions)
    .where(eq(financeTransactions.userId, s.owner))
    .orderBy(asc(financeTransactions.occurredAt), asc(financeTransactions.id));

const balanceOf = async (id: string) =>
  (await db.select().from(financeAccounts).where(eq(financeAccounts.id, id)))[0]
    .balance;

type Alert = {
  amount?: string;
  currency?: string;
  date?: string;
  last4?: string;
  description?: string;
  reference?: string;
};

/** Imports bank alerts, as the worker does; returns what the run reported. */
async function alerts(s: Seeded, ...list: Alert[]) {
  const messages = list.map((alert, i): GmailMessageDetail => {
    const id = randomUUID();
    return {
      id,
      threadId: id,
      from: "Bank <alerts@bank.example>",
      to: "",
      cc: "",
      subject: "Alert",
      date: `2026-12-03T06:${10 + i}:00.000Z`,
      snippet: "",
      unread: true,
      hasAttachment: false,
      labelIds: [],
      messageIdHeader: `<${id}@bank.example>`,
      text: null,
      html: `<p>Rs ${alert.amount ?? "2000"} debited from a/c XX${alert.last4 ?? "1234"} ${alert.description ?? "SAMPLE GYM"}</p>`,
      attachments: [],
      verifiedFrom: "alerts@bank.example",
    };
  });
  inbox.messages = messages;
  vi.mocked(aiExtractTransactions).mockImplementation(
    async (emails) =>
      new Map(
        emails.map((e) => {
          const alert = list[messages.findIndex((m) => m.id === e.id)];
          return [
            e.id,
            {
              id: e.id,
              transaction: true,
              amount: alert.amount ?? "2000",
              currency: alert.currency ?? "INR",
              direction: "debit",
              date: alert.date ?? "2026-12-03T11:40",
              account_last4: alert.last4 ?? "1234",
              description: alert.description ?? "SAMPLE GYM",
              reference: alert.reference,
            },
          ];
        }),
      ),
  );
  return importMail({ ownerId: s.owner, mailbox: s.mailbox, query: "x" });
}

const CARD_BILL = { description: "UPI-CRED CLUB card xx4321" };

/** The card's "payment received" line from its statement, confirmed. */
const confirmedCredit = (s: Seeded) =>
  seedRow(s, s.card, {
    direction: "credit",
    description: "PAYMENT RECEIVED",
    source: "statement",
    status: "confirmed",
  });

/** A card bill line ticked on a settlement sheet, with no bank alert yet. */
async function ticked(s: Seeded) {
  const id = await seedRow(s, s.bank, {
    type: "bill_settlement",
    settledAccountId: s.card,
    source: "manual",
    status: "confirmed",
    description: "Card bill",
  });
  const settlementId = newFinanceSettlementId();
  await db.insert(financeSettlements).values({
    id: settlementId,
    userId: s.owner,
    month: "2026-12",
    periodStart: new Date("2026-11-30T03:30:00Z"),
  });
  await db.insert(financeSettlementItems).values({
    id: newFinanceSettlementItemId(),
    settlementId,
    userId: s.owner,
    name: "Card bill",
    type: "bill_settlement",
    accountId: s.bank,
    targetAccountId: s.card,
    amount: AMOUNT,
    transactionId: id,
  });
  return id;
}

describe("a card credit the owner confirmed from a statement", () => {
  async function expectUntouched(s: Seeded, credit: string, payment: string) {
    expect((await rowOf(credit)).status).toBe("confirmed");
    expect(await balanceOf(s.card)).toBe(200_000);
    expect((await rowOf(payment)).notes).toContain("already confirmed");
  }

  it("stays when the bank's debit alert is imported", async () => {
    const s = await seed();
    const credit = await confirmedCredit(s);

    const result = await alerts(s, CARD_BILL);

    const [payment] = result.transactionIds;
    expect(await rowOf(payment)).toMatchObject({
      type: "bill_settlement",
      status: "needs_review",
    });
    await expectUntouched(s, credit, payment);
  });

  it("stays when the alert merges into a ticked line", async () => {
    const s = await seed();
    const payment = await ticked(s);
    const credit = await confirmedCredit(s);

    await alerts(s, CARD_BILL);

    expect((await rowOf(payment)).source).toBe("gmail");
    await expectUntouched(s, credit, payment);
    expect((await rowOf(payment)).notes).toContain("twice");
  });

  it("stays when the rematch job folds an alert into the tick", async () => {
    const s = await seed();
    const payment = await ticked(s);
    const credit = await confirmedCredit(s);
    const importId = newFinanceEmailImportId();
    await db.insert(financeEmailImports).values({
      id: importId,
      userId: s.owner,
      gmailMessageId: randomUUID(),
      receivedAt: new Date("2026-12-03T06:40:00Z"),
      status: "imported",
    });
    await seedRow(s, s.bank, {
      source: "gmail",
      emailImportId: importId,
      status: "ignored",
    });

    const done = await rematchTickedLines(new Date(), s.owner);

    expect(done).toHaveLength(1);
    await expectUntouched(s, credit, payment);
  });

  it("is still ignored when it came from mail", async () => {
    const s = await seed();
    const importId = newFinanceEmailImportId();
    await db.insert(financeEmailImports).values({
      id: importId,
      userId: s.owner,
      gmailMessageId: randomUUID(),
      receivedAt: new Date("2026-12-03T06:40:00Z"),
      status: "imported",
    });
    const credit = await seedRow(s, s.card, {
      direction: "credit",
      description: "Payment received",
      source: "gmail",
      emailImportId: importId,
      status: "confirmed",
    });

    await alerts(s, CARD_BILL);

    expect((await rowOf(credit)).status).toBe("ignored");
  });
});
