import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { and, asc, eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AiUnavailableError } from "@/lib/ai/chat";
import { db } from "@/lib/db";
import { auditLogs } from "@/lib/db/schema/audit";
import { user } from "@/lib/db/schema/auth";
import {
  financeAccounts,
  financeCreditLimitGroups,
  financeEmailImports,
  financeInstitutions,
  financeMailboxes,
  financeMailQueries,
  financeSecrets,
  financeStatementLines,
  financeStatementSources,
  financeStatements,
  financeTransactions,
} from "@/lib/db/schema/finance";
import {
  type GmailMessageDetail,
  getGmailAttachment,
  getGmailMessage,
  listGmailMessageIds,
} from "@/lib/google/gmail";
import {
  newFinanceAccountId,
  newFinanceEmailImportId,
  newFinanceStatementId,
  newFinanceStatementSourceId,
  newFinanceTransactionId,
} from "@/lib/ids";
import { AI_LIMITS, aiLimitReached } from "./ai-limit";
import { draftRow, loadDraftContext } from "./import-draft";
import { mailboxesToSync, syncMailbox } from "./mail-automation";
import { importMail } from "./mail-importer";
import { MAIL_QUEUE, STATEMENT_QUEUE } from "./mail-queue";
import { MailboxNeedsReauthError, mailboxAccessToken } from "./mailboxes";
import { createSecret, updateSecret } from "./secrets";
import { extractStatement } from "./statement-extract";
import {
  addStatementLine,
  checkSource,
  compareStatement,
  isOpenLine,
  readStatement,
  recheckStatement,
  StatementLimitError,
} from "./statement-importer";
import { matchStatement, mayBeNext, WINDOW_DAYS } from "./statement-match";
import * as statementPdf from "./statement-pdf";
import type { Statement, StatementReading } from "./statement-types";

/** Every job the queue was asked to add, in order. */
const queue = vi.hoisted(() => ({
  jobs: [] as {
    queue?: string;
    name: string;
    data: unknown;
    opts: unknown;
  }[],
  down: false,
}));

vi.mock("bullmq", () => ({
  Queue: class {
    constructor(readonly queueName: string) {}
    async add(name: string, data: unknown, opts: unknown) {
      if (queue.down) throw new Error("queue down");
      queue.jobs.push({ queue: this.queueName, name, data, opts });
    }
    async addBulk(jobs: { name: string; data: unknown; opts: unknown }[]) {
      queue.jobs.push(
        ...jobs.map((job) => ({ queue: this.queueName, ...job })),
      );
    }
    async close() {}
  },
}));
vi.mock("@/lib/redis", () => ({ createRedis: () => ({}) }));
vi.mock("./mailboxes", async (original) => ({
  ...(await original<typeof import("./mailboxes")>()),
  mailboxAccessToken: vi.fn(),
}));
vi.mock("./mail-importer", () => ({ importMail: vi.fn() }));
vi.mock("./statement-match", async (original) => {
  const actual = await original<typeof import("./statement-match")>();
  return { ...actual, matchStatement: vi.fn(actual.matchStatement) };
});
vi.mock("./statement-extract", async (original) => ({
  ...(await original<typeof import("./statement-extract")>()),
  extractStatement: vi.fn(),
}));
vi.mock("@/lib/google/gmail", async (original) => ({
  ...(await original<typeof import("@/lib/google/gmail")>()),
  listGmailMessageIds: vi.fn(),
  getGmailMessage: vi.fn(),
  getGmailAttachment: vi.fn(),
  gmailHistoryId: async () => "1",
  gmailMessagesAddedSince: async () => ({ added: false, historyId: "1" }),
}));

process.env.GOOGLE_TOKEN_ENCRYPTION_KEY = randomBytes(32).toString("base64");

const PASSWORD = "SAMP0101";
const SENDER = "statements@bank.example";

const fixture = (name: string) =>
  new Uint8Array(
    readFileSync(
      new URL(`../../../test/fixtures/statements/${name}.pdf`, import.meta.url),
    ),
  );

/** What `bank-aes256.pdf` says, as the mocked model reads it. */
const BANK: Statement = {
  periodStart: "2026-12-01",
  periodEnd: "2026-12-31",
  opening: 1_000_000,
  closing: 1_475_000,
  lines: [
    {
      position: 0,
      day: "2026-12-02",
      description: "UPI-SAMPLE STORE payment",
      reference: "612345678901",
      direction: "debit",
      amount: 25_000,
      balanceAfter: 975_000,
    },
    {
      position: 1,
      day: "2026-12-05",
      description: "NEFT SAMPLE EMPLOYER",
      reference: "N339260012345",
      direction: "credit",
      amount: 500_000,
      balanceAfter: 1_475_000,
    },
  ],
};

/** What `card-aes128.pdf` says. */
const CARD: Statement = {
  periodStart: "2026-12-01",
  periodEnd: "2026-12-31",
  opening: 200_000,
  closing: 200_000,
  lines: [
    {
      position: 0,
      day: "2026-12-03",
      description: "PAYMENT RECEIVED",
      reference: null,
      direction: "credit",
      amount: 200_000,
      balanceAfter: null,
    },
    {
      position: 1,
      day: "2026-12-04",
      description: "SAMPLE MART",
      reference: null,
      direction: "debit",
      amount: 120_050,
      balanceAfter: null,
    },
    {
      position: 2,
      day: "2026-12-09",
      description: "SAMPLE FUEL",
      reference: null,
      direction: "debit",
      amount: 79_950,
      balanceAfter: null,
    },
  ],
};

/** What a refused read keeps to show the owner. */
const READING: StatementReading = {
  readAt: "2026-12-20T06:00:00.000Z",
  lines: [
    {
      day: "2026-12-02",
      description: "SAMPLE STORE",
      direction: "debit",
      amount: 25_000,
      balanceAfter: 975_000,
      expected: null,
      problem: null,
    },
  ],
  balances: [
    {
      label: "Total Closing Balance",
      side: "closing",
      amount: 9_000_000,
      problem: "No line has this balance.",
    },
  ],
};

const inbox = new Map<string, GmailMessageDetail>();
const files = new Map<string, Uint8Array>();

function mail(
  file = "bank-aes256",
  extra: Partial<GmailMessageDetail> = {},
): GmailMessageDetail {
  const id = randomUUID();
  const message: GmailMessageDetail = {
    id,
    threadId: id,
    from: `Bank <${SENDER}>`,
    to: "",
    cc: "",
    subject: "Your statement",
    date: "2026-12-20T06:00:00.000Z",
    snippet: "",
    unread: true,
    hasAttachment: true,
    labelIds: [],
    messageIdHeader: `<${id}@bank.example>`,
    text: null,
    html: null,
    verifiedFrom: SENDER,
    attachments: [
      {
        filename: "statement.pdf",
        mimeType: "application/pdf",
        size: 4_000,
        partId: "1",
        attachmentId: `att-${id}`,
      },
    ],
    ...extra,
  };
  inbox.set(id, message);
  files.set(id, fixture(file));
  return message;
}

beforeEach(() => {
  inbox.clear();
  files.clear();
  queue.jobs.length = 0;
  queue.down = false;
  vi.mocked(listGmailMessageIds)
    .mockReset()
    .mockImplementation(async () => ({
      ids: [...inbox.keys()],
      nextPageToken: null,
    }));
  vi.mocked(getGmailMessage)
    .mockReset()
    .mockImplementation(async (_token, id) => {
      const message = inbox.get(id);
      if (!message) throw new Error("no such message");
      return message;
    });
  vi.mocked(getGmailAttachment)
    .mockReset()
    .mockImplementation(async (_token, id) => files.get(id) as Uint8Array);
  vi.mocked(extractStatement)
    .mockReset()
    .mockImplementation(async (_owner, _table, kind) => ({
      ok: true,
      statement: structuredClone(kind === "card" ? CARD : BANK),
    }));
  vi.mocked(importMail).mockReset();
  vi.mocked(mailboxAccessToken).mockReset().mockResolvedValue("token");
});

async function seedOwner(name = "Asha Sample") {
  const id = randomUUID();
  await db.insert(user).values({ id, name, email: `${id}@example.com` });
  return id;
}

async function seedAccount(
  owner: string,
  extra: Partial<typeof financeAccounts.$inferInsert> = {},
) {
  const id = newFinanceAccountId();
  await db.insert(financeAccounts).values({
    id,
    userId: owner,
    type: "savings",
    name: "Salary",
    last4: "1234",
    balance: 1_000_000,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    ...extra,
  });
  return id;
}

async function seedMailbox(owner: string) {
  const id = randomUUID();
  await db.insert(financeMailboxes).values({
    id,
    userId: owner,
    email: `${id}@example.com`,
    refreshTokenEncrypted: "x",
    scope: "x",
  });
  return id;
}

async function seedSource(
  owner: string,
  extra: Partial<typeof financeStatementSources.$inferInsert> = {},
) {
  const id = newFinanceStatementSourceId();
  await db.insert(financeStatementSources).values({
    id,
    userId: owner,
    name: SENDER,
    conditions: {
      combinator: "and",
      conditions: [{ field: "from", value: SENDER }],
    },
    ...extra,
  });
  return id;
}

/** An owner with a mailbox, a bank account, a secret and a source. */
async function setup(password = PASSWORD) {
  const owner = await seedOwner();
  const account = await seedAccount(owner);
  const mailbox = await seedMailbox(owner);
  const secret = (await createSecret(owner, { name: "Bank", value: password }))
    .id;
  const source = await seedSource(owner, { secretId: secret });
  return { owner, account, mailbox, secret, source };
}

async function seedStatement(
  setup: { owner: string; mailbox: string; source: string },
  message: GmailMessageDetail,
) {
  const id = newFinanceStatementId();
  await db.insert(financeStatements).values({
    id,
    userId: setup.owner,
    sourceId: setup.source,
    mailboxId: setup.mailbox,
    gmailMessageId: message.id,
    partId: "1",
    fileName: "statement.pdf",
    receivedAt: new Date(message.date),
    status: "reading",
  });
  return id;
}

async function seedRow(
  owner: string,
  accountId: string,
  extra: Partial<typeof financeTransactions.$inferInsert> = {},
) {
  const id = newFinanceTransactionId();
  await db.insert(financeTransactions).values({
    id,
    userId: owner,
    accountId,
    direction: "debit",
    amount: 25_000,
    occurredAt: new Date("2026-12-02T06:30:00Z"),
    description: "Store",
    ...extra,
  });
  return id;
}

const statement = async (id: string) =>
  (
    await db
      .select()
      .from(financeStatements)
      .where(eq(financeStatements.id, id))
  )[0];

const linesOf = (id: string) =>
  db
    .select()
    .from(financeStatementLines)
    .where(eq(financeStatementLines.statementId, id))
    .orderBy(asc(financeStatementLines.position));

const booksOf = (owner: string) =>
  db
    .select()
    .from(financeTransactions)
    .where(eq(financeTransactions.userId, owner))
    .orderBy(asc(financeTransactions.occurredAt));

