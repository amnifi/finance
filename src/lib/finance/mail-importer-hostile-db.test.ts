import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { user } from "@/lib/db/schema/auth";
import {
  type FinanceMailbox,
  financeAccounts,
  financeEmailImports,
  financeMailboxes,
  financeTransactions,
} from "@/lib/db/schema/finance";
import type { GmailMessageDetail } from "@/lib/google/gmail";
import { newFinanceAccountId } from "@/lib/ids";
import { aiExtractTransactions } from "./ai";
import { AI_LIMITS, aiLimitReached } from "./ai-limit";
import { importMail } from "./mail-importer";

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

function message(
  html: string,
  extra: Partial<GmailMessageDetail> = {},
): GmailMessageDetail {
  const id = randomUUID();
  return {
    id,
    threadId: id,
    from: "Bank <alerts@bank.example>",
    to: "",
    cc: "",
    subject: "Alert",
    date: "2026-10-30T06:09:00.000Z",
    snippet: "",
    unread: true,
    hasAttachment: false,
    labelIds: [],
    messageIdHeader: `<${id}@bank.example>`,
    text: null,
    html,
    attachments: [],
    verifiedFrom: "alerts@bank.example",
    ...extra,
  };
}

async function seed(): Promise<FinanceMailbox> {
  const owner = randomUUID();
  await db
    .insert(user)
    .values({ id: owner, name: "Test User", email: `${owner}@example.com` });
  await db.insert(financeAccounts).values({
    id: newFinanceAccountId(),
    userId: owner,
    type: "savings",
    name: "Salary",
    last4: "1234",
  });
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
  return mailbox;
}

/** What the model would answer; `fields` lets one email's answer be hostile. */
function answers(fields: Record<string, Record<string, unknown>> = {}) {
  vi.mocked(aiExtractTransactions).mockImplementation(
    async (emails) =>
      new Map(
        emails.map((e) => [
          e.id,
          {
            id: e.id,
            transaction: true,
            amount: "500",
            currency: "INR",
            direction: "debit",
            date: "2026-10-30T11:39",
            account_last4: "1234",
            description: "Shop",
            ...fields[e.id],
          },
        ]),
      ),
  );
}

const BODY = "<p>Rs 500 debited from a/c XX1234</p>";

describe("importing hostile mail", () => {
  beforeEach(() => {
    vi.mocked(aiExtractTransactions).mockReset();
    answers();
  });

  it("imports past an email with an impossible character code", async () => {
    const mailbox = await seed();
    inbox.messages = [message(`${BODY}&#99999999;`), message(BODY)];
    const result = await importMail({
      ownerId: mailbox.userId,
      mailbox,
      query: "x",
    });
    expect(result.imported + result.skipped).toBe(2);
  });

  it("records an email the database refuses as failed, and reads the rest", async () => {
    const mailbox = await seed();
    const bad = message(BODY);
    const good = message(BODY);
    inbox.messages = [bad, good];
    answers({ [bad.id]: { counterparty: "Shop\u0000" } });
    vi.spyOn(console, "error").mockImplementation(() => {});

    const run = () =>
      importMail({ ownerId: mailbox.userId, mailbox, query: "x" });
    expect(await run()).toMatchObject({ imported: 1, failed: 1 });
    // Both are read now: the next run is not stuck on the bad one.
    expect(await run()).toMatchObject({ alreadyRead: 2, failed: 0 });
    const [row] = await db
      .select()
      .from(financeEmailImports)
      .where(eq(financeEmailImports.gmailMessageId, bad.id));
    expect(row).toMatchObject({ status: "failed" });
  });

  it("reports the verified sender of each transaction it made", async () => {
    const mailbox = await seed();
    inbox.messages = [message(BODY, { verifiedFrom: null })];
    const forged = await importMail({
      ownerId: mailbox.userId,
      mailbox,
      query: "x",
    });
    expect(forged.transactionIds).toHaveLength(1);
    expect(forged.verifiedSenders).toEqual({});

    await db
      .delete(financeTransactions)
      .where(eq(financeTransactions.userId, mailbox.userId));
    inbox.messages = [message(BODY)];
    const real = await importMail({
      ownerId: mailbox.userId,
      mailbox,
      query: "x",
    });
    expect(real.verifiedSenders).toEqual({
      [real.transactionIds[0]]: "alerts@bank.example",
    });
  });

  it("stops asking the AI model past the hour's limit, leaving mail unread", async () => {
    const mailbox = await seed();
    for (let i = 0; i < AI_LIMITS.mailBatch; i++) {
      await aiLimitReached("mailBatch", mailbox.userId);
    }
    inbox.messages = [message(BODY)];
    const result = await importMail({
      ownerId: mailbox.userId,
      mailbox,
      query: "x",
    });
    expect(aiExtractTransactions).not.toHaveBeenCalled();
    expect(result).toMatchObject({ imported: 0, failed: 0, more: true });
    expect(result.error).toMatch(/Try again in/);
    expect(await db.select().from(financeEmailImports)).toHaveLength(0);
  });
});
