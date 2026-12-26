import { randomBytes, randomUUID } from "node:crypto";
import { and, asc, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { actAs } from "@/lib/actions";
import { db } from "@/lib/db";
import { appAccess } from "@/lib/db/schema/access";
import { auditLogs } from "@/lib/db/schema/audit";
import { user } from "@/lib/db/schema/auth";
import {
  financeAccounts,
  financeMailboxes,
  financeStatementLines,
  financeStatementSources,
  financeStatements,
} from "@/lib/db/schema/finance";
import { getGmailAttachment, getGmailMessage } from "@/lib/google/gmail";
import {
  newFinanceAccountId,
  newFinanceStatementId,
  newFinanceStatementSourceId,
} from "@/lib/ids";
import { runTool } from "./assistant-tools";
import { extractStatement } from "./statement-extract";
import { readStatement } from "./statement-importer";
import { readPdf } from "./statement-pdf";

const queue = vi.hoisted(() => ({ reads: [] as string[] }));
type Person = Parameters<typeof actAs>[0];
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("./mail-queue", async (original) => ({
  ...(await original<typeof import("./mail-queue")>()),
  enqueueStatementRead: vi.fn(async (id: string) => {
    queue.reads.push(id);
  }),
}));
vi.mock("./mailboxes", async (original) => ({
  ...(await original<typeof import("./mailboxes")>()),
  mailboxAccessToken: vi.fn(async () => "token"),
}));
vi.mock("./statement-pdf", async (original) => ({
  ...(await original<typeof import("./statement-pdf")>()),
  readPdf: vi.fn(),
}));
vi.mock("./statement-extract", async (original) => ({
  ...(await original<typeof import("./statement-extract")>()),
  extractStatement: vi.fn(),
}));
vi.mock("@/lib/google/gmail", async (original) => ({
  ...(await original<typeof import("@/lib/google/gmail")>()),
  getGmailMessage: vi.fn(),
  getGmailAttachment: vi.fn(),
}));

process.env.GOOGLE_TOKEN_ENCRYPTION_KEY = randomBytes(32).toString("base64");
const SENDER = "statements@bank.example";

const head = (number: string, type: string, opening: string) => [
  `Account Number  : ${number}`,
  `Account Type  : ${type}`,
  "Statement From  : 01/11/2026 To 30/11/2026",
  `Opening Balance  : ${opening}`,
];
const box = (...f: string[]) => [
  "Opening Balance     Debit Amount     Credit Amount     Closing Balance",
  f[0].padEnd(20) + f[1].padEnd(17) + f[2].padEnd(18) + f[3],
];
const PAGES = [
  [
    ...head("50100000001234", "SAVINGS", "10,000.00"),
    "Txn Date    Narration              Withdrawals      Deposits    Closing Balance",
    "01/11/2026  UPI-SAMPLE STORE            500.00                         9,500.00",
  ],
  [
    ...head("50200000005678", "CURRENT", "0.00"),
    ...box("0.00", "0.00", "0.00", "0.00"),
  ],
];

beforeEach(() => {
  queue.reads.length = 0;
  // The bytes are the name in the mail's id, so equal names are equal files.
  vi.mocked(getGmailAttachment).mockImplementation(async (_token, id) =>
    new TextEncoder().encode(id.split(":")[1]),
  );
  vi.mocked(readPdf).mockResolvedValue({
    ok: true,
    lines: PAGES.flatMap((page, i) =>
      page.map((text) => ({ page: i + 1, text })),
    ),
  });
  vi.mocked(getGmailMessage).mockImplementation(
    async (_token, id) =>
      ({
        id,
        verifiedFrom: SENDER,
        attachments: [
          {
            filename: "s.pdf",
            mimeType: "application/pdf",
            size: 10,
            partId: "1",
            attachmentId: "a",
          },
        ],
      }) as never,
  );
  vi.mocked(extractStatement)
    .mockReset()
    .mockResolvedValue({
      ok: true,
      statement: {
        periodStart: "2026-11-01",
        periodEnd: "2026-11-30",
        opening: 1_000_000,
        closing: 950_000,
        lines: [
          {
            position: 0,
            day: "2026-11-01",
            description: "UPI-SAMPLE STORE",
            reference: null,
            direction: "debit",
            amount: 50_000,
            balanceAfter: 950_000,
          },
        ],
      },
    });
});

async function account(
  owner: string,
  last4: string,
  type: "savings" | "current",
) {
  const id = newFinanceAccountId();
  await db.insert(financeAccounts).values({
    id,
    userId: owner,
    type,
    name: type,
    last4,
    createdAt: new Date("2026-01-01T00:00:00Z"),
  });
  return id;
}

async function setup() {
  const owner = randomUUID();
  const [row] = await db
    .insert(user)
    .values({ id: owner, name: "Asha Sample", email: `${owner}@example.com` })
    .returning();
  await db.insert(appAccess).values({ userId: owner, app: "finance" });
  const savings = await account(owner, "1234", "savings");
  const source = newFinanceStatementSourceId();
  await db.insert(financeStatementSources).values({
    id: source,
    userId: owner,
    name: SENDER,
    conditions: {
      combinator: "and",
      conditions: [{ field: "from", value: SENDER }],
    },
    accountId: savings,
  });
  return { owner, person: row as Person, savings, source };
}

/** A mail with the PDF, in a mailbox of its own; the file differs by `file`. */
async function arrive(
  { owner, source }: { owner: string; source: string },
  file: string,
) {
  const mailbox = randomUUID();
  await db.insert(financeMailboxes).values({
    id: mailbox,
    userId: owner,
    email: `${mailbox}@example.com`,
    refreshTokenEncrypted: "x",
    scope: "x",
  });
  const id = newFinanceStatementId();
  await db.insert(financeStatements).values({
    id,
    userId: owner,
    sourceId: source,
    mailboxId: mailbox,
    gmailMessageId: `${randomUUID()}:${file}`,
    partId: "1",
    fileName: "s.pdf",
    receivedAt: new Date(),
    status: "reading",
  });
  return id;
}

/** Reads a statement and whatever it queued. */
async function readAll(id: string) {
  await readStatement(id);
  for (const next of queue.reads.splice(0)) await readStatement(next);
}

const rowsOf = (owner: string) =>
  db
    .select()
    .from(financeStatements)
    .where(eq(financeStatements.userId, owner))
    .orderBy(asc(financeStatements.createdAt), asc(financeStatements.section));

describe("a PDF with two accounts", () => {
  it("is a statement per account, and one doesn't hold back the other", async () => {
    const s = await setup();
    await readAll(await arrive(s, "nov"));
    expect(await rowsOf(s.owner)).toMatchObject([
      {
        section: 0,
        status: "checked",
        accountId: s.savings,
        accountHint: "Savings account ··1234",
        closing: 950_000,
      },
      {
        section: 1,
        status: "needs_account",
        accountId: null,
        accountHint: "Current account ··5678",
        error: expect.stringContaining("Current account ··5678"),
      },
    ]);
  });

  it("checks an empty account the app knows, though the sender names another", async () => {
    const s = await setup();
    const current = await account(s.owner, "5678", "current");
    await readAll(await arrive(s, "nov"));
    const [, second] = await rowsOf(s.owner);
    expect(second).toMatchObject({
      status: "checked",
      accountId: current,
      periodStart: "2026-11-01",
      periodEnd: "2026-11-30",
      opening: 0,
      closing: 0,
    });
    expect(
      await db
        .select()
        .from(financeStatementLines)
        .where(eq(financeStatementLines.statementId, second.id)),
    ).toEqual([]);
    expect(extractStatement).toHaveBeenCalledTimes(1);
  });

  it("adds the other account once when it is read twice", async () => {
    const s = await setup();
    vi.mocked(extractStatement).mockResolvedValueOnce({
      ok: false,
      reason: "No.",
      kind: "unreadable",
      reading: null,
    });
    const id = await arrive(s, "nov");
    await readAll(id);
    await readAll(id);
    expect((await rowsOf(s.owner)).map((r) => [r.section, r.status])).toEqual([
      [0, "checked"],
      [1, "needs_account"],
    ]);
  });

  it("is kept once when two mailboxes get it", async () => {
    const s = await setup();
    await readAll(await arrive(s, "nov"));
    await readAll(await arrive(s, "nov"));
    expect((await rowsOf(s.owner)).map((r) => r.status)).toEqual([
      "checked",
      "needs_account",
      "duplicate",
    ]);
  });
});

describe("skipping an account", () => {
  const call = (person: Person, name: string, input: Record<string, unknown>) =>
    actAs(person, () => runTool(name, input, { ownerId: person.id }));
  const second = async (owner: string) =>
    (await rowsOf(owner)).filter((r) => r.section === 1);

  it("skips it in every waiting statement and in later ones", async () => {
    const s = await setup();
    await readAll(await arrive(s, "oct"));
    await readAll(await arrive(s, "nov"));
    const [first] = await second(s.owner);

    expect(
      await call(s.person, "skip_statement", { id: first.id }),
    ).toMatchObject({ error: false });
    await readAll(await arrive(s, "dec"));

    expect((await second(s.owner)).map((r) => r.status)).toEqual([
      "skipped",
      "skipped",
      "skipped",
    ]);
    expect(
      await db
        .select()
        .from(auditLogs)
        .where(
          and(
            eq(auditLogs.userId, s.owner),
            eq(auditLogs.action, "finance.statement.skipped"),
          ),
        ),
    ).toHaveLength(2);
  });

  it("is over once the account is added", async () => {
    const s = await setup();
    await readAll(await arrive(s, "oct"));
    const [first] = await second(s.owner);
    await call(s.person, "skip_statement", { id: first.id });
    const current = await account(s.owner, "5678", "current");
    await readAll(await arrive(s, "nov"));
    expect((await second(s.owner)).map((r) => [r.status, r.accountId])).toEqual(
      [
        ["skipped", null],
        ["checked", current],
      ],
    );

    await call(s.person, "retry_statement", {
      id: first.id,
      accountId: current,
    });
    await readAll(first.id);
    expect((await second(s.owner))[0].status).toBe("checked");
  });

  it("refuses a checked statement and another person's", async () => {
    const s = await setup();
    const other = await setup();
    await readAll(await arrive(s, "nov"));
    const [checked, waiting] = await rowsOf(s.owner);
    for (const [person, id] of [
      [s.person, checked.id],
      [other.person, waiting.id],
    ] as const) {
      expect(await call(person, "skip_statement", { id })).toMatchObject({
        error: true,
      });
    }
    expect((await rowsOf(s.owner)).map((r) => r.status)).toEqual([
      "checked",
      "needs_account",
    ]);
  });
});