const balanceOf = async (id: string) =>
  (await db.select().from(financeAccounts).where(eq(financeAccounts.id, id)))[0]
    .balance;

const jobsNamed = (name: string) => queue.jobs.filter((j) => j.name === name);

/** A statement row, read once. */
async function readOne(
  s: Awaited<ReturnType<typeof setup>>,
  file = "bank-aes256",
) {
  const id = await seedStatement(s, mail(file));
  await readStatement(id);
  return id;
}

describe("reading a statement", () => {
  it("adds a missing line for review and moves no balance", async () => {
    const s = await setup();
    const held = await seedRow(s.owner, s.account, {
      reference: "612345678901",
    });

    const id = await readOne(s);

    expect(await statement(id)).toMatchObject({
      status: "checked",
      error: null,
      accountId: s.account,
      periodStart: "2026-12-01",
      periodEnd: "2026-12-31",
      opening: 1_000_000,
      closing: 1_475_000,
    });
    const books = await booksOf(s.owner);
    expect(books).toHaveLength(2);
    expect(books[1]).toMatchObject({
      accountId: s.account,
      amount: 500_000,
      direction: "credit",
      status: "needs_review",
      source: "statement",
      reference: "N339260012345",
      description: "NEFT SAMPLE EMPLOYER",
    });
    expect(await linesOf(id)).toMatchObject([
      { outcome: "matched", transactionId: held, amount: 25_000 },
      { outcome: "added", transactionId: books[1].id, amount: 500_000 },
    ]);
    expect(await balanceOf(s.account)).toBe(1_000_000);
    const audit = await db.select().from(auditLogs);
    expect(audit).toMatchObject([
      {
        action: "finance.statement.checked",
        actorType: "system",
        userId: s.owner,
        targetId: id,
        metadata: { matched: 1, added: 1, unclear: 0, beforeTracking: 0 },
      },
    ]);
  });

  it("checks an HDFC card once, preserving confirmed entries and the balance", async () => {
    const s = await setup();
    const card = await seedAccount(s.owner, {
      type: "credit_card",
      name: "Card",
      last4: "4321",
    });
    await db
      .update(financeStatementSources)
      .set({ accountId: card })
      .where(eq(financeStatementSources.id, s.source));
    const existing = await seedRow(s.owner, card, { status: "confirmed" });
    const before = await booksOf(s.owner);
    const balance = await balanceOf(card);
    const heading =
      "DATE & TIME         TRANSACTION DESCRIPTION         AMOUNT        PI";
    const printed = [
      "HDFC Bank Credit Card Statement",
      "Billing Period 01 Dec, 2026 - 31 Dec, 2026",
      "PAYMENTS/CREDITS   PURCHASES/DEBIT",
      "PREVIOUS STATEMENT DUES   FINANCE CHARGES   TOTAL AMOUNT DUE",
      "C 0.00   C 0.00 + C 299.70 + C 0.00 = C 300.00",
      heading,
      "02/12/2026| 12:00   Store".padEnd(heading.indexOf("AMOUNT")) +
        "C 250.00  l",
      "03/12/2026| 10:00   UPI SHOP".padEnd(heading.indexOf("AMOUNT")) +
        "C 49.70   l",
    ];
    const pdf = vi.spyOn(statementPdf, "readPdf").mockResolvedValueOnce({
      ok: true,
      lines: printed.map((text) => ({ page: 1, text })),
    });
    try {
      const id = await readOne(s);
      expect(await statement(id)).toMatchObject({
        status: "checked",
        closing: 30000,
      });
      expect(extractStatement).not.toHaveBeenCalled();
      const transactions = await booksOf(s.owner);
      expect(transactions.find((t) => t.id === existing)).toEqual(before[0]);
      expect(transactions).toHaveLength(2);
      expect(transactions[1].status).toBe("needs_review");
      const lines = await linesOf(id);
      expect(lines).toHaveLength(2);
      await readStatement(id);
      expect(await linesOf(id)).toEqual(lines);
      expect(await booksOf(s.owner)).toEqual(transactions);
      expect(await balanceOf(card)).toBe(balance);
    } finally {
      pdf.mockRestore();
    }
  });

  it("changes nothing when read twice", async () => {
    const s = await setup();
    const id = await readOne(s);
    const before = [await booksOf(s.owner), await linesOf(id)];

    await readStatement(id);
    // The same mail found again is not a second statement.
    await checkSource(s.source, null);

    expect([await booksOf(s.owner), await linesOf(id)]).toEqual(before);
    expect(await db.select().from(financeStatements)).toHaveLength(1);
  });

  it("adds nothing when the same file reaches a second mailbox", async () => {
    const s = await setup();
    const first = await readOne(s);
    const other = { ...s, mailbox: await seedMailbox(s.owner) };

    const second = await readOne(other);

    expect(await statement(second)).toMatchObject({
      status: "duplicate",
      fileHash: null,
    });
    expect((await statement(first)).fileHash).toMatch(/^[0-9a-f]{64}$/);
    expect(await linesOf(second)).toEqual([]);
    expect(await booksOf(s.owner)).toHaveLength(2);
  });

  it("keeps one of two jobs reading the same file at the same moment", async () => {
    const s = await setup();
    const other = { ...s, mailbox: await seedMailbox(s.owner) };
    const a = await seedStatement(s, mail());
    const b = await seedStatement(other, mail());

    await Promise.all([readStatement(a), readStatement(b)]);

    const statuses = [await statement(a), await statement(b)].map(
      (row) => row.status,
    );
    expect(statuses.sort()).toEqual(["checked", "duplicate"]);
    expect(await booksOf(s.owner)).toHaveLength(2);
    expect(await db.select().from(financeStatementLines)).toHaveLength(2);
  });

  it("asks for a password when it is wrong, and reads after the secret is replaced", async () => {
    const s = await setup("not-it");
    const id = await readOne(s);
    expect(await statement(id)).toMatchObject({
      status: "needs_password",
      error: expect.stringContaining("password"),
    });
    expect(await booksOf(s.owner)).toEqual([]);
    expect(await linesOf(id)).toEqual([]);

    await updateSecret(s.owner, s.secret, { value: PASSWORD });
    await readStatement(id);

    expect(await statement(id)).toMatchObject({
      status: "checked",
      error: null,
    });
    expect(await booksOf(s.owner)).toHaveLength(2);
  });

  it("asks for a password when the source has none", async () => {
    const owner = await seedOwner();
    const mailbox = await seedMailbox(owner);
    const source = await seedSource(owner);
    const id = await seedStatement({ owner, mailbox, source }, mail());

    await readStatement(id);

    expect((await statement(id)).status).toBe("needs_password");
  });

  it("ignores mail Gmail did not verify", async () => {
    const s = await setup();
    mail("bank-aes256", { verifiedFrom: null });
    mail("bank-aes256", { verifiedFrom: "statements@evil.example" });

    await checkSource(s.source, null);
    expect(await db.select().from(financeStatements)).toEqual([]);
    expect(queue.jobs).toEqual([]);

    // Recorded all the same, a row is refused again before the file is fetched.
    const id = await seedStatement(
      s,
      mail("bank-aes256", { verifiedFrom: null }),
    );
    await readStatement(id);

    expect((await statement(id)).status).toBe("failed");
    expect(getGmailAttachment).not.toHaveBeenCalled();
    expect(await booksOf(s.owner)).toEqual([]);
  });

  it("asks for the account when two share the last four digits", async () => {
    const s = await setup();
    await seedAccount(s.owner, { name: "Second", type: "current" });

    const id = await readOne(s);

    expect(await statement(id)).toMatchObject({
      status: "needs_account",
      accountId: null,
    });
    expect(await linesOf(id)).toEqual([]);
    expect(await booksOf(s.owner)).toEqual([]);
    expect(extractStatement).not.toHaveBeenCalled();
  });

  it("never takes an account that isn't in rupees", async () => {
    const s = await setup();
    const dollars = await seedAccount(s.owner, {
      name: "Dollars",
      currency: "USD",
    });

    // Found from the statement: the dollar account is not a candidate.
    const id = await readOne(s);
    expect(await statement(id)).toMatchObject({
      status: "checked",
      accountId: s.account,
    });

    // Nor when the sender or the statement names it.
    await db
      .update(financeStatementSources)
      .set({ accountId: dollars })
      .where(eq(financeStatementSources.id, s.source));
    const bySender = await readOne(s, "bank-rc4");
    await db
      .update(financeStatementSources)
      .set({ accountId: null })
      .where(eq(financeStatementSources.id, s.source));
    const byStatement = await seedStatement(s, mail("card-aes128"));
    await db
      .update(financeStatements)
      .set({ accountId: dollars })
      .where(eq(financeStatements.id, byStatement));
    await readStatement(byStatement);

    for (const other of [bySender, byStatement]) {
      expect((await statement(other)).status).toBe("needs_account");
      expect(await linesOf(other)).toEqual([]);
    }
    expect(
      (await booksOf(s.owner)).filter((row) => row.accountId === dollars),
    ).toEqual([]);
  });

  it("asks when the PDF names another account than the sender's", async () => {
    const s = await setup();
    const other = await seedAccount(s.owner, {
      name: "Household",
      last4: "9999",
    });
    await db
      .update(financeStatementSources)
      .set({ accountId: other })
      .where(eq(financeStatementSources.id, s.source));

    const id = await readOne(s);

    expect(await statement(id)).toMatchObject({
      status: "needs_account",
      error:
        "This statement is for Salary ··1234, but its rule is set to Household ··9999. Choose the account for this statement, or change it on the rule.",
      accountId: null,
    });
    expect(await linesOf(id)).toEqual([]);
    expect(await booksOf(s.owner)).toEqual([]);
    expect(extractStatement).not.toHaveBeenCalled();

    // The owner's answer for this statement wins over the sender.
    await db
      .update(financeStatements)
      .set({ accountId: s.account, status: "reading", error: null })
      .where(eq(financeStatements.id, id));
    await readStatement(id);

    expect(await statement(id)).toMatchObject({
      status: "checked",
      accountId: s.account,
    });
  });

  it("goes by the sender's account when the PDF names another card on its bill", async () => {
    const s = await setup();
    const bankId = randomUUID();
    const groupId = randomUUID();
    await db
      .insert(financeInstitutions)
      .values({ id: bankId, userId: s.owner, name: "Sample Bank" });
    await db.insert(financeCreditLimitGroups).values({
      id: groupId,
      userId: s.owner,
      institutionId: bankId,
      name: "Shared",
      creditLimit: 1_000_000,
    });
    const card = {
      type: "credit_card" as const,
      institutionId: bankId,
      limitGroupId: groupId,
    };
    // The PDF names 4321.
    await seedAccount(s.owner, {
      ...card,
      name: "One",
      last4: "4321",
      dueDay: 20,
    });
    const two = await seedAccount(s.owner, {
      ...card,
      name: "Two",
      last4: "8765",
    });
    await db
      .update(financeStatementSources)
      .set({ accountId: two })
      .where(eq(financeStatementSources.id, s.source));

    const id = await readOne(s, "card-aes128");

    expect(await statement(id)).toMatchObject({
      status: "checked",
      accountId: two,
    });
  });

  it("follows a sender's new account after a read that failed", async () => {
    const s = await setup();
    const old = await seedAccount(s.owner, { name: "Old", last4: null });
    const sender = (accountId: string | null) =>
      db
        .update(financeStatementSources)
        .set({ accountId })
        .where(eq(financeStatementSources.id, s.source));
    await sender(old);
    vi.mocked(extractStatement).mockResolvedValueOnce({
      ok: false,
      reason: "No transactions were found.",
      kind: "unreadable",
      reading: READING,
    });
    // Names 1234, which is Salary's: "Old" has no number to disagree with.
    await db
      .update(financeAccounts)
      .set({ last4: null })
      .where(eq(financeAccounts.id, s.account));
    const id = await readOne(s);

    await sender(s.account);
    await readStatement(id);

    expect(await statement(id)).toMatchObject({
      status: "checked",
      accountId: s.account,
    });
  });

  it("won't add a line from before the account was added, even once dismissed", async () => {
    const s = await setup();
    await db
      .update(financeAccounts)
      .set({ createdAt: new Date("2026-12-04T00:00:00Z") })
      .where(eq(financeAccounts.id, s.account));
    const id = await readOne(s);
    const [early] = await linesOf(id);
    expect(early).toMatchObject({ outcome: "before_tracking" });
    const refused = {
      ok: false,
      reason:
        "This line is from before you added this account, so its opening balance already includes it.",
    };

    expect(await addStatementLine(s.owner, early.id)).toEqual(refused);
    await db
      .update(financeStatementLines)
      .set({ outcome: "dismissed" })
      .where(eq(financeStatementLines.id, early.id));
    expect(await addStatementLine(s.owner, early.id)).toEqual(refused);

    expect((await linesOf(id))[0]).toMatchObject({
      outcome: "dismissed",
      transactionId: null,
    });
    // Only the line after that day is in the books.
    expect(await booksOf(s.owner)).toHaveLength(1);
  });

  it.each([
    ["not_balanced", "The lines don't add up to the closing balance."],
    ["unreadable", "No transactions were found."],
  ] as const)(
    "writes nothing for a statement that is %s, and says why",
    async (kind, reason) => {
      const s = await setup();
      vi.mocked(extractStatement).mockResolvedValue({
        ok: false,
        reason,
        kind,
        reading: READING,
      });

      const id = await readOne(s);

      expect(await statement(id)).toMatchObject({
        status: kind,
        error: reason,
        reading: READING,
        // Only the owner's answer is kept on a statement that isn't checked.
        accountId: null,
      });
      expect(await linesOf(id)).toEqual([]);
      expect(await booksOf(s.owner)).toEqual([]);
    },
  );

  it("replaces what a refused read kept, and drops it once checked", async () => {
    const s = await setup();
    const refusal = {
      ok: false as const,
      reason: "The lines don't add up.",
      kind: "not_balanced" as const,
    };
    const second = { ...READING, readAt: "2026-12-21T06:00:00.000Z" };
    vi.mocked(extractStatement)
      .mockResolvedValueOnce({ ...refusal, reading: READING })
      .mockResolvedValueOnce({ ...refusal, reading: second });
    const id = await readOne(s);
    await readStatement(id);
    expect((await statement(id)).reading).toEqual(second);

    await readStatement(id);
    expect(await statement(id)).toMatchObject({
      status: "checked",
      reading: null,
    });
  });

  it("drops what an earlier read kept when the next one stops sooner", async () => {
    const s = await setup();
    const kept = async (file: string) => {
      const id = await seedStatement(s, mail(file));
      await db
        .update(financeStatements)
        .set({ reading: READING })
        .where(eq(financeStatements.id, id));
      return id;
    };
    const locked = await kept("bank-aes256");
    await updateSecret(s.owner, s.secret, { value: "WRONG" });
    await readStatement(locked);
    expect(await statement(locked)).toMatchObject({
      status: "needs_password",
      reading: null,
    });
    // The same file again: a duplicate shows nothing of its own.
    const copy = await kept("bank-aes256");
    await readStatement(copy);
    expect(await statement(copy)).toMatchObject({
      status: "duplicate",
      reading: null,
    });
  });

  it("calls a scanned PDF unreadable, and a huge one without fetching it", async () => {
    const s = await setup();
    const scanned = await readOne(s, "image-only");
    const huge = await seedStatement(
      s,
      mail("bank-aes256", {
        attachments: [
          {
            filename: "statement.pdf",
            mimeType: "application/pdf",
            size: 11 * 1024 * 1024,
            partId: "1",
            attachmentId: "huge",
          },
        ],
      }),
    );
    vi.mocked(getGmailAttachment).mockClear();
    await readStatement(huge);

    expect(await statement(scanned)).toMatchObject({
      status: "unreadable",
      error: expect.stringContaining("Scanned"),
    });
    expect(await statement(huge)).toMatchObject({
      status: "unreadable",
      error: expect.stringContaining("10 MB"),
    });
    expect(getGmailAttachment).not.toHaveBeenCalled();
  });

  it("matches an alert imported between extraction and the write", async () => {
    const s = await setup();
    const id = await seedStatement(s, mail());
    let reading: Promise<void> | undefined;
    let alert = "";
    await db.transaction(async (tx) => {
      // Holds the write back: everything before it runs, the books are not
      // loaded for it until this commits.
      await tx.execute(
        sql`select 1 from finance_accounts where id = ${s.account} for no key update`,
      );
      reading = readStatement(id);
      await vi.waitFor(
        async () => {
          const { rows } = await db.execute(
            sql`select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`,
          );
          expect(rows).not.toHaveLength(0);
        },
        { timeout: 8_000, interval: 25 },
      );
      expect(extractStatement).toHaveBeenCalled();
      alert = await seedRow(s.owner, s.account, {
        status: "needs_review",
        source: "gmail",
      });
    });
    await reading;

    expect((await linesOf(id))[0]).toMatchObject({
      outcome: "matched",
      transactionId: alert,
    });
    expect(
      (await booksOf(s.owner)).filter((row) => row.amount === 25_000),
    ).toHaveLength(1);
  });

  it("leaves one set of lines and transactions after a crash half way", async () => {
    const s = await setup();
    const id = await seedStatement(s, mail());
    await db.execute(
      sql`create or replace function crash_second_line() returns trigger language plpgsql as $$ begin if new.position = 1 then raise exception 'crash'; end if; return new; end $$`,
    );
    await db.execute(
      sql`create trigger crash_second_line before insert on finance_statement_lines for each row execute function crash_second_line()`,
    );
    try {
      await expect(readStatement(id)).rejects.toThrow();
      expect(await booksOf(s.owner)).toEqual([]);
      expect(await linesOf(id)).toEqual([]);
      expect((await statement(id)).status).toBe("reading");
    } finally {
      await db.execute(
        sql`drop trigger crash_second_line on finance_statement_lines`,
      );
      await db.execute(sql`drop function crash_second_line()`);
    }

    await readStatement(id);
    await readStatement(id);

    expect((await statement(id)).status).toBe("checked");
    expect(await booksOf(s.owner)).toHaveLength(2);
    expect(await linesOf(id)).toHaveLength(2);
  });

  it("never uses another owner's account, secret or statement", async () => {
    const stranger = await setup();
    const s = await setup();
    // A source that points at someone else's secret and account.
    await db
      .update(financeStatementSources)
      .set({ secretId: stranger.secret })
      .where(eq(financeStatementSources.id, s.source));
    const id = await readOne(s);
    expect((await statement(id)).status).toBe("needs_password");

    await db
      .update(financeStatementSources)
      .set({ secretId: s.secret, accountId: stranger.account })
      .where(eq(financeStatementSources.id, s.source));
    await readStatement(id);
    expect((await statement(id)).status).toBe("needs_account");
    expect(await booksOf(stranger.owner)).toEqual([]);

    await db
      .update(financeStatementSources)
      .set({ accountId: null })
      .where(eq(financeStatementSources.id, s.source));
    await readStatement(id);
    const lines = await linesOf(id);
    await db
      .update(financeStatementLines)
      .set({ outcome: "unclear", transactionId: null })
      .where(eq(financeStatementLines.statementId, id));
    await recheckStatement(stranger.owner, id);
    expect(await linesOf(id)).toEqual(
      lines.map((line) => ({
        ...line,
        outcome: "unclear",
        transactionId: null,
      })),
    );
  });

  it("matches a card bill payment recorded from the bank side", async () => {
    const s = await setup();
    const card = await seedAccount(s.owner, {
      type: "credit_card",
      name: "Card",
      last4: "4321",
      balance: 200_000,
    });
    const payment = await seedRow(s.owner, s.account, {
      type: "bill_settlement",
      settledAccountId: card,
      amount: 200_000,
      occurredAt: new Date("2026-12-02T06:30:00Z"),
    });

    const id = await readOne(s, "card-aes128");

    expect(await statement(id)).toMatchObject({
      status: "checked",
      accountId: card,
    });
    expect(await linesOf(id)).toMatchObject([
      { outcome: "matched", transactionId: payment },
      { outcome: "added" },
      { outcome: "added" },
    ]);
    const books = await booksOf(s.owner);
    expect(books).toHaveLength(3);
    expect(books.filter((row) => row.direction === "credit")).toEqual([]);
  });

  it("adds nothing for a line equal to an ignored row", async () => {
    const s = await setup();
    const ignored = await seedRow(s.owner, s.account, { status: "ignored" });

    const id = await readOne(s);

    expect((await linesOf(id))[0]).toMatchObject({
      outcome: "matched",
      transactionId: ignored,
    });
    expect(await booksOf(s.owner)).toHaveLength(2);
  });

  it("matches the row that already holds the reference, however old", async () => {
    const s = await setup();
    const old = await seedRow(s.owner, s.account, {
      reference: "612345678901",
      occurredAt: new Date("2026-10-01T06:30:00Z"),
    });
    const other = await seedRow(s.owner, s.account, {
      reference: "N339260012345",
      direction: "credit",
      amount: 100,
      occurredAt: new Date("2026-10-01T06:30:00Z"),
    });

    const id = await readOne(s);

    expect(await linesOf(id)).toMatchObject([
      { outcome: "matched", transactionId: old },
      // Same reference, another amount: the owner's call.
      { outcome: "unclear", transactionId: null },
    ]);
    expect((await booksOf(s.owner)).map((r) => r.id).sort()).toEqual(
      [old, other].sort(),
    );
  });

  it("leaves lines from before the account was added", async () => {
    const s = await setup();
    await db
      .update(financeAccounts)
      .set({ createdAt: new Date("2026-12-03T00:00:00Z") })
      .where(eq(financeAccounts.id, s.account));

    const id = await readOne(s);

    expect(await linesOf(id)).toMatchObject([
      { outcome: "before_tracking", transactionId: null },
      { outcome: "added" },
    ]);
  });
});

