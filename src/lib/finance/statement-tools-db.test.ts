import { randomBytes, randomUUID } from "node:crypto";
import { asc, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { actAs } from "@/lib/actions";
import { db } from "@/lib/db";
import { appAccess } from "@/lib/db/schema/access";
import { auditLogs } from "@/lib/db/schema/audit";
import { user } from "@/lib/db/schema/auth";
import {
  type FinanceStatementLine,
  type FinanceStatementStatus,
  financeAccounts,
  financeMailboxes,
  financeSecrets,
  financeStatementLines,
  financeStatementSources,
  financeStatements,
  financeTransactions,
} from "@/lib/db/schema/finance";
import { financeDayKey } from "@/lib/finance/model";
import { createSecret, openSecret } from "@/lib/finance/secrets";
import {
  newFinanceAccountId,
  newFinanceStatementId,
  newFinanceStatementLineId,
  newFinanceStatementSourceId,
  newFinanceTransactionId,
} from "@/lib/ids";
import {
  describeCall,
  FINANCE_TOOLS,
  findTool,
  runTool,
} from "./assistant-tools";
import { getReconciliationSummary } from "./statement-queries";

/** Every job the queue was asked to add, in order. */
const queue = vi.hoisted(() => ({
  jobs: [] as { name: string; data: Record<string, unknown> }[],
  down: false,
}));

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("bullmq", () => ({
  Queue: class {
    async add(name: string, data: Record<string, unknown>) {
      if (queue.down) throw new Error("queue down");
      queue.jobs.push({ name, data });
    }
    async close() {}
  },
}));
vi.mock("@/lib/redis", () => ({ createRedis: () => ({}) }));

process.env.GOOGLE_TOKEN_ENCRYPTION_KEY = randomBytes(32).toString("base64");

const VALUE = "SAMP0101 sample pass";

/** A tool's input fields; a missing tool fails the test by name. */
function shapeOf(name: string): Record<string, unknown> {
  const found = findTool(name);
  if (!found) throw new Error(`no tool called ${name}`);
  return found.input.shape;
}

const STATEMENT_TOOLS = [
  "list_secrets",
  "list_statement_sources",
  "list_statements",
  "get_statement",
  "suggest_statement_fixes",
  "rename_secret",
  "delete_secret",
  "save_statement_source",
  "delete_statement_source",
  "check_older_statements",
  "retry_statement",
  "skip_statement",
  "delete_statements",
  "restore_statements",
  "recheck_statement",
  "resolve_statement_line",
  "fix_statement_entry",
];

beforeEach(() => {
  queue.jobs = [];
  queue.down = false;
});

/** The month `back` months before this one in India, as YYYY-MM. */
function monthsAgo(back: number) {
  const [year, month] = financeDayKey(new Date()).split("-").map(Number);
  return new Date(Date.UTC(year, month - 1 - back, 1))
    .toISOString()
    .slice(0, 7);
}

async function seedPerson() {
  const id = randomUUID();
  const [person] = await db
    .insert(user)
    .values({ id, name: "Asha Sample", email: `${id}@example.com` })
    .returning();
  await db.insert(appAccess).values({ userId: id, app: "finance" });
  return person as Parameters<typeof actAs>[0];
}

type Person = Awaited<ReturnType<typeof seedPerson>>;

/** Calls a tool the way the assistant and MCP do: as the person. */
const call = (person: Person, name: string, input: Record<string, unknown>) =>
  actAs(person, () => runTool(name, input, { ownerId: person.id }));

async function seedAccount(person: Person, type = "savings") {
  const id = newFinanceAccountId();
  await db.insert(financeAccounts).values({
    id,
    userId: person.id,
    type: type as "savings",
    name: `Sample ${type}`,
    last4: "1234",
    currency: "INR",
  });
  return id;
}

async function seedSecret(person: Person, name = "Sample bank") {
  return (await createSecret(person.id, { name, value: VALUE })).id;
}

const conditionsFrom = (value: string, ...subjects: string[]) => ({
  combinator: "and" as const,
  conditions: [
    { field: "from", value },
    ...subjects.map((subject) => ({ field: "subject", value: subject })),
  ],
});

async function seedSource(
  person: Person,
  values: Partial<typeof financeStatementSources.$inferInsert> = {},
) {
  const id = newFinanceStatementSourceId();
  await db.insert(financeStatementSources).values({
    id,
    userId: person.id,
    name: "bank.example.com",
    conditions: conditionsFrom("bank.example.com"),
    ...values,
  });
  return id;
}

async function seedStatement(
  person: Person,
  status: FinanceStatementStatus,
  values: Partial<typeof financeStatements.$inferInsert> = {},
) {
  const id = newFinanceStatementId();
  const mailboxId = randomUUID();
  await db.insert(financeMailboxes).values({
    id: mailboxId,
    userId: person.id,
    email: `${mailboxId}@example.com`,
    refreshTokenEncrypted: "sealed",
    scope: "gmail.readonly",
  });
  await db.insert(financeStatements).values({
    id,
    userId: person.id,
    mailboxId,
    gmailMessageId: id,
    partId: "1",
    fileName: "statement.pdf",
    receivedAt: new Date("2026-12-01T20:00:00Z"),
    status,
    ...values,
  });
  return id;
}

async function seedLine(
  person: Person,
  statementId: string,
  position: number,
  values: Partial<FinanceStatementLine>,
) {
  const id = newFinanceStatementLineId();
  await db.insert(financeStatementLines).values({
    id,
    statementId,
    userId: person.id,
    position,
    day: "2026-12-03",
    description: "UPI sample payee",
    direction: "debit",
    amount: 125050,
    outcome: "unclear",
    ...values,
  });
  return id;
}

async function seedTransaction(
  person: Person,
  accountId: string,
  values: Partial<typeof financeTransactions.$inferInsert> = {},
) {
  const id = newFinanceTransactionId();
  await db.insert(financeTransactions).values({
    id,
    userId: person.id,
    accountId,
    direction: "debit",
    amount: 99900,
    status: "needs_review",
    occurredAt: new Date("2026-12-03T06:00:00Z"),
    description: "Sample shop",
    ...values,
  });
  return id;
}

const secretName = async (id: string) =>
  (
    await db
      .select({ name: financeSecrets.name })
      .from(financeSecrets)
      .where(eq(financeSecrets.id, id))
  )[0]?.name;

const sourceRow = async (id: string) =>
  (
    await db
      .select()
      .from(financeStatementSources)
      .where(eq(financeStatementSources.id, id))
  )[0];

const lineRow = async (id: string) =>
  (
    await db
      .select()
      .from(financeStatementLines)
      .where(eq(financeStatementLines.id, id))
  )[0];

const statementRow = async (id: string) =>
  (
    await db
      .select()
      .from(financeStatements)
      .where(eq(financeStatements.id, id))
  )[0];

/** A checked December statement of a savings account. */
async function seedChecked(
  person: Person,
  values: Partial<typeof financeStatements.$inferInsert> = {},
) {
  const accountId = await seedAccount(person);
  const statementId = await seedStatement(person, "checked", {
    accountId,
    periodStart: "2026-12-01",
    periodEnd: "2026-12-31",
    ...values,
  });
  return { accountId, statementId };
}

type Page = {
  total: number;
  offset: number;
  more: boolean;
  nextOffset?: number;
  lines: { lineId: string; outcome: string }[];
  booksOnly: { id: string }[];
  [key: string]: unknown;
};

/** One page of get_statement; a cut-off result would not parse. */
async function page(person: Person, input: Record<string, unknown>) {
  const answer = await call(person, "get_statement", input);
  expect(answer.error).toBeFalsy();
  expect(answer.content.length).toBeLessThanOrEqual(16_000);
  return JSON.parse(answer.content) as Page;
}

/** Every page of one selection, in order. */
async function allPages(person: Person, input: Record<string, unknown>) {
  const pages = [await page(person, input)];
  for (let last = pages[0]; last.more; last = pages[pages.length - 1]) {
    pages.push(await page(person, { ...input, offset: last.nextOffset }));
  }
  return pages;
}

const lineIds = (pages: Page[]) =>
  pages.flatMap((p) => p.lines.map((line) => line.lineId));

const auditActions = (person: Person) =>
  db
    .select({ action: auditLogs.action })
    .from(auditLogs)
    .where(eq(auditLogs.userId, person.id))
    .orderBy(asc(auditLogs.createdAt))
    .then((rows) => rows.map((row) => row.action));

describe("statement tools: registration", () => {
  it("registers each once, with the right flags", () => {
    const found = FINANCE_TOOLS.filter((t) => STATEMENT_TOOLS.includes(t.name));
    expect(found.map((t) => t.name).sort()).toEqual(
      [...STATEMENT_TOOLS].sort(),
    );
    for (const name of STATEMENT_TOOLS.slice(0, 5)) {
      expect(findTool(name)).toMatchObject({ write: false });
    }
    for (const name of STATEMENT_TOOLS.slice(5)) {
      expect(findTool(name)).toMatchObject({ write: true });
    }
    expect(findTool("delete_secret")).toMatchObject({
      write: true,
      destructive: true,
    });
    expect(findTool("delete_statement_source")).toMatchObject({
      write: true,
      destructive: true,
    });
    expect(findTool("rename_secret")?.destructive).toBeFalsy();
    expect(findTool("resolve_statement_line")?.destructive).toBeFalsy();
  });

  it("takes no password in any input", () => {
    for (const name of STATEMENT_TOOLS) {
      const keys = Object.keys(shapeOf(name));
      expect(keys.filter((k) => /password|value|secret$/i.test(k))).toEqual([]);
    }
  });

  it("tells the model where a password is entered and never to ask for one", () => {
    for (const name of ["list_secrets", "rename_secret", "retry_statement"]) {
      const description = findTool(name)?.description ?? "";
      expect(description).toMatch(/Automation › Settings › PDF passwords/);
      expect(description).toMatch(/never ask/i);
    }
  });

  it("keeps the two reading tools' inputs to ids and a page", () => {
    expect(Object.keys(shapeOf("rename_secret"))).toEqual(["id", "name"]);
    expect(Object.keys(shapeOf("save_statement_source"))).toEqual([
      "id",
      "name",
      "conditions",
      "accountId",
      "secretId",
      "enabled",
    ]);
  });
});

describe("statement tools: secrets", () => {
  it("lists secrets with ids and names, never their values", async () => {
    const person = await seedPerson();
    const secretId = await seedSecret(person, "Family bank");
    const result = await call(person, "list_secrets", {});
    expect(result.error).toBeFalsy();
    expect(result.content).toContain(secretId);
    expect(result.content).toContain("Family bank");
    expect(result.content).not.toMatch(/value|SAMP0101/i);
  });

  it("renames a secret without touching its value", async () => {
    const person = await seedPerson();
    const secretId = await seedSecret(person, "Old name");
    const result = await call(person, "rename_secret", {
      id: secretId,
      name: "New name",
    });
    expect(result.error).toBeFalsy();
    expect(await secretName(secretId)).toBe("New name");
    expect(await openSecret(person.id, secretId)).toBe(VALUE);
    expect(await auditActions(person)).toContain("finance.secret.updated");
  });

  it("deletes an unused secret and refuses one a sender still uses", async () => {
    const person = await seedPerson();
    const used = await seedSecret(person, "Used");
    const unused = await seedSecret(person, "Unused");
    await seedSource(person, { secretId: used });

    const refused = await call(person, "delete_secret", { id: used });
    expect(refused).toMatchObject({ error: true });
    expect(refused.content).toMatch(/Used by/);
    expect(await secretName(used)).toBe("Used");

    const deleted = await call(person, "delete_secret", { id: unused });
    expect(deleted.error).toBeFalsy();
    expect(await secretName(unused)).toBeUndefined();
    expect(await auditActions(person)).toContain("finance.secret.deleted");
  });
});

describe("statement tools: sources", () => {
  it("lists sources with the account and password names beside their ids", async () => {
    const person = await seedPerson();
    const accountId = await seedAccount(person);
    const secretId = await seedSecret(person, "Family bank");
    const sourceId = await seedSource(person, { accountId, secretId });
    const result = await call(person, "list_statement_sources", {});
    const [source] = JSON.parse(result.content);
    expect(source).toMatchObject({
      id: sourceId,
      name: "bank.example.com",
      conditions: conditionsFrom("bank.example.com"),
      matches: "From bank.example.com",
      accountId,
      accountName: "Sample savings",
      accountLast4: "1234",
      secretId,
      secretName: "Family bank",
      enabled: true,
    });
  });

  it("says when a sender was last checked and why a check failed", async () => {
    const person = await seedPerson();
    await seedSource(person, {
      name: "a",
      lastCheckedAt: new Date("2026-12-01T20:00:00Z"),
      lastError: "Connect Gmail again.",
    });
    await seedSource(person, { name: "b" });
    const [checked, never] = JSON.parse(
      (await call(person, "list_statement_sources", {})).content,
    );
    // 20:00 UTC is 01:30 the next day in India.
    expect(checked).toMatchObject({
      lastCheckedAt: "2026-12-02T01:30",
      lastError: "Connect Gmail again.",
    });
    expect(never).toMatchObject({ lastCheckedAt: null, lastError: null });
    expect(findTool("list_statement_sources")?.description).toMatch(
      /lastError/,
    );
  });

  it("changes only the fields given: a missing key keeps it, null clears it", async () => {
    const person = await seedPerson();
    const accountId = await seedAccount(person);
    const secretId = await seedSecret(person);
    const sourceId = await seedSource(person, {
      conditions: conditionsFrom("bank.example.com", "statement"),
      accountId,
      secretId,
    });

    const toggled = await call(person, "save_statement_source", {
      id: sourceId,
      enabled: false,
    });
    expect(toggled.error).toBeFalsy();
    expect(await sourceRow(sourceId)).toMatchObject({
      name: "bank.example.com",
      conditions: conditionsFrom("bank.example.com", "statement"),
      accountId,
      secretId,
      enabled: false,
    });

    await call(person, "save_statement_source", {
      id: sourceId,
      name: "Card",
      secretId: null,
    });
    expect(await sourceRow(sourceId)).toMatchObject({
      name: "Card",
      conditions: conditionsFrom("bank.example.com", "statement"),
      accountId,
      secretId: null,
      enabled: false,
    });

    await call(person, "save_statement_source", {
      id: sourceId,
      accountId: null,
    });
    expect(await sourceRow(sourceId)).toMatchObject({
      name: "Card",
      accountId: null,
      enabled: false,
    });
  });

  it("adds a sender and deletes one", async () => {
    const person = await seedPerson();
    const added = await call(person, "save_statement_source", {
      name: "Alerts",
      conditions: conditionsFrom("alerts.example.com"),
    });
    expect(added.error).toBeFalsy();
    const { id } = JSON.parse(added.content).data;
    expect(await sourceRow(id)).toMatchObject({
      name: "Alerts",
      conditions: conditionsFrom("alerts.example.com"),
      enabled: true,
    });

    const deleted = await call(person, "delete_statement_source", { id });
    expect(deleted.error).toBeFalsy();
    expect(await sourceRow(id)).toBeUndefined();
  });

  it("takes nested conditions, and refuses a rule that trusts nobody", async () => {
    const person = await seedPerson();
    const either = {
      combinator: "or",
      conditions: [
        { field: "from", value: "a.example.com" },
        { field: "from", value: "b.example.com" },
      ],
    };
    const promo = { field: "subject", value: "offer", not: true };
    const added = await call(person, "save_statement_source", {
      name: "Two banks",
      conditions: { combinator: "and", conditions: [either, promo] },
    });
    expect(added.error).toBeFalsy();
    const [rule] = JSON.parse(
      (await call(person, "list_statement_sources", {})).content,
    );
    expect(rule.conditions).toEqual({
      combinator: "and",
      conditions: [either, promo],
    });

    const refused = await call(person, "save_statement_source", {
      id: rule.id,
      conditions: {
        combinator: "and",
        conditions: [{ field: "subject", value: "statement" }],
      },
    });
    expect(refused).toMatchObject({ error: true });
    expect(refused.content).toMatch(/From condition/);
    expect((await sourceRow(rule.id)).conditions).toEqual(rule.conditions);
  });

  it("says when a sender is saved but its check could not start", async () => {
    const person = await seedPerson();
    queue.down = true;
    const added = await call(person, "save_statement_source", {
      name: "Alerts",
      conditions: conditionsFrom("alerts.example.com"),
    });
    expect(added.error).toBeFalsy();
    const { message, data } = JSON.parse(added.content);
    expect(message).toMatch(/saved, but the check could not start/);
    expect(message).toMatch(/check_older_statements/);
    expect(await sourceRow(data.id)).toMatchObject({ enabled: true });

    queue.down = false;
    const changed = await call(person, "save_statement_source", {
      id: data.id,
      conditions: conditionsFrom("alerts.example.com", "statement"),
    });
    expect(JSON.parse(changed.content).message).toBe("Rule updated.");

    const secretId = await seedSecret(person);
    const renamed = await call(person, "rename_secret", {
      id: secretId,
      name: "New name",
    });
    expect(renamed.content).not.toContain("started");
  });

  it("queues a check from the chosen month and refuses a sender that is off", async () => {
    const person = await seedPerson();
    const sourceId = await seedSource(person);
    const asked = await call(person, "check_older_statements", {
      sourceId,
      sinceMonth: monthsAgo(3),
    });
    expect(asked.error).toBeFalsy();
    expect(queue.jobs).toContainEqual({
      name: "statement-check",
      data: { sourceId, since: monthsAgo(3) },
    });

    await db
      .update(financeStatementSources)
      .set({ enabled: false })
      .where(eq(financeStatementSources.id, sourceId));
    const off = await call(person, "check_older_statements", {
      sourceId,
      sinceMonth: monthsAgo(4),
    });
    expect(off).toMatchObject({ error: true });
    expect(off.content).toMatch(/Turn this rule on first/);
  });
});

describe("statement tools: statements", () => {
  it("puts the header first, then counts, then what needs the owner", async () => {
    const person = await seedPerson();
    const { accountId, statementId } = await seedChecked(person, {
      opening: -250,
      closing: 500050,
    });
    // Two rows that could each be the unclear line, and one it lacks.
    const either = [
      await seedTransaction(person, accountId, { amount: 125050 }),
      await seedTransaction(person, accountId, { amount: 125050 }),
    ];
    const extra = await seedTransaction(person, accountId, {
      amount: 4550,
      status: "confirmed",
    });
    const waiting = await seedTransaction(person, accountId);
    const confirmed = await seedTransaction(person, accountId, {
      amount: 7000,
      status: "confirmed",
    });
    const unclearId = await seedLine(person, statementId, 2, {
      balanceAfter: -12345,
    });
    const addedId = await seedLine(person, statementId, 1, {
      amount: 99900,
      day: "2026-12-04",
      outcome: "added",
      transactionId: waiting,
      balanceAfter: null,
    });
    await seedLine(person, statementId, 3, {
      amount: 7000,
      outcome: "added",
      transactionId: confirmed,
    });
    await seedLine(person, statementId, 4, {
      amount: 2500,
      outcome: "matched",
      transactionId: await seedTransaction(person, accountId, {
        amount: 2500,
        status: "confirmed",
      }),
    });

    const data = await page(person, { id: statementId });
    expect(Object.keys(data)).toEqual([
      "id",
      "status",
      "state",
      "error",
      "accountId",
      "accountName",
      "accountLast4",
      "periodStart",
      "periodEnd",
      "opening",
      "closing",
      "mailboxRemoved",
      "balanceCheckInPeriod",
      "balance",
      "sourceId",
      "ruleName",
      "accountHint",
      "fileName",
      "receivedDay",
      "counts",
      "selection",
      "total",
      "offset",
      "more",
      "lines",
      "booksOnly",
      "read",
    ]);
    expect(data).toMatchObject({
      opening: -2.5,
      closing: 5000.5,
      mailboxRemoved: false,
      balanceCheckInPeriod: false,
      counts: {
        unclear: 1,
        added: 2,
        addedToReview: 1,
        matched: 1,
        booksOnly: 1,
      },
      selection: "needs_owner",
      total: 3,
      more: false,
    });
    // Unclear before added, whatever order they are printed in.
    expect(data.lines).toEqual([
      expect.objectContaining({
        lineId: unclearId,
        outcome: "unclear",
        day: "2026-12-03",
        direction: "debit",
        amount: 1250.5,
        balanceAfter: -123.45,
        candidates: either.toSorted().map((id) =>
          expect.objectContaining({
            id,
            amount: 1250.5,
            direction: "debit",
          }),
        ),
      }),
      expect.objectContaining({
        lineId: addedId,
        outcome: "added",
        amount: 999,
        balanceAfter: null,
        transaction: expect.objectContaining({
          id: waiting,
          amount: 999,
          direction: "debit",
          status: "needs_review",
        }),
      }),
    ]);
    expect(data.booksOnly).toEqual([
      expect.objectContaining({
        id: extra,
        amount: 45.5,
        direction: "debit",
        mayBeNext: false,
      }),
    ]);
  });

  it("counts a line whose transaction was deleted as needing the owner", async () => {
    const person = await seedPerson();
    const { accountId, statementId } = await seedChecked(person);
    const waiting = await seedTransaction(person, accountId);
    const added = await seedLine(person, statementId, 1, {
      outcome: "added",
      transactionId: waiting,
    });
    const lostMatch = await seedLine(person, statementId, 2, {
      outcome: "matched",
    });
    const unclear = await seedLine(person, statementId, 3, {});
    const lostAdd = await seedLine(person, statementId, 4, {
      outcome: "added",
    });

    const data = await page(person, { id: statementId });
    // With the unclear lines, ahead of those waiting for review.
    expect(lineIds([data])).toEqual([lostMatch, unclear, lostAdd, added]);
    expect(data.total).toBe(4);
    // Counted and selected as unclear, not as added or matched.
    const counts = { matched: 0, added: 1, unclear: 3 };
    expect(data.counts).toMatchObject(counts);
    const listed = JSON.parse(
      (await call(person, "list_statements", {})).content,
    ).statements[0];
    expect(listed.counts).toMatchObject(counts);
    for (const [outcome, ids] of [
      ["unclear", [lostMatch, unclear, lostAdd]],
      ["added", [added]],
      ["matched", []],
    ] as const) {
      expect(
        lineIds([await page(person, { id: statementId, outcome })]),
        outcome,
      ).toEqual(ids);
    }
    expect(findTool("get_statement")?.description).toMatch(
      /unclear lines and added or matched lines whose transaction was deleted/,
    );
  });

  it("pages through every candidate of one line", async () => {
    const person = await seedPerson();
    const { accountId, statementId } = await seedChecked(person);
    const rows: string[] = [];
    for (let i = 0; i < 23; i++) {
      rows.push(await seedTransaction(person, accountId, { amount: 125050 }));
    }
    const lineId = await seedLine(person, statementId, 1, {});

    type Line = { candidates: { id: string }[]; candidatesTotal?: number };
    const listed = await page(person, { id: statementId });
    const first = listed.lines[0] as unknown as Line;
    expect(first.candidates).toHaveLength(10);
    expect(first.candidatesTotal).toBe(23);

    const pages = await allPages(person, { id: statementId, lineId });
    expect(pages.map((p) => [p.total, p.offset])).toEqual([
      [23, 0],
      [23, 10],
      [23, 20],
    ]);
    expect(
      pages
        .flatMap((p) => (p.lines[0] as unknown as Line).candidates)
        .map((c) => c.id)
        .toSorted(),
    ).toEqual(rows.toSorted());

    const other = await seedChecked(person);
    const wrong = await call(person, "get_statement", {
      id: other.statementId,
      lineId,
    });
    expect(wrong).toMatchObject({ error: true });
    expect(findTool("get_statement")?.description).toMatch(/candidatesTotal/);
  });

  const READ_LINE = {
    day: "2026-12-03",
    description: "SAMPLE STORE",
    direction: "debit" as const,
    amount: 125050,
    balanceAfter: 874950,
    expected: 874950,
    problem: null as string | null,
  };
  const FITS = {
    label: "Opening Balance",
    side: "opening" as const,
    amount: 1000000,
    problem: null as string | null,
  };
  const STRAY = {
    label: "Total Closing Balance",
    side: "closing" as const,
    amount: 9000050,
    problem: "No line has this balance.",
  };

  it("gives what a refused statement read, in rupees", async () => {
    const person = await seedPerson();
    const reading = {
      readAt: "2026-12-20T06:00:00.000Z",
      balances: [FITS, STRAY],
      lines: [
        READ_LINE,
        {
          ...READ_LINE,
          direction: null,
          amount: null,
          expected: null,
          problem: "The AI left this line out.",
        },
      ],
    };
    const id = await seedStatement(person, "not_balanced", { reading });

    const answer = await page(person, { id });
    expect(answer).toMatchObject({
      selection: "read",
      total: 4,
      more: false,
      lines: [],
      booksOnly: [],
    });
    expect(answer.read).toEqual({
      readAt: "2026-12-20T11:30",
      problems: 2,
      balances: [
        { ...FITS, amount: 10000 },
        { ...STRAY, amount: 90000.5 },
      ],
      lines: [
        {
          ...READ_LINE,
          amount: 1250.5,
          balanceAfter: 8749.5,
          expected: 8749.5,
        },
        {
          ...READ_LINE,
          direction: null,
          amount: null,
          balanceAfter: 8749.5,
          expected: null,
          problem: "The AI left this line out.",
        },
      ],
    });

    const wrong = await page(person, { id, onlyProblems: true });
    expect(wrong).toMatchObject({
      selection: "read_problems",
      total: 2,
      read: {
        balances: [{ label: "Total Closing Balance" }],
        lines: [{ problem: "The AI left this line out." }],
      },
    });

    const stranger = await seedPerson();
    expect(await call(stranger, "get_statement", { id })).toMatchObject({
      error: true,
    });
  });

  it("pages a long reading, balances first", async () => {
    const person = await seedPerson();
    const lines = Array.from({ length: 130 }, (_, i) => ({
      ...READ_LINE,
      description: `${i} ${"long words ".repeat(12)}`,
      problem: "The balance printed here is not the one that follows.",
    }));
    const balances = Array.from({ length: 60 }, () => STRAY);
    const id = await seedStatement(person, "unreadable", {
      reading: { readAt: "2026-12-20T06:00:00.000Z", lines, balances },
    });
    const pages = await allPages(person, { id });
    const read = pages.map(
      (p) => p.read as { balances: object[]; lines: { description: string }[] },
    );
    expect(read[0].lines).toEqual([]);
    expect(read.flatMap((r) => r.balances)).toHaveLength(60);
    expect(
      read
        .flatMap((r) => r.lines)
        .map((l) => Number(l.description.split(" ")[0])),
    ).toEqual(lines.map((_, i) => i));
  });

  it.each(["reading", "checked", "failed"] as const)(
    "gives nothing read for a statement that is %s",
    async (status) => {
      const person = await seedPerson();
      const id = await seedStatement(person, status, {
        reading: {
          readAt: "2026-12-20T06:00:00.000Z",
          lines: [READ_LINE],
          balances: [],
        },
      });
      expect((await page(person, { id })).read).toBeNull();
    },
  );

  it("says that the lines of a refused statement are not proven", () => {
    const words = findTool("get_statement")?.description;
    expect(words).toMatch(/read holds.*unproven/);
    expect(words).not.toMatch(/Lines appear only once status is checked/);
  });

  it("says what a statement that doesn't add up may mean", () => {
    for (const name of ["list_statements", "get_statement"]) {
      expect(findTool(name)?.description, name).toMatch(
        /not_balanced.*may have misread/,
      );
    }
  });

  it("says that comparing again can add lines", () => {
    expect(findTool("recheck_statement")?.description).toMatch(
      /add new transactions.*needs_review/,
    );
  });

  it("says an account chosen for one statement is for that one only", () => {
    expect(findTool("retry_statement")?.description).toMatch(
      /needs_account.*this statement only/,
    );
    expect(findTool("retry_statement")?.description).not.toMatch(
      /refused when the rule already has another/,
    );
  });

  it("names every count and flag of the list in its description", () => {
    const description = findTool("list_statements")?.description;
    expect(description).toMatch(/addedToReview/);
    expect(description).toMatch(/mailboxRemoved/);
  });

  it("reaches every outcome through the selector", async () => {
    const person = await seedPerson();
    const { accountId, statementId } = await seedChecked(person);
    const bookOnly = await seedTransaction(person, accountId, {
      amount: 4550,
      status: "confirmed",
    });
    const ids: Record<string, string> = {};
    const outcomes = [
      "unclear",
      "added",
      "matched",
      "before_tracking",
      "dismissed",
    ] as const;
    for (const [i, outcome] of outcomes.entries()) {
      const held = outcome === "added" || outcome === "matched";
      ids[outcome] = await seedLine(person, statementId, i + 1, {
        outcome,
        transactionId: held
          ? await seedTransaction(person, accountId, { status: "confirmed" })
          : null,
      });
    }
    for (const outcome of outcomes) {
      const data = await page(person, { id: statementId, outcome });
      expect(data.total, outcome).toBe(1);
      expect(lineIds([data]), outcome).toEqual([ids[outcome]]);
      expect(data.booksOnly).toEqual([]);
    }
    const books = await page(person, {
      id: statementId,
      outcome: "books_only",
    });
    expect(books.booksOnly.map((row) => row.id)).toEqual([bookOnly]);
    expect(books.lines).toEqual([]);
  });

  it("pages 150 lines with limit and offset without cutting one off", async () => {
    const person = await seedPerson();
    const { statementId } = await seedChecked(person);
    const ids: string[] = [];
    for (let i = 1; i <= 150; i++) {
      ids.push(
        await seedLine(person, statementId, i, {
          description: `UPI sample payee ${"long narration ".repeat(8)}${i}`,
          amount: 100000 + i,
        }),
      );
    }

    const pages = await allPages(person, { id: statementId });
    expect(lineIds(pages)).toEqual(ids);
    expect(pages.every((p) => p.total === 150)).toBe(true);
    expect(pages.at(-1)).toMatchObject({ more: false });
    expect(pages.at(-1)).not.toHaveProperty("nextOffset");

    const some = await page(person, {
      id: statementId,
      outcome: "unclear",
      offset: 148,
      limit: 1,
    });
    expect(lineIds([some])).toEqual([ids[148]]);
    expect(some).toMatchObject({ total: 150, more: true, nextOffset: 149 });
  }, 60_000);

  it("says when the Gmail account was removed", async () => {
    const person = await seedPerson();
    const statementId = await seedStatement(person, "unreadable", {
      mailboxId: null,
    });
    const data = await page(person, { id: statementId });
    expect(data).toMatchObject({ mailboxRemoved: true, total: 0, lines: [] });
  });

  it("lists statements ten at a time with a total", async () => {
    const person = await seedPerson();
    for (let i = 0; i < 12; i++) {
      await seedStatement(person, "needs_password", {
        receivedAt: new Date(Date.UTC(2026, 10, 1 + i, 12)),
      });
    }
    const first = JSON.parse(
      (await call(person, "list_statements", {})).content,
    );
    expect(first.total).toBe(12);
    expect(first.statements).toHaveLength(10);
    const second = JSON.parse(
      (await call(person, "list_statements", { offset: 10 })).content,
    );
    expect(second.statements).toHaveLength(2);
    expect((await call(person, "list_statements", { limit: 50 })).error).toBe(
      true,
    );
  });

  it("lists only the chosen fields, the closing balance in rupees", async () => {
    const person = await seedPerson();
    await seedStatement(person, "checked", { closing: -12345 });
    await seedStatement(person, "unreadable", {
      receivedAt: new Date("2026-11-01T12:00:00Z"),
    });
    const rows = JSON.parse(
      (await call(person, "list_statements", {})).content,
    ).statements;
    expect(rows.map((row: { closing: unknown }) => row.closing)).toEqual([
      -123.45,
      null,
    ]);
    expect(Object.keys(rows[0])).toEqual([
      "id",
      "sourceId",
      "ruleName",
      "status",
      "state",
      "error",
      "accountHint",
      "fileName",
      "receivedDay",
      "accountId",
      "accountName",
      "accountLast4",
      "periodStart",
      "periodEnd",
      "closing",
      "mailboxRemoved",
      "counts",
      "booksOnly",
      "deletedEntries",
    ]);
  });
});

describe("reconciliation summary", () => {
  it("pages both automation tools without losing statements or accounts", async () => {
    const person = await seedPerson();
    const ids = [],
      accounts = [];
    for (let i = 0; i < 3; i++) {
      const { statementId, accountId } = await seedChecked(person);
      await seedLine(person, statementId, 0, {});
      ids.push(statementId);
      accounts.push(accountId);
    }
    for (const name of ["get_automation_summary", "get_statement_coverage"]) {
      const read = async (offset: number) =>
        JSON.parse((await call(person, name, { offset, limit: 2 })).content);
      const first = await read(0);
      expect(first).toMatchObject({ more: true, nextOffset: 2 });
      const last = await read(first.nextOffset);
      expect(last.more).toBe(false);
      if (name === "get_automation_summary") {
        expect(
          [...first.statements.pending, ...last.statements.pending]
            .map((row) => row.id)
            .sort(),
        ).toEqual(ids.sort());
      } else {
        expect(
          [...first.items, ...last.items].map((row) => row.accountId).sort(),
        ).toEqual(accounts.sort());
      }
    }
  });
  it("counts a changed addition only once and keeps the receiving side of a transfer valid", async () => {
    const person = await seedPerson();
    const { statementId, accountId } = await seedChecked(person);
    const id = await seedTransaction(person, accountId);
    await seedLine(person, statementId, 0, {
      outcome: "added",
      transactionId: id,
    });
    const detail = await page(person, { id: statementId });
    expect(detail).toMatchObject({
      total: 1,
      counts: { linkedToReview: 1, addedToReview: 0 },
    });
    expect((await getReconciliationSummary(person.id)).pending).toMatchObject([
      { count: 1 },
    ]);
    const other = await seedAccount(person);
    const transfer = await seedTransaction(person, other, {
      status: "confirmed",
      type: "transfer",
      settledAccountId: accountId,
      amount: 125050,
    });
    await seedLine(person, statementId, 1, {
      outcome: "matched",
      transactionId: transfer,
      direction: "credit",
    });
    expect((await getReconciliationSummary(person.id)).pending).toMatchObject([
      { count: 1 },
    ]);
  });
  it("reopens a link after ledger edits and resolves it when corrected", async () => {
    const person = await seedPerson();
    const { accountId, statementId } = await seedChecked(person);
    const id = await seedTransaction(person, accountId, {
      amount: 125050,
      status: "confirmed",
    });
    await seedLine(person, statementId, 0, {
      outcome: "matched",
      transactionId: id,
    });
    expect((await getReconciliationSummary(person.id)).reconciled).toBe(1);
    for (const changes of [
      { amount: 125051 },
      { amount: 125050, direction: "credit" as const },
      { direction: "debit" as const, status: "needs_review" as const },
      { status: "confirmed" as const, accountId: null },
    ]) {
      await db
        .update(financeTransactions)
        .set(changes)
        .where(eq(financeTransactions.id, id));
      expect((await getReconciliationSummary(person.id)).pending).toMatchObject(
        [{ count: 1, state: "unresolved" }],
      );
      const detail = JSON.parse(
        (await call(person, "get_statement", { id: statementId })).content,
      );
      expect(detail).toMatchObject({
        total: 1,
        counts: { linkedToReview: 1 },
        lines: [{ issue: expect.any(String) }],
      });
    }
    await db
      .update(financeTransactions)
      .set({ accountId })
      .where(eq(financeTransactions.id, id));
    expect((await getReconciliationSummary(person.id)).reconciled).toBe(1);
  });
  it("counts each open thing once and leaves skipped statements out", async () => {
    const person = await seedPerson();
    const { accountId, statementId } = await seedChecked(person);
    // To decide: a real unclear line, and one whose entry is gone.
    await seedLine(person, statementId, 0, {});
    await seedLine(person, statementId, 1, { outcome: "matched" });
    // To confirm.
    await seedLine(person, statementId, 2, {
      outcome: "added",
      amount: 99900,
      transactionId: await seedTransaction(person, accountId),
    });
    // Only in Finance.
    await seedTransaction(person, accountId, {
      status: "confirmed",
      amount: 500,
    });
    await seedStatement(person, "failed", { error: "It broke." });
    await seedStatement(person, "reading");
    await seedStatement(person, "skipped");
    await seedChecked(person);

    const summary = await getReconciliationSummary(person.id);
    expect(summary.total).toBe(4);
    expect(summary.reconciled).toBe(1);
    expect(summary.pending.map((p) => p.count)).toEqual([4, 1, 1]);
    expect(summary.pending[0]).toMatchObject({
      id: statementId,
      title: "Sample savings ··1234 · 1–31 Dec 2026",
      detail:
        "2 lines to decide (1 with a deleted entry) · 1 addition to confirm · 1 only in Finance",
    });
  });

  it("lists what needs the owner before newer reconciled statements", async () => {
    const person = await seedPerson();
    await seedChecked(person, {
      receivedAt: new Date("2026-12-20T12:00:00Z"),
    });
    const old = await seedStatement(person, "needs_password", {
      receivedAt: new Date("2026-01-01T12:00:00Z"),
    });
    const listed = JSON.parse(
      (await call(person, "list_statements", { limit: 1 })).content,
    );
    expect(listed.statements[0]).toMatchObject({ id: old, state: "blocked" });
    expect(listed.states).toMatchObject({ blocked: 1, reconciled: 1 });
  });
});

describe("statement tools: writes reach their actions", () => {
  it("resolves a line as dismissed, and refuses both or neither of match and action", async () => {
    const person = await seedPerson();
    const statementId = await seedStatement(person, "checked");
    const lineId = await seedLine(person, statementId, 1, {});

    const both = await call(person, "resolve_statement_line", {
      lineId,
      transactionId: "x",
      action: "add",
    });
    expect(both).toMatchObject({ error: true });
    const neither = await call(person, "resolve_statement_line", { lineId });
    expect(neither).toMatchObject({ error: true });
    expect((await lineRow(lineId)).outcome).toBe("unclear");

    const dismissed = await call(person, "resolve_statement_line", {
      lineId,
      action: "dismiss",
    });
    expect(dismissed.error).toBeFalsy();
    expect((await lineRow(lineId)).outcome).toBe("dismissed");
    expect(await auditActions(person)).toContain(
      "finance.statement_line.resolved",
    );
  });

  it("matches a line to the chosen transaction", async () => {
    const person = await seedPerson();
    const { accountId, statementId } = await seedChecked(person);
    const transactionId = await seedTransaction(person, accountId, {
      amount: 125050,
    });
    await seedTransaction(person, accountId, { amount: 125050 });
    const lineId = await seedLine(person, statementId, 1, {});

    const matched = await call(person, "resolve_statement_line", {
      lineId,
      transactionId,
    });
    expect(matched.error).toBeFalsy();
    expect(await lineRow(lineId)).toMatchObject({
      outcome: "matched",
      transactionId,
    });
  });

  it("adds a line as a new transaction, also after a dismissal", async () => {
    const person = await seedPerson();
    const { accountId, statementId } = await seedChecked(person);
    // Added before the line's day: an earlier line can't be added.
    await db
      .update(financeAccounts)
      .set({ createdAt: new Date("2026-01-01T00:00:00Z") })
      .where(eq(financeAccounts.id, accountId));
    const lineId = await seedLine(person, statementId, 1, {
      outcome: "dismissed",
    });

    const added = await call(person, "resolve_statement_line", {
      lineId,
      action: "add",
    });
    expect(added.error).toBeFalsy();
    const line = await lineRow(lineId);
    expect(line.outcome).toBe("added");
    const [row] = await db
      .select()
      .from(financeTransactions)
      .where(eq(financeTransactions.id, line.transactionId as string));
    expect(row).toMatchObject({
      userId: person.id,
      amount: 125050,
      status: "needs_review",
    });
  });

  it("retries with the chosen account and password", async () => {
    const person = await seedPerson();
    const accountId = await seedAccount(person);
    const secretId = await seedSecret(person);
    const sourceId = await seedSource(person);
    const statementId = await seedStatement(person, "needs_password", {
      sourceId,
    });

    const result = await call(person, "retry_statement", {
      id: statementId,
      accountId,
      secretId,
    });
    expect(result.error).toBeFalsy();
    expect(await statementRow(statementId)).toMatchObject({
      status: "reading",
      accountId,
    });
    expect(await sourceRow(sourceId)).toMatchObject({ secretId });
  });

  it("retries a statement into reading and queues the read", async () => {
    const person = await seedPerson();
    const sourceId = await seedSource(person);
    const statementId = await seedStatement(person, "unreadable", {
      sourceId,
      error: "old",
    });
    const result = await call(person, "retry_statement", { id: statementId });
    expect(result.error).toBeFalsy();
    const [row] = await db
      .select({ status: financeStatements.status })
      .from(financeStatements)
      .where(eq(financeStatements.id, statementId));
    expect(row.status).toBe("reading");
    expect(queue.jobs).toContainEqual({
      name: "statement-read",
      data: { statementId },
    });
  });

  it("compares a checked statement again and records it", async () => {
    const person = await seedPerson();
    const statementId = await seedStatement(person, "checked");
    const result = await call(person, "recheck_statement", { id: statementId });
    expect(result.error).toBeFalsy();
    expect(await auditActions(person)).toContain("finance.statement.rechecked");
  });

  it("deletes statements, lists them as deleted and restores them", async () => {
    const person = await seedPerson();
    const { statementId } = await seedChecked(person);
    const other = await seedStatement(person, "failed");
    expect(findTool("delete_statements")).toMatchObject({ destructive: true });
    for (const input of [{}, { ids: [other], all: true }]) {
      const refused = await call(person, "delete_statements", input);
      expect(refused).toMatchObject({ error: true });
    }

    const card = await describeCall(
      "delete_statements",
      { ids: [statementId, other] },
      person.id,
    );
    expect(card.details[0].value).toBe(
      "Sample savings ··1234 · 2026-12-01 to 2026-12-31\nstatement.pdf · received 2026-12-02",
    );

    const read = async (name: string, input: Record<string, unknown>) =>
      JSON.parse((await call(person, name, input)).content);
    expect(await read("delete_statements", { ids: [other] })).toEqual({
      ok: true,
      deleted: 1,
      stillReading: 0,
    });
    expect(await read("delete_statements", { all: true })).toMatchObject({
      deleted: 1,
    });
    expect((await read("list_statements", {})).total).toBe(0);
    expect((await read("list_statements", { deleted: true })).total).toBe(2);
    expect(await read("restore_statements", { ids: [other] })).toEqual({
      ok: true,
      restored: 1,
    });
    expect((await read("list_statements", {})).statements[0].id).toBe(other);
  });

  it("refuses another owner's ids in every tool", async () => {
    const owner = await seedPerson();
    const other = await seedPerson();
    const secretId = await seedSecret(owner, "Owner bank");
    const sourceId = await seedSource(owner);
    const statementId = await seedStatement(owner, "checked");
    const lineId = await seedLine(owner, statementId, 1, {});
    // One its owner could retry, so only ownership can refuse it.
    const unreadId = await seedStatement(owner, "unreadable", { sourceId });

    const attempts = [
      ["get_statement", { id: statementId }],
      ["rename_secret", { id: secretId, name: "Stolen" }],
      ["delete_secret", { id: secretId }],
      ["save_statement_source", { id: sourceId, enabled: false }],
      [
        "save_statement_source",
        {
          name: "x",
          conditions: conditionsFrom("x.example.com"),
          secretId,
        },
      ],
      ["delete_statement_source", { id: sourceId }],
      ["check_older_statements", { sourceId, sinceMonth: monthsAgo(3) }],
      ["retry_statement", { id: unreadId }],
      ["delete_statements", { ids: [statementId] }],
      ["delete_statements", { all: true }],
      ["recheck_statement", { id: statementId }],
      ["resolve_statement_line", { lineId, action: "dismiss" }],
    ] as const;
    for (const [name, input] of attempts) {
      const result = await call(other, name, { ...input });
      expect(result, name).toMatchObject({ error: true });
    }
    expect(await secretName(secretId)).toBe("Owner bank");
    expect(await sourceRow(sourceId)).toMatchObject({ enabled: true });
    expect((await lineRow(lineId)).outcome).toBe("unclear");
    expect(await statementRow(unreadId)).toMatchObject({
      status: "unreadable",
    });
    expect(queue.jobs).toEqual([]);
  });
});

describe("statement tools: approval cards", () => {
  it("names the password and the sender on the card, and marks a delete", async () => {
    const person = await seedPerson();
    const secretId = await seedSecret(person, "Family bank");
    const sourceId = await seedSource(person);

    const rename = await describeCall(
      "rename_secret",
      { id: secretId, name: "Renamed" },
      person.id,
    );
    expect(rename.details).toEqual([
      { label: "Id", value: "Family bank" },
      { label: "Name", value: "Renamed" },
    ]);
    expect(rename.destructive).toBe(false);

    const saved = await describeCall(
      "save_statement_source",
      { id: sourceId, conditions: conditionsFrom("a.example.com", "card") },
      person.id,
    );
    expect(saved.details).toEqual([
      { label: "Id", value: "bank.example.com" },
      {
        label: "Conditions",
        value: "From a.example.com and subject has “card”",
      },
    ]);

    const deleted = await describeCall(
      "delete_statement_source",
      { id: sourceId },
      person.id,
    );
    expect(deleted.details).toEqual([
      { label: "Id", value: "bank.example.com" },
    ]);
    expect(deleted.destructive).toBe(true);
  });

  it("shows a line's day, description, rupees and side, and the transaction", async () => {
    const person = await seedPerson();
    const { accountId, statementId } = await seedChecked(person);
    const transactionId = await seedTransaction(person, accountId);
    const out = await seedLine(person, statementId, 1, {});
    const into = await seedLine(person, statementId, 2, {
      direction: "credit",
      amount: 50000,
      day: "2026-12-05",
      description: "NEFT sample employer",
    });

    const match = await describeCall(
      "resolve_statement_line",
      { lineId: out, transactionId },
      person.id,
    );
    expect(match.details).toEqual([
      {
        label: "Line",
        value: "2026-12-03 · UPI sample payee · ₹1250.50 out",
      },
      { label: "Transaction", value: "Sample shop · ₹999 · 2026-12-03" },
    ]);

    const add = await describeCall(
      "resolve_statement_line",
      { lineId: into, action: "add" },
      person.id,
    );
    expect(add.details[0]).toEqual({
      label: "Line",
      value: "2026-12-05 · NEFT sample employer · ₹500 in",
    });
  });

  it("shows a statement's account or file, and its period or received day", async () => {
    const person = await seedPerson();
    const { statementId } = await seedChecked(person);
    const unread = await seedStatement(person, "unreadable");

    const recheck = await describeCall(
      "recheck_statement",
      { id: statementId },
      person.id,
    );
    expect(recheck.details).toEqual([
      {
        label: "Id",
        value: "Sample savings ··1234 · 2026-12-01 to 2026-12-31",
      },
    ]);
    // 20:00 UTC on 1 December is 2 December in India.
    const retry = await describeCall(
      "retry_statement",
      { id: unread },
      person.id,
    );
    expect(retry.details).toEqual([
      { label: "Id", value: "statement.pdf · received 2026-12-02" },
    ]);
  });

  it("says not found for a missing or another owner's id", async () => {
    const owner = await seedPerson();
    const other = await seedPerson();
    const { accountId, statementId } = await seedChecked(owner);
    const transactionId = await seedTransaction(owner, accountId);
    const lineId = await seedLine(owner, statementId, 1, {});
    const secretId = await seedSecret(owner);
    const sourceId = await seedSource(owner);

    const cards = [
      ["resolve_statement_line", { lineId, transactionId }],
      ["retry_statement", { id: statementId, accountId, secretId }],
      ["recheck_statement", { id: "no-such-statement" }],
      ["delete_secret", { id: secretId }],
      ["delete_statement_source", { id: sourceId }],
      ["check_older_statements", { sourceId }],
    ] as const;
    for (const [name, input] of cards) {
      const card = await describeCall(name, { ...input }, other.id);
      expect(
        card.details.map((d) => d.value),
        name,
      ).toEqual(Object.keys(input).map(() => "not found"));
    }
  });

  it("keeps a card's file name and description to one short line", async () => {
    const person = await seedPerson();
    const long = `first\n\tsecond ${"x".repeat(200)}`;
    const statementId = await seedStatement(person, "unreadable", {
      fileName: long,
    });
    const { statementId: checked } = await seedChecked(person);
    const lineId = await seedLine(person, checked, 1, { description: long });
    const shortened = `first second ${"x".repeat(67)}`;

    const retry = await describeCall(
      "retry_statement",
      { id: statementId },
      person.id,
    );
    expect(retry.details[0].value).toBe(`${shortened} · received 2026-12-02`);
    const resolve = await describeCall(
      "resolve_statement_line",
      { lineId, action: "add" },
      person.id,
    );
    expect(resolve.details[0].value).toBe(
      `2026-12-03 · ${shortened} · ₹1250.50 out`,
    );
  });
});