describe("rechecking", () => {
  it("keeps added, dismissed and still-valid matched lines, and brings nothing back", async () => {
    const s = await setup();
    const card = await seedAccount(s.owner, {
      type: "credit_card",
      name: "Card",
      last4: "4321",
    });
    const held = await seedRow(s.owner, card, { amount: 120_050 });
    const id = await readOne(s, "card-aes128");
    const [payment, mart, fuel] = await linesOf(id);
    expect(mart).toMatchObject({ outcome: "matched", transactionId: held });
    // The owner deletes an added transaction and dismisses a line.
    await db
      .delete(financeTransactions)
      .where(eq(financeTransactions.id, payment.transactionId as string));
    await db
      .update(financeStatementLines)
      .set({ outcome: "dismissed" })
      .where(eq(financeStatementLines.id, fuel.id));
    const before = await booksOf(s.owner);
    vi.mocked(getGmailMessage).mockClear();
    vi.mocked(extractStatement).mockClear();

    await recheckStatement(s.owner, id);

    expect(await linesOf(id)).toMatchObject([
      { outcome: "added", transactionId: null },
      { outcome: "matched", transactionId: held },
      { outcome: "dismissed" },
    ]);
    expect(await booksOf(s.owner)).toEqual(before);
    expect(getGmailMessage).not.toHaveBeenCalled();
    expect(extractStatement).not.toHaveBeenCalled();
  });

  it("looks again at a match whose transaction is gone", async () => {
    const s = await setup();
    const held = await seedRow(s.owner, s.account);
    const id = await readOne(s);
    await db
      .delete(financeTransactions)
      .where(eq(financeTransactions.id, held));

    await recheckStatement(s.owner, id);

    const [line] = await linesOf(id);
    expect(line.outcome).toBe("added");
    expect((await booksOf(s.owner)).map((r) => r.id)).toContain(
      line.transactionId,
    );
    expect(await booksOf(s.owner)).toHaveLength(2);
  });

  it("keeps the other side of a transfer between pooled cards open", async () => {
    const s = await setup();
    const bankId = randomUUID();
    const groupId = randomUUID();
    await db
      .insert(financeInstitutions)
      .values({ id: bankId, userId: s.owner, name: "Sample Bank" });
    await db.insert(financeCreditLimitGroups).values({
      id: groupId,
      userId: s.owner,
      institutionId: bankId,
      name: "Shared",
      creditLimit: 1_000_000,
    });
    const card = {
      type: "credit_card" as const,
      institutionId: bankId,
      limitGroupId: groupId,
      dueDay: 20,
    };
    const first = await seedAccount(s.owner, {
      ...card,
      name: "One",
      last4: "4321",
    });
    const second = await seedAccount(s.owner, {
      ...card,
      name: "Two",
      // A card with no due day of its own is on the other's bill.
      dueDay: null,
      last4: "8765",
    });
    const transfer = await seedRow(s.owner, first, {
      type: "transfer",
      settledAccountId: second,
      amount: 200_000,
      occurredAt: new Date("2026-12-03T06:30:00Z"),
    });
    const [payment] = CARD.lines;
    vi.mocked(extractStatement).mockResolvedValue({
      ok: true,
      statement: {
        ...CARD,
        lines: [payment, { ...payment, position: 1, direction: "debit" }],
      },
    });
    const id = await readOne(s, "card-aes128");
    const lines = await linesOf(id);
    expect(lines).toMatchObject([
      { outcome: "matched", transactionId: transfer },
      { outcome: "matched", transactionId: transfer },
    ]);
    await db
      .update(financeStatementLines)
      .set({ outcome: "unclear", transactionId: null })
      .where(eq(financeStatementLines.id, lines[1].id));

    await recheckStatement(s.owner, id);

    expect(await linesOf(id)).toEqual(lines);
    expect(await booksOf(s.owner)).toHaveLength(1);
  });

  it("does not offer a row one kept line holds to another", async () => {
    const s = await setup();
    const id = await readOne(s);
    const [store, salary] = await linesOf(id);
    // A second, equal line that was left open.
    await db.insert(financeStatementLines).values({
      ...store,
      id: randomUUID(),
      position: 2,
      reference: null,
      outcome: "unclear",
      transactionId: null,
    });

    await recheckStatement(s.owner, id);

    const lines = await linesOf(id);
    expect(lines.slice(0, 2)).toEqual([store, salary]);
    expect(lines[2].outcome).toBe("added");
    expect(lines[2].transactionId).not.toBe(store.transactionId);
  });
});

describe("comparing for the owner", () => {
  /** A read statement whose store line could be either of two rows. */
  async function withUnclear() {
    const s = await setup();
    const rows = [
      await seedRow(s.owner, s.account),
      await seedRow(s.owner, s.account),
    ];
    const id = await readOne(s);
    const lines = await linesOf(id);
    return { s, id, rows, store: lines[0], salary: lines[1] };
  }

  it("offers the row an unclear line would now match", async () => {
    const { s, id, rows, store } = await withUnclear();
    await db
      .delete(financeTransactions)
      .where(eq(financeTransactions.id, rows[0]));

    expect((await compareStatement(s.owner, id))?.lines).toEqual([
      { id: store.id, candidates: [rows[1]] },
    ]);
  });

  it("lists an unclear line's candidates and writes nothing", async () => {
    const { s, id, rows, store } = await withUnclear();
    const extra = await seedRow(s.owner, s.account, {
      amount: 999,
      occurredAt: new Date("2026-12-10T06:30:00Z"),
    });
    await seedRow(s.owner, s.account, {
      amount: 100,
      balanceCheck: true,
      occurredAt: new Date("2026-12-11T06:30:00Z"),
    });
    const before = [
      await booksOf(s.owner),
      await linesOf(id),
      await statement(id),
    ];

    const found = await compareStatement(s.owner, id);

    expect(found).toEqual({
      lines: [{ id: store.id, candidates: rows.toSorted() }],
      booksOnly: [extra],
      kept: [],
      balanceCheckInPeriod: true,
    });
    expect([
      await booksOf(s.owner),
      await linesOf(id),
      await statement(id),
    ]).toEqual(before);
  });

  it("compares nothing for another owner or an unchecked statement", async () => {
    const { s, id } = await withUnclear();
    const stranger = await seedOwner();
    const unread = await seedStatement(s, mail("card-aes128"));

    expect(await compareStatement(stranger, id)).toBeNull();
    expect(await compareStatement(s.owner, unread)).toBeNull();
  });

  it("adds an unclear line once, for review", async () => {
    const { s, id, store } = await withUnclear();

    const first = await addStatementLine(s.owner, store.id);
    const again = await addStatementLine(s.owner, store.id);

    expect(first).toEqual({ ok: true, transactionId: expect.any(String) });
    expect(again).toEqual({
      ok: false,
      reason: expect.stringContaining("already"),
    });
    const books = await booksOf(s.owner);
    expect(books).toHaveLength(4);
    const added = books.find(
      (row) => first.ok && row.id === first.transactionId,
    );
    expect(added).toMatchObject({
      amount: 25_000,
      status: "needs_review",
      source: "statement",
      accountId: s.account,
    });
    expect((await linesOf(id))[0]).toMatchObject({
      outcome: "added",
      transactionId: added?.id,
    });
    expect(await balanceOf(s.account)).toBe(1_000_000);
  });

  it("adds one row when asked twice at the same moment", async () => {
    const { s, store } = await withUnclear();

    const results = await Promise.all([
      addStatementLine(s.owner, store.id),
      addStatementLine(s.owner, store.id),
    ]);

    expect(results.map((r) => r.ok).sort()).toEqual([false, true]);
    expect(await booksOf(s.owner)).toHaveLength(4);
  });

  it("adds a dismissed line but not a matched one, or another owner's", async () => {
    const { s, id, rows, store } = await withUnclear();
    const stranger = await seedOwner();
    expect((await addStatementLine(stranger, store.id)).ok).toBe(false);

    await db
      .update(financeStatementLines)
      .set({ outcome: "matched", transactionId: rows[0] })
      .where(eq(financeStatementLines.id, store.id));
    expect((await addStatementLine(s.owner, store.id)).ok).toBe(false);
    expect(await booksOf(s.owner)).toHaveLength(3);

    await db
      .update(financeStatementLines)
      .set({ outcome: "dismissed", transactionId: null })
      .where(eq(financeStatementLines.id, store.id));
    expect((await addStatementLine(s.owner, store.id)).ok).toBe(true);
    expect((await linesOf(id))[0].outcome).toBe("added");
  });

  /** Read, then the owner deletes the row the second line added. */
  async function orphaned() {
    const s = await setup();
    const id = await readOne(s);
    const [, salary] = await linesOf(id);
    await db
      .delete(financeTransactions)
      .where(eq(financeTransactions.id, salary.transactionId as string));
    return { s, id, line: (await linesOf(id))[1] };
  }

  it.each(["added", "matched"] as const)(
    "adds an %s line again once its transaction is gone",
    async (outcome) => {
      const { s, id, line } = await orphaned();
      await db
        .update(financeStatementLines)
        .set({ outcome })
        .where(eq(financeStatementLines.id, line.id));

      const result = await addStatementLine(s.owner, line.id);

      expect(result).toEqual({ ok: true, transactionId: expect.any(String) });
      expect((await linesOf(id))[1]).toMatchObject({
        outcome: "added",
        transactionId: result.ok && result.transactionId,
      });
      expect(await booksOf(s.owner)).toHaveLength(2);
      expect((await addStatementLine(s.owner, line.id)).ok).toBe(false);
    },
  );

  it("leaves an orphaned line as it was when it is refused", async () => {
    const { s, id, line } = await orphaned();
    // Its reference is now on another amount.
    await seedRow(s.owner, s.account, {
      reference: "N339260012345",
      direction: "credit",
      amount: 100,
    });

    expect((await addStatementLine(s.owner, line.id)).ok).toBe(false);

    expect((await linesOf(id))[1]).toEqual(line);
  });

  it("leaves an orphaned line as it was when adding it throws", async () => {
    const { s, id, line } = await orphaned();
    await db.execute(
      sql`create or replace function crash_insert() returns trigger language plpgsql as $$ begin raise exception 'crash'; end $$`,
    );
    await db.execute(
      sql`create trigger crash_insert before insert on finance_transactions for each row execute function crash_insert()`,
    );
    try {
      await expect(addStatementLine(s.owner, line.id)).rejects.toThrow();
    } finally {
      await db.execute(sql`drop trigger crash_insert on finance_transactions`);
      await db.execute(sql`drop function crash_insert()`);
    }

    expect((await linesOf(id))[1]).toEqual(line);
  });

  it("shares which lines are open and which days may be on the next statement", () => {
    expect(isOpenLine({ outcome: "unclear", transactionId: null })).toBe(true);
    expect(isOpenLine({ outcome: "dismissed", transactionId: null })).toBe(
      true,
    );
    expect(isOpenLine({ outcome: "added", transactionId: null })).toBe(true);
    expect(isOpenLine({ outcome: "added", transactionId: "t" })).toBe(false);
    expect(isOpenLine({ outcome: "matched", transactionId: "t" })).toBe(false);
    expect(WINDOW_DAYS).toBe(3);
    expect(mayBeNext("2026-12-29", "2026-12-31")).toBe(true);
    expect(mayBeNext("2026-12-28", "2026-12-31")).toBe(false);
  });

  it("matches the row that holds the line's reference instead of adding", async () => {
    const s = await setup();
    const id = await readOne(s);
    const [early] = await linesOf(id);
    // Its transaction is left in place, without the line's reference.
    await db
      .update(financeTransactions)
      .set({ reference: null })
      .where(eq(financeTransactions.id, early.transactionId as string));
    await db
      .update(financeStatementLines)
      .set({ outcome: "dismissed", transactionId: null })
      .where(eq(financeStatementLines.id, early.id));
    const old = await seedRow(s.owner, s.account, {
      reference: "612345678901",
      occurredAt: new Date("2026-10-01T06:30:00Z"),
    });

    expect(await addStatementLine(s.owner, early.id)).toEqual({
      ok: true,
      transactionId: old,
    });
    expect((await linesOf(id))[0]).toMatchObject({
      outcome: "matched",
      transactionId: old,
    });
    expect(await booksOf(s.owner)).toHaveLength(3);
  });
});

/** A bank line paying the card bill, and the card statement's two sides. */
const PAID_DAY = "2026-12-03";
const BILL_BANK: Statement = {
  periodStart: "2026-12-01",
  periodEnd: "2026-12-31",
  opening: 1_000_000,
  closing: 800_000,
  lines: [
    {
      position: 0,
      day: PAID_DAY,
      description: "UPI-CRED CLUB card xx4321",
      reference: null,
      direction: "debit",
      amount: 200_000,
      balanceAfter: 800_000,
    },
  ],
};

describe("a card bill on both statements", () => {
  async function withCard() {
    const s = await setup();
    const card = await seedAccount(s.owner, {
      type: "credit_card",
      name: "Card",
      last4: "4321",
      balance: 200_000,
    });
    vi.mocked(extractStatement).mockImplementation(
      async (_owner, _table, kind) => ({
        ok: true,
        statement: structuredClone(kind === "card" ? CARD : BILL_BANK),
      }),
    );
    return { s, card };
  }

  /** The card's "payment received" mail, imported and perhaps confirmed. */
  async function mailCredit(
    owner: string,
    card: string,
    status: "needs_review" | "confirmed",
  ) {
    const importId = newFinanceEmailImportId();
    await db.insert(financeEmailImports).values({
      id: importId,
      userId: owner,
      gmailMessageId: randomUUID(),
      receivedAt: new Date("2026-12-03T07:00:00Z"),
      status: "imported",
    });
    return seedRow(owner, card, {
      direction: "credit",
      amount: 200_000,
      description: "Payment received",
      occurredAt: new Date("2026-12-03T07:00:00Z"),
      source: "gmail",
      emailImportId: importId,
      status,
    });
  }

  const row = async (id: string) =>
    (
      await db
        .select()
        .from(financeTransactions)
        .where(eq(financeTransactions.id, id))
    )[0];

  const bankPayment = async (owner: string, bank: string) =>
    (await booksOf(owner)).filter((r) => r.accountId === bank);

  it("ignores the mail credit still waiting for review", async () => {
    const { s, card } = await withCard();
    const credit = await mailCredit(s.owner, card, "needs_review");

    await readOne(s);

    const [payment] = await bankPayment(s.owner, s.account);
    expect(payment).toMatchObject({
      type: "bill_settlement",
      settledAccountId: card,
      status: "needs_review",
    });
    expect(await row(credit)).toMatchObject({
      status: "ignored",
      notes: expect.stringContaining(payment.id),
    });
    expect(await balanceOf(card)).toBe(200_000);
    expect(await balanceOf(s.account)).toBe(1_000_000);
  });

  it("ignores the credit a card statement added first", async () => {
    const { s, card } = await withCard();
    await readOne(s, "card-aes128");
    const [credit] = (await booksOf(s.owner)).filter(
      (r) => r.direction === "credit",
    );
    expect(credit).toMatchObject({ source: "statement", accountId: card });

    await readOne(s);

    expect((await row(credit.id)).status).toBe("ignored");
    expect(await bankPayment(s.owner, s.account)).toHaveLength(1);
  });

  it("matches the card statement to a payment the bank statement added", async () => {
    const { s } = await withCard();
    await readOne(s);
    const [payment] = await bankPayment(s.owner, s.account);

    const id = await readOne(s, "card-aes128");

    expect((await linesOf(id))[0]).toMatchObject({
      outcome: "matched",
      transactionId: payment.id,
    });
    expect(
      (await booksOf(s.owner)).filter((r) => r.amount === 200_000),
    ).toHaveLength(1);
  });

  it("leaves a confirmed credit alone and says so on the new row", async () => {
    const { s, card } = await withCard();
    const credit = await mailCredit(s.owner, card, "confirmed");
    const before = await row(credit);

    await readOne(s);

    expect(await row(credit)).toEqual(before);
    const [payment] = await bankPayment(s.owner, s.account);
    expect(payment.notes).toContain("already confirmed");
    expect(payment.notes).toContain("twice");
    expect(await balanceOf(card)).toBe(200_000);
    expect(await balanceOf(s.account)).toBe(1_000_000);
  });
});

describe("statements that follow or overlap each other", () => {
  const line = (
    day: string,
    position = 0,
    reference: string | null = null,
  ): Statement["lines"][number] => ({
    position,
    day,
    description: "SAMPLE GYM",
    reference,
    direction: "debit",
    amount: 25_000,
    balanceAfter: 975_000 - position * 25_000,
  });

  /** A bank statement of these equal lines, as its own file. */
  async function reads(
    s: Awaited<ReturnType<typeof setup>>,
    file: "bank-aes256" | "bank-rc4",
    days: string[],
  ) {
    vi.mocked(extractStatement).mockResolvedValue({
      ok: true,
      statement: {
        periodStart: days[0],
        periodEnd: days[days.length - 1],
        opening: 1_000_000,
        closing: 1_000_000 - days.length * 25_000,
        lines: days.map((day, i) => line(day, i)),
      },
    });
    return readOne(s, file);
  }

  const onThirtieth = (s: { owner: string; account: string }) =>
    seedRow(s.owner, s.account, {
      occurredAt: new Date("2026-11-30T06:30:00Z"),
    });

  it("adds the second of two equal payments across a month end", async () => {
    const s = await setup();
    const held = await onThirtieth(s);
    await reads(s, "bank-aes256", ["2026-11-30"]);

    const december = await reads(s, "bank-rc4", ["2026-12-01"]);

    const [found] = await linesOf(december);
    expect(found.outcome).toBe("added");
    expect(found.transactionId).not.toBe(held);
    expect(await booksOf(s.owner)).toHaveLength(2);
  });

  it("matches one row from two statements that print the same line", async () => {
    const s = await setup();
    // Recorded a day late, so the printed day is what the two share.
    const held = await seedRow(s.owner, s.account, {
      occurredAt: new Date("2026-12-01T06:30:00Z"),
    });
    const first = await reads(s, "bank-aes256", ["2026-11-30"]);

    const second = await reads(s, "bank-rc4", ["2026-11-30"]);

    for (const id of [first, second]) {
      expect(await linesOf(id)).toMatchObject([
        { outcome: "matched", transactionId: held },
      ]);
    }
    expect(await booksOf(s.owner)).toHaveLength(1);
  });

  it("asks when a later statement prints one more equal line that day", async () => {
    const s = await setup();
    await onThirtieth(s);
    await reads(s, "bank-aes256", ["2026-11-30"]);

    const second = await reads(s, "bank-rc4", ["2026-11-30", "2026-11-30"]);

    expect((await linesOf(second)).map((l) => l.outcome)).toEqual([
      "unclear",
      "unclear",
    ]);
    expect(await booksOf(s.owner)).toHaveLength(1);
  });

  it("takes the overlapping statement's row before a free one nearby", async () => {
    const s = await setup();
    const held = await onThirtieth(s);
    await reads(s, "bank-aes256", ["2026-11-30"]);
    await seedRow(s.owner, s.account, {
      occurredAt: new Date("2026-12-01T06:30:00Z"),
    });

    const second = await reads(s, "bank-rc4", ["2026-11-30"]);

    expect(await linesOf(second)).toMatchObject([
      { outcome: "matched", transactionId: held },
    ]);
  });

  it("pairs a held and a free row of one day with two lines of it", async () => {
    const s = await setup();
    const held = await onThirtieth(s);
    await reads(s, "bank-aes256", ["2026-11-30"]);
    const free = await onThirtieth(s);

    const second = await reads(s, "bank-rc4", ["2026-11-30", "2026-11-30"]);

    const lines = await linesOf(second);
    expect(lines.map((l) => l.outcome)).toEqual(["matched", "matched"]);
    expect(lines.map((l) => l.transactionId).sort()).toEqual(
      [held, free].sort(),
    );
  });

  it("never gives one held row to two lines", async () => {
    const s = await setup();
    const named = await seedRow(s.owner, s.account, {
      occurredAt: new Date("2026-11-30T06:30:00Z"),
      reference: "612345678901",
    });
    const other = await onThirtieth(s);
    const gym = (...references: (string | null)[]) => ({
      ok: true as const,
      statement: {
        periodStart: "2026-11-30",
        periodEnd: "2026-11-30",
        opening: 1_000_000,
        closing: 1_000_000 - references.length * 25_000,
        lines: references.map((reference, i) =>
          line("2026-11-30", i, reference),
        ),
      },
    });
    vi.mocked(extractStatement).mockResolvedValue(gym("612345678901", null));
    await readOne(s, "bank-aes256");
    vi.mocked(extractStatement).mockResolvedValue(
      gym("612345678901", null, null),
    );

    const second = await readOne(s, "bank-rc4");

    expect(await linesOf(second)).toMatchObject([
      { outcome: "matched", transactionId: named },
      { outcome: "unclear", transactionId: null },
      { outcome: "unclear", transactionId: null },
    ]);
    expect((await booksOf(s.owner)).map((r) => r.id).sort()).toEqual(
      [named, other].sort(),
    );
  });

  it("refuses one row for two lines whatever the matcher says", async () => {
    const s = await setup();
    const row = await onThirtieth(s);
    const { matchStatement: actual } =
      await vi.importActual<typeof import("./statement-match")>(
        "./statement-match",
      );
    vi.mocked(matchStatement).mockImplementation((input) => {
      const found = actual(input);
      return {
        ...found,
        lines: found.lines.map((l) => ({
          ...l,
          outcome: "matched" as const,
          transactionId: row,
          candidates: [],
        })),
      };
    });

    const id = await reads(s, "bank-aes256", ["2026-11-30", "2026-11-30"]);
    vi.mocked(matchStatement).mockImplementation(actual);

    expect(await linesOf(id)).toMatchObject([
      { outcome: "matched", transactionId: row },
      { outcome: "unclear", transactionId: null },
    ]);
  });

  it("does not report a row another statement holds as missing from this one", async () => {
    const s = await setup();
    await seedRow(s.owner, s.account, {
      occurredAt: new Date("2026-12-01T06:30:00Z"),
    });
    await reads(s, "bank-aes256", ["2026-11-30"]);
    const december = await reads(s, "bank-rc4", ["2026-12-01", "2026-12-31"]);

    expect((await compareStatement(s.owner, december))?.booksOnly).toEqual([]);
  });

  it("does not match by reference a row another day's line holds", async () => {
    const s = await setup();
    const held = await seedRow(s.owner, s.account, {
      occurredAt: new Date("2026-11-30T06:30:00Z"),
      reference: "612345678901",
    });
    await reads(s, "bank-aes256", ["2026-11-30"]);
    vi.mocked(extractStatement).mockResolvedValue({
      ok: true,
      statement: {
        periodStart: "2026-12-30",
        periodEnd: "2026-12-30",
        opening: 1_000_000,
        closing: 975_000,
        lines: [line("2026-12-30", 0, "612345678901")],
      },
    });

    const id = await readOne(s, "bank-rc4");

    expect(await linesOf(id)).toMatchObject([
      { outcome: "unclear", transactionId: null },
    ]);
    expect((await booksOf(s.owner)).map((r) => r.id)).toEqual([held]);
  });
});

describe("two cards on one limit with statements of their own", () => {
  /** Cards One and Two, and one recorded charge on Two. */
  async function pool() {
    const s = await setup();
    const bankId = randomUUID();
    const groupId = randomUUID();
    await db
      .insert(financeInstitutions)
      .values({ id: bankId, userId: s.owner, name: "Sample Bank" });
    await db.insert(financeCreditLimitGroups).values({
      id: groupId,
      userId: s.owner,
      institutionId: bankId,
      name: "Shared",
      creditLimit: 1_000_000,
    });
    const card = {
      type: "credit_card" as const,
      institutionId: bankId,
      limitGroupId: groupId,
    };
    const one = await seedAccount(s.owner, {
      ...card,
      name: "One",
      last4: "4321",
      dueDay: 20,
    });
    const two = await seedAccount(s.owner, {
      ...card,
      name: "Two",
      last4: "8765",
    });
    const onTwo = await seedRow(s.owner, two, {
      occurredAt: new Date("2026-12-04T06:30:00Z"),
    });
    vi.mocked(extractStatement).mockResolvedValue({
      ok: true,
      statement: {
        periodStart: "2026-12-01",
        periodEnd: "2026-12-31",
        opening: 0,
        closing: 25_000,
        lines: [
          {
            position: 0,
            day: "2026-12-04",
            description: "SAMPLE MART",
            reference: null,
            direction: "debit",
            amount: 25_000,
            balanceAfter: null,
          },
        ],
      },
    });
    const readFor = async (
      accountId: string,
      file: "card-aes128" | "bank-rc4",
    ) => {
      const id = await seedStatement(s, mail(file));
      await db
        .update(financeStatements)
        .set({ accountId })
        .where(eq(financeStatements.id, id));
      await readStatement(id);
      return id;
    };
    return { s, one, two, onTwo, readFor };
  }

  it("keeps the row with its own card's statement and adds the other charge", async () => {
    const { s, one, two, onTwo, readFor } = await pool();
    const second = await readFor(two, "card-aes128");

    const first = await readFor(one, "bank-rc4");

    expect(await linesOf(second)).toMatchObject([
      { outcome: "matched", transactionId: onTwo },
    ]);
    const [line] = await linesOf(first);
    expect(line.outcome).toBe("added");
    expect(line.transactionId).not.toBe(onTwo);
    expect((await booksOf(s.owner)).map((r) => r.accountId).sort()).toEqual(
      [one, two].sort(),
    );
  });

  it("takes the row back from the other card's statement", async () => {
    const { s, one, two, onTwo, readFor } = await pool();
    const first = await readFor(one, "card-aes128");
    expect((await linesOf(first))[0].transactionId).toBe(onTwo);

    const second = await readFor(two, "bank-rc4");

    expect(await linesOf(second)).toMatchObject([
      { outcome: "matched", transactionId: onTwo },
    ]);
    expect(await linesOf(first)).toMatchObject([
      { outcome: "unclear", transactionId: null },
    ]);
    await recheckStatement(s.owner, first);
    expect((await linesOf(first))[0].outcome).toBe("added");
    expect(await booksOf(s.owner)).toHaveLength(2);
  });
});

describe("a reconnected mailbox", () => {
  it("takes over an unread statement whose mailbox was removed", async () => {
    const s = await setup("not-it");
    const message = mail();
    await checkSource(s.source, null);
    const [{ id }] = await db.select().from(financeStatements);
    await readStatement(id);
    await db.delete(financeMailboxes).where(eq(financeMailboxes.id, s.mailbox));
    const reconnected = await seedMailbox(s.owner);
    queue.jobs.length = 0;

    await checkSource(s.source, null);

    expect(await statement(id)).toMatchObject({
      gmailMessageId: message.id,
      mailboxId: reconnected,
      status: "reading",
      error: null,
    });
    expect(jobsNamed("statement-read").map((j) => j.data)).toEqual([
      { statementId: id },
    ]);
  });

  it("leaves a checked statement as it is", async () => {
    const s = await setup();
    mail();
    await checkSource(s.source, null);
    const [{ id }] = await db.select().from(financeStatements);
    await readStatement(id);
    await db.delete(financeMailboxes).where(eq(financeMailboxes.id, s.mailbox));
    await seedMailbox(s.owner);
    queue.jobs.length = 0;

    await checkSource(s.source, null);

    expect(await statement(id)).toMatchObject({
      status: "checked",
      mailboxId: null,
    });
    expect(queue.jobs).toEqual([]);
  });
});

const sourceRow = async (id: string) =>
  (
    await db
      .select()
      .from(financeStatementSources)
      .where(eq(financeStatementSources.id, id))
  )[0];

describe("a check that goes wrong", () => {
  it("carries on past a message that fails, and says so on the sender", async () => {
    const s = await setup();
    // Listed newest first, so the broken one is the oldest.
    const fine = mail();
    const broken = mail();
    vi.mocked(getGmailMessage).mockImplementation(async (_token, id) => {
      if (id === broken.id) throw new TypeError("secret wording of a mail");
      return inbox.get(id) as GmailMessageDetail;
    });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(checkSource(s.source, null)).rejects.toThrow(s.source);

    expect(
      (await db.select().from(financeStatements)).map((r) => r.gmailMessageId),
    ).toEqual([fine.id]);
    expect(jobsNamed("statement-read")).toHaveLength(1);
    const source = await sourceRow(s.source);
    expect(source.lastCheckedAt).toBeInstanceOf(Date);
    expect(source.lastError).toContain("Check again");
    expect(log).toHaveBeenCalledWith(
      `[statements] checking source ${s.source} failed (TypeError)`,
    );
    expect(JSON.stringify(log.mock.calls)).not.toContain("secret wording");
    log.mockRestore();

    vi.mocked(getGmailMessage).mockImplementation(
      async (_token, id) => inbox.get(id) as GmailMessageDetail,
    );
    await checkSource(s.source, null);
    expect(await sourceRow(s.source)).toMatchObject({
      lastError: null,
      updatedAt: source.updatedAt,
    });
    expect(await db.select().from(financeStatements)).toHaveLength(2);
  });

  it("asks for the mailbox to be reconnected", async () => {
    const s = await setup();
    vi.mocked(mailboxAccessToken).mockRejectedValue(
      new MailboxNeedsReauthError("a@example.com"),
    );
    const log = vi.spyOn(console, "error").mockImplementation(() => {});

    await checkSource(s.source, null);

    expect((await sourceRow(s.source)).lastError).toContain("Reconnect");
    log.mockRestore();
  });

  it("says so for a mailbox already marked, though another one works", async () => {
    const s = await setup();
    const marked = await seedMailbox(s.owner);
    await db
      .update(financeMailboxes)
      .set({ status: "needs_reauth" })
      .where(eq(financeMailboxes.id, marked));

    await checkSource(s.source, null);

    expect((await sourceRow(s.source)).lastError).toContain("Reconnect");
  });
});

describe("a mail with several PDFs", () => {
  const pdfs = (count: number) =>
    Array.from({ length: count }, (_, i) => ({
      filename: `statement-${i}.pdf`,
      mimeType: "application/pdf",
      size: 4_000,
      partId: String(i + 1),
      attachmentId: `att-${randomUUID()}`,
    }));

  it("waits for the next run when they don't all fit", async () => {
    const s = await setup();
    const pair = mail("bank-aes256", { attachments: pdfs(2) });
    // Older than the pair: the newest is listed first.
    for (let i = 0; i < 23; i++) mail();

    await checkSource(s.source, null);
    const rows = await db.select().from(financeStatements);
    expect(rows).toHaveLength(23);
    expect(rows.map((r) => r.gmailMessageId)).not.toContain(pair.id);

    await checkSource(s.source, null);
    expect(await db.select().from(financeStatements)).toHaveLength(25);
  });

  it("records them all when the mail is the first of the run", async () => {
    const s = await setup();
    mail("bank-aes256", { attachments: pdfs(30) });

    await checkSource(s.source, null);

    expect(await db.select().from(financeStatements)).toHaveLength(30);
  });
});

describe("statements that can be read again", () => {
  it("are adopted by a sender that was removed and added again", async () => {
    const s = await setup("not-it");
    mail();
    await checkSource(s.source, null);
    const [{ id }] = await db.select().from(financeStatements);
    await readStatement(id);
    await db
      .delete(financeStatementSources)
      .where(eq(financeStatementSources.id, s.source));
    const added = await seedSource(s.owner, { secretId: s.secret });
    queue.jobs.length = 0;

    await checkSource(added, null);

    expect(await statement(id)).toMatchObject({
      sourceId: added,
      status: "reading",
      error: null,
    });
    expect(jobsNamed("statement-read").map((j) => j.data)).toEqual([
      { statementId: id },
    ]);
  });

  it("includes the other copy when the kept one can't be read any more", async () => {
    const s = await setup("not-it");
    const first = await readOne(s);
    const other = { ...s, mailbox: await seedMailbox(s.owner) };
    const second = await readOne(other);
    expect((await statement(second)).status).toBe("duplicate");
    await db.delete(financeMailboxes).where(eq(financeMailboxes.id, s.mailbox));
    await updateSecret(s.owner, s.secret, { value: PASSWORD });
    // The second mailbox finds only its own copy.
    const { gmailMessageId } = await statement(second);
    vi.mocked(listGmailMessageIds).mockResolvedValue({
      ids: [gmailMessageId],
      nextPageToken: null,
    });

    await checkSource(s.source, null);
    await readStatement(second);

    expect((await statement(second)).status).toBe("checked");
    expect(await statement(first)).toMatchObject({
      status: "duplicate",
      fileHash: null,
    });
    expect(await booksOf(s.owner)).toHaveLength(2);
  });
});

describe("statements the owner deleted", () => {
  const remove = (id: string) =>
    db
      .update(financeStatements)
      .set({ deletedAt: new Date() })
      .where(eq(financeStatements.id, id));

  it("aren't recorded, adopted or read again by a later check", async () => {
    const s = await setup("not-it");
    mail();
    await checkSource(s.source, null);
    const [{ id }] = await db.select().from(financeStatements);
    await readStatement(id);
    await remove(id);
    // Without its sender it would be taken over, were it not deleted.
    await db
      .delete(financeStatementSources)
      .where(eq(financeStatementSources.id, s.source));
    const added = await seedSource(s.owner, { secretId: s.secret });
    queue.jobs.length = 0;

    await checkSource(added, null);
    await readStatement(id);

    expect(jobsNamed("statement-read")).toEqual([]);
    const rows = await db.select().from(financeStatements);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id, status: "needs_password" });
    expect(rows[0].deletedAt).not.toBeNull();
  });

  it("aren't brought back by a copy of the same file", async () => {
    const s = await setup("not-it");
    const first = await readOne(s);
    await remove(first);
    // Its mailbox gone, a copy would otherwise take its place.
    const other = { ...s, mailbox: await seedMailbox(s.owner) };
    await db.delete(financeMailboxes).where(eq(financeMailboxes.id, s.mailbox));
    await updateSecret(s.owner, s.secret, { value: PASSWORD });

    const copy = await readOne(other);

    expect((await statement(copy)).status).toBe("duplicate");
    expect(await booksOf(s.owner)).toHaveLength(0);
  });
});

describe("the hourly AI limit", () => {
  it("is waited out, not counted as a failure", async () => {
    const s = await setup();
    const id = await seedStatement(s, mail());
    for (let i = 0; i <= AI_LIMITS.statement; i++) {
      await aiLimitReached("statement", s.owner);
    }
    vi.mocked(extractStatement).mockRejectedValue(
      new AiUnavailableError("The hourly limit for this is used up."),
    );

    const thrown = await readStatement(id, { lastAttempt: true }).catch(
      (error: unknown) => error,
    );

    expect(thrown).toBeInstanceOf(StatementLimitError);
    const { waitMs } = thrown as StatementLimitError;
    expect(waitMs).toBeGreaterThan(0);
    expect(waitMs).toBeLessThanOrEqual(3_601_000);
    expect(await statement(id)).toMatchObject({
      status: "reading",
      error: null,
    });
  });
});

describe("a saved password that can't be opened", () => {
  it("is asked for again, not chosen", async () => {
    const s = await setup();
    await db
      .update(financeSecrets)
      .set({ valueEncrypted: "garbage" })
      .where(eq(financeSecrets.id, s.secret));

    const id = await readOne(s);

    expect(await statement(id)).toMatchObject({
      status: "needs_password",
      error: expect.stringContaining("enter it again"),
    });
  });
});

describe("failures", () => {
  it("throws while the AI is unavailable, and fails on the last attempt", async () => {
    const s = await setup();
    const id = await seedStatement(s, mail());
    vi.mocked(extractStatement).mockRejectedValue(
      new AiUnavailableError("The AI provider could not be reached."),
    );

    await expect(readStatement(id)).rejects.toThrow(id);
    expect((await statement(id)).status).toBe("reading");

    await expect(readStatement(id, { lastAttempt: true })).rejects.toThrow();
    expect(await statement(id)).toMatchObject({
      status: "failed",
      error: expect.stringContaining("AI model"),
    });
    expect(await booksOf(s.owner)).toEqual([]);
  });

  it("puts no secret value in errors, audit rows or job data", async () => {
    const s = await setup("Sup3r-Secret-Wrong");
    mail();
    await checkSource(s.source, null);
    const [row] = await db.select().from(financeStatements);
    await readStatement(row.id);
    await updateSecret(s.owner, s.secret, { value: PASSWORD });
    await readStatement(row.id);
    const retried = await seedStatement(s, mail("card-aes128"));
    vi.mocked(extractStatement).mockRejectedValue(
      new Error(`boom ${PASSWORD} 50100012341234`),
    );
    await seedAccount(s.owner, { type: "credit_card", last4: "4321" });
    const thrown = await readStatement(retried, { lastAttempt: true }).catch(
      (error: Error) => `${error.message} ${error.stack} ${error.cause}`,
    );

    const everything = JSON.stringify([
      thrown,
      queue.jobs,
      await db.select().from(auditLogs),
      await db.select().from(financeStatements),
    ]);
    expect(thrown).toContain(retried);
    for (const secret of [
      PASSWORD,
      "Sup3r-Secret-Wrong",
      "50100012341234",
      "SAMPLE STORE",
    ]) {
      expect(everything).not.toContain(secret);
    }
    expect(queue.jobs.map((job) => job.data)).toContainEqual({
      statementId: row.id,
    });
  });
});

describe("checking a source", () => {
  it("records each PDF once and queues it, oldest first and 24 at most", async () => {
    const s = await setup();
    // Gmail lists the newest first.
    const newestFirst = Array.from({ length: 30 }, () => mail());

    await checkSource(s.source, null);

    const rows = await db.select().from(financeStatements);
    expect(rows).toHaveLength(24);
    expect(rows.map((r) => r.gmailMessageId).sort()).toEqual(
      newestFirst
        .slice(6)
        .map((m) => m.id)
        .sort(),
    );
    expect(rows[0]).toMatchObject({
      userId: s.owner,
      sourceId: s.source,
      mailboxId: s.mailbox,
      partId: "1",
      fileName: "statement.pdf",
      status: "reading",
    });
    expect(jobsNamed("statement-read")).toHaveLength(24);
    expect(jobsNamed("statement-read")[0].opts).toMatchObject({
      deduplication: {
        id: expect.stringMatching(/^statement-read:/),
        keepLastIfActive: true,
      },
    });
    expect(vi.mocked(listGmailMessageIds).mock.calls[0][1].query).toBe(
      `(from:${SENDER}) has:attachment filename:pdf newer_than:5d`,
    );

    vi.mocked(getGmailMessage).mockClear();
    await checkSource(s.source, null);
    // Only the six left are read; the recorded ones are not fetched again.
    expect(getGmailMessage).toHaveBeenCalledTimes(6);
    expect(await db.select().from(financeStatements)).toHaveLength(30);
  });

  it("queues a statement again when a crash left it with no job", async () => {
    const s = await setup();
    const id = await seedStatement(s, mail());

    await checkSource(s.source, null);

    expect(jobsNamed("statement-read").map((j) => j.data)).toEqual([
      { statementId: id },
    ]);
  });

  it("keeps quotes and operators as plain words, and an OR in brackets", async () => {
    const s = await setup();
    await db
      .update(financeStatementSources)
      .set({
        conditions: {
          combinator: "or",
          conditions: [
            { field: "from", value: SENDER },
            { field: "subject", value: 'card" OR from:x {a} -b' },
          ],
        },
      })
      .where(eq(financeStatementSources.id, s.source));

    await checkSource(s.source, "2026-01-01");

    expect(vi.mocked(listGmailMessageIds).mock.calls[0][1].query).toBe(
      [
        `(from:${SENDER} OR subject:"card OR from:x {a} -b")`,
        "has:attachment filename:pdf",
        // Midnight in India.
        `after:${Date.parse("2025-12-31T18:30:00Z") / 1000}`,
      ].join(" "),
    );
  });

  it("reads mail from any address the rule names, and from no other it matches", async () => {
    const s = await setup();
    const recorded = () =>
      db
        .select()
        .from(financeStatements)
        .where(eq(financeStatements.userId, s.owner));
    await db
      .update(financeStatementSources)
      .set({
        conditions: {
          combinator: "or",
          conditions: [
            { field: "from", value: "other.example" },
            { field: "from", value: "bank.example" },
            { field: "subject", value: "statement" },
          ],
        },
      })
      .where(eq(financeStatementSources.id, s.source));
    mail();
    await checkSource(s.source, null);
    expect(await recorded()).toHaveLength(1);

    await db
      .update(financeStatementSources)
      .set({
        conditions: {
          combinator: "or",
          conditions: [
            { field: "from", value: "other.example" },
            { field: "subject", value: "statement" },
          ],
        },
      })
      .where(eq(financeStatementSources.id, s.source));
    mail();
    await checkSource(s.source, null);
    expect(await recorded()).toHaveLength(1);
  });

  it("says so when the stored conditions can't be searched for", async () => {
    const s = await setup();
    await db
      .update(financeStatementSources)
      .set({ conditions: { combinator: "and", conditions: [] } })
      .where(eq(financeStatementSources.id, s.source));
    await checkSource(s.source, null);
    expect(listGmailMessageIds).not.toHaveBeenCalled();
    const [row] = await db
      .select()
      .from(financeStatementSources)
      .where(eq(financeStatementSources.id, s.source));
    expect(row.lastError).toBe(
      "This rule can't be searched for. Edit its conditions.",
    );
  });

  it("does nothing for a source that is off", async () => {
    const s = await setup();
    mail();
    await db
      .update(financeStatementSources)
      .set({ enabled: false })
      .where(
        and(
          eq(financeStatementSources.id, s.source),
          eq(financeStatementSources.userId, s.owner),
        ),
      );

    await checkSource(s.source, null);

    expect(listGmailMessageIds).not.toHaveBeenCalled();
  });
});

describe("the mail sync", () => {
  it("queues a check of the owner's sources, and polls owners who only have those", async () => {
    const s = await setup();
    await seedSource(s.owner, { enabled: false });

    expect(await mailboxesToSync()).toEqual([s.mailbox]);
    await syncMailbox(s.mailbox);

    expect(queue.jobs).toMatchObject([
      {
        queue: STATEMENT_QUEUE,
        name: "statement-check",
        data: { sourceId: s.source, since: null },
      },
    ]);
    expect(STATEMENT_QUEUE).not.toBe(MAIL_QUEUE);
  });

  it("succeeds when the statement check cannot be queued", async () => {
    const s = await setup();
    await db.insert(financeMailQueries).values({
      id: randomUUID(),
      userId: s.owner,
      name: "Alerts",
      conditions: {
        combinator: "and",
        conditions: [{ field: "from", value: "alerts@bank.example" }],
      },
      gmailQuery: "from:alerts@bank.example",
      autoImport: true,
    });
    vi.mocked(importMail).mockResolvedValue({
      scanned: 1,
      imported: 1,
      skipped: 0,
      failed: 0,
      alreadyRead: 0,
      more: false,
      transactionIds: [],
      verifiedSenders: {},
      error: null,
    });
    queue.down = true;
    const log = vi.spyOn(console, "error").mockImplementation(() => {});

    const stats = await syncMailbox(s.mailbox);

    expect(stats).toMatchObject({ imported: 1, error: null });
    expect(log).toHaveBeenCalledWith(
      `[mail] queueing the statement check for ${s.mailbox} failed`,
    );
    log.mockRestore();
  });
});

describe("a transfer between pooled cards and an overlapping statement", () => {
  const AMOUNT = 200_000;
  const DAY = "2026-12-03";
  type Side = "debit" | "credit";

  /** Cards One and Two on one bill, and a transfer between them. */
  async function pooled() {
    const s = await setup();
    const bankId = randomUUID();
    const groupId = randomUUID();
    await db
      .insert(financeInstitutions)
      .values({ id: bankId, userId: s.owner, name: "Sample Bank" });
    await db.insert(financeCreditLimitGroups).values({
      id: groupId,
      userId: s.owner,
      institutionId: bankId,
      name: "Shared",
      creditLimit: 1_000_000,
    });
    const card = {
      type: "credit_card" as const,
      institutionId: bankId,
      limitGroupId: groupId,
    };
    const one = await seedAccount(s.owner, {
      ...card,
      name: "One",
      last4: "4321",
      dueDay: 20,
    });
    const two = await seedAccount(s.owner, {
      ...card,
      name: "Two",
      last4: "8765",
    });
    const transfer = await seedRow(s.owner, one, {
      type: "transfer",
      settledAccountId: two,
      amount: AMOUNT,
      occurredAt: new Date(`${DAY}T06:30:00Z`),
    });

    /** A statement of card One printing these sides of the transfer. */
    const read = async (
      file: "card-aes128" | "bank-rc4",
      printed: [Side, string][],
    ) => {
      vi.mocked(extractStatement).mockResolvedValue({
        ok: true,
        statement: {
          periodStart: "2026-12-01",
          periodEnd: "2026-12-31",
          // What is owed: spends raise it, credits lower it.
          opening: 1_000_000,
          closing: printed.reduce(
            (owed, [direction]) =>
              owed + (direction === "debit" ? AMOUNT : -AMOUNT),
            1_000_000,
          ),
          lines: printed.map(([direction, day], position) => ({
            position,
            day,
            description: "SAMPLE TRANSFER",
            reference: null,
            direction,
            amount: AMOUNT,
            balanceAfter: null,
          })),
        },
      });
      const id = await seedStatement(s, mail(file));
      await db
        .update(financeStatements)
        .set({ accountId: one })
        .where(eq(financeStatements.id, id));
      await readStatement(id);
      expect(await statement(id)).toMatchObject({ status: "checked" });
      return id;
    };
    return { s, transfer, read };
  }

  const cases: {
    name: string;
    held: [Side, string][];
    printed: [Side, string][];
  }[] = [
    {
      name: "A: both sides held, on different days",
      held: [
        ["debit", DAY],
        ["credit", "2026-12-04"],
      ],
      printed: [
        ["debit", DAY],
        ["credit", "2026-12-04"],
      ],
    },
    {
      name: "B: only the debit held",
      held: [["debit", DAY]],
      printed: [
        ["debit", DAY],
        ["credit", "2026-12-04"],
      ],
    },
    {
      name: "C: only the credit held",
      held: [["credit", DAY]],
      printed: [
        ["credit", DAY],
        ["debit", "2026-12-04"],
      ],
    },
  ];

  it.each(cases)("$name", async ({ held, printed }) => {
    const { s, transfer, read } = await pooled();
    await read("card-aes128", held);

    const id = await read("bank-rc4", printed);

    const both = printed.map(() => ({
      outcome: "matched",
      transactionId: transfer,
    }));
    const expectBoth = async () => {
      expect(await linesOf(id)).toMatchObject(both);
      expect((await booksOf(s.owner)).map((r) => r.id)).toEqual([transfer]);
    };
    await expectBoth();

    // Rechecked with both lines open, then with each kept in turn.
    const lines = await linesOf(id);
    for (const open of [lines, [lines[0]], [lines[1]]]) {
      for (const { id: lineId } of open) {
        await db
          .update(financeStatementLines)
          .set({ outcome: "unclear", transactionId: null })
          .where(eq(financeStatementLines.id, lineId));
      }
      await recheckStatement(s.owner, id);
      await expectBoth();
    }
  });
});

describe("a bank alert for a payment a statement lists", () => {
  /** Imports one alert through the mail importer's own recording. */
  async function alert(
    s: Awaited<ReturnType<typeof setup>>,
    extra: {
      day?: string;
      currency?: string;
      reference?: string;
      amount?: number;
    } = {},
  ) {
    const { record } =
      await vi.importActual<typeof import("./mail-importer")>(
        "./mail-importer",
      );
    const day = extra.day ?? "2026-12-02";
    const draft = draftRow({
      ownerId: s.owner,
      context: await loadDraftContext(s.owner),
      source: "gmail",
      match: { accountId: s.account, instrumentId: null },
      figures: {
        amount: extra.amount ?? 25_000,
        currency: extra.currency ?? "INR",
        direction: "debit",
        occurredAt: new Date(`${day}T10:00:00Z`),
        description: "SAMPLE GYM alert",
        counterparty: null,
        reference: extra.reference ?? null,
        balanceAfter: null,
      },
      text: "SAMPLE GYM alert",
    });
    const { status } = await record(
      s.owner,
      s.mailbox,
      mail(),
      { status: "imported", parser: "ai", ...draft },
      "new",
    );
    const [row] = await db
      .select()
      .from(financeTransactions)
      .where(eq(financeTransactions.id, draft.row.id as string));
    return { status, row };
  }

  /** A checked statement of December that added a payment on each day. */
  async function listed(days: string[], reference: string | null = null) {
    const s = await setup();
    vi.mocked(extractStatement).mockResolvedValue({
      ok: true,
      statement: {
        periodStart: "2026-12-01",
        periodEnd: "2026-12-31",
        opening: 1_000_000,
        closing: 1_000_000 - days.length * 25_000,
        lines: days.map((day, position) => ({
          position,
          day,
          description: "SAMPLE GYM",
          reference,
          direction: "debit",
          amount: 25_000,
          balanceAfter: 975_000 - position * 25_000,
        })),
      },
    });
    const id = await readOne(s);
    const lines = await linesOf(id);
    expect(lines.map((l) => l.outcome)).toEqual(days.map(() => "added"));
    return { s, rows: lines.map((l) => l.transactionId as string) };
  }

  const pairedWith = (id: string) =>
    expect.stringContaining(`Paired with payment ${id}:`);

  it("keeps the alert as ignored beside the statement's row", async () => {
    const { s, rows } = await listed(["2026-12-02"]);

    const found = await alert(s);

    expect(found.status).toBe("skipped");
    expect(found.row).toMatchObject({
      status: "ignored",
      notes: pairedWith(rows[0]),
    });
    expect(await booksOf(s.owner)).toHaveLength(2);
  });

  /** The next statement, with one equal payment on 1 January. */
  async function january(
    s: Awaited<ReturnType<typeof setup>>,
    reference: string | null = null,
  ) {
    vi.mocked(extractStatement).mockResolvedValue({
      ok: true,
      statement: {
        periodStart: "2027-01-01",
        periodEnd: "2027-01-31",
        opening: 975_000,
        closing: 950_000,
        lines: [
          {
            position: 0,
            day: "2027-01-01",
            description: "SAMPLE GYM",
            reference,
            direction: "debit",
            amount: 25_000,
            balanceAfter: 950_000,
          },
        ],
      },
    });
    return readOne(s, "bank-rc4");
  }

  it.each([
    ["without a reference", null],
    ["with the alert's reference", "612345678901"],
  ])(
    "adds the next statement's payment although its alert was paired, %s",
    async (_name, reference) => {
      const { s, rows } = await listed(["2026-12-31"]);
      const [first] = await db
        .select({ id: financeStatements.id })
        .from(financeStatements)
        .where(eq(financeStatements.userId, s.owner));
      // The second payment, dated in December but listed in January.
      const paired = await alert(s, {
        day: "2026-12-31",
        reference: reference ?? undefined,
      });
      expect(paired.row.notes).toEqual(pairedWith(rows[0]));

      const next = await january(s, reference);

      const [line] = await linesOf(next);
      expect(line.outcome).toBe("added");
      expect(line.transactionId).not.toBe(paired.row.id);
      expect(
        (await booksOf(s.owner)).filter((r) => r.status === "needs_review"),
      ).toHaveLength(2);
      const before = [await linesOf(first.id), await booksOf(s.owner)];
      await recheckStatement(s.owner, first.id);
      expect([await linesOf(first.id), await booksOf(s.owner)]).toEqual(before);
    },
  );

  it("still matches a row the owner ignored themselves", async () => {
    const s = await setup();
    const ignored = await seedRow(s.owner, s.account, {
      status: "ignored",
      occurredAt: new Date("2027-01-01T06:30:00Z"),
    });

    const id = await january(s);

    expect((await linesOf(id))[0]).toMatchObject({
      outcome: "matched",
      transactionId: ignored,
    });
  });

  it("doesn't pair an alert with a statement row the owner ignored", async () => {
    const { s, rows } = await listed(["2026-12-02"]);
    await db
      .update(financeTransactions)
      .set({ status: "ignored" })
      .where(eq(financeTransactions.id, rows[0]));

    const found = await alert(s);

    expect(found.row).toMatchObject({ status: "needs_review", notes: null });
  });

  it("matches an alert imported before the statement instead", async () => {
    const s = await setup();
    const first = await alert(s);

    const id = await readOne(s);

    expect((await linesOf(id))[0]).toMatchObject({
      outcome: "matched",
      transactionId: first.row.id,
    });
  });

  it("pairs two equal payments one to one, nearest day first", async () => {
    const { s, rows } = await listed(["2026-12-02", "2026-12-04"]);

    const later = await alert(s, { day: "2026-12-04" });
    const earlier = await alert(s, { day: "2026-12-04" });
    const third = await alert(s, { day: "2026-12-04" });

    expect(later.row.notes).toEqual(pairedWith(rows[1]));
    expect(earlier.row.notes).toEqual(pairedWith(rows[0]));
    expect(third.row).toMatchObject({ status: "needs_review", notes: null });
  });

  it("leaves an alert dated after the period alone", async () => {
    const { s } = await listed(["2026-12-31"]);

    const found = await alert(s, { day: "2027-01-01" });

    expect(found.row.status).toBe("needs_review");
  });

  it("leaves a foreign-currency alert alone", async () => {
    const { s } = await listed(["2026-12-02"]);

    const found = await alert(s, { currency: "USD" });

    expect(found.row.status).toBe("needs_review");
  });

  it("skips an alert with the statement row's reference, as before", async () => {
    const { s } = await listed(["2026-12-02"], "612345678901");

    const found = await alert(s, { reference: "612345678901" });

    expect(found.status).toBe("skipped");
    expect(found.row).toBeUndefined();
    expect(await booksOf(s.owner)).toHaveLength(1);
  });
});
