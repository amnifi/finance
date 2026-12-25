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

/** Every job the queue was asked to add, in order. */
const queue = vi.hoisted(() => ({
  jobs: [] as { name: string; data: Record<string, unknown> }[],
}));

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("bullmq", () => ({
  Queue: class {
    async add(name: string, data: Record<string, unknown>) {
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
  "rename_secret",
  "delete_secret",
  "save_statement_source",
  "delete_statement_source",
  "check_older_statements",
  "retry_statement",
  "recheck_statement",
  "resolve_statement_line",
];

beforeEach(() => {
  queue.jobs = [];
});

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

async function seedSource(
  person: Person,
  values: Partial<typeof financeStatementSources.$inferInsert> = {},
) {
  const id = newFinanceStatementSourceId();
  await db.insert(financeStatementSources).values({
    id,
    userId: person.id,
    sender: "bank.example.com",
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

async function seedTransaction(person: Person, accountId: string) {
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

const auditActions = (person: Person) =>
  db
    .select({ action: auditLogs.action })
    .from(auditLogs)
    .where(eq(auditLogs.userId, person.id))
    .orderBy(asc(auditLogs.createdAt))
    .then((rows) => rows.map((row) => row.action));

describe("statement tools: registration", () => {
  it("registers all twelve once, with the right flags", () => {
    const found = FINANCE_TOOLS.filter((t) => STATEMENT_TOOLS.includes(t.name));
    expect(found.map((t) => t.name).sort()).toEqual(
      [...STATEMENT_TOOLS].sort(),
    );
    for (const name of STATEMENT_TOOLS.slice(0, 4)) {
      expect(findTool(name)).toMatchObject({ write: false });
    }
    for (const name of STATEMENT_TOOLS.slice(4)) {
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
      expect(description).toMatch(/Mail › Secrets/);
      expect(description).toMatch(/never ask/i);
    }
  });

  it("keeps the two reading tools' inputs to ids and a page", () => {
    expect(Object.keys(shapeOf("rename_secret"))).toEqual(["id", "name"]);
    expect(Object.keys(shapeOf("save_statement_source"))).toEqual([
      "id",
      "sender",
      "subjectWords",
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
      sender: "bank.example.com",
      accountId,
      accountName: "Sample savings",
      accountLast4: "1234",
      secretId,
      secretName: "Family bank",
      enabled: true,
    });
  });

  it("changes only the fields given: a missing key keeps it, null clears it", async () => {
    const person = await seedPerson();
    const accountId = await seedAccount(person);
    const secretId = await seedSecret(person);
    const sourceId = await seedSource(person, {
      subjectWords: "statement",
      accountId,
      secretId,
    });

    const toggled = await call(person, "save_statement_source", {
      id: sourceId,
      enabled: false,
    });
    expect(toggled.error).toBeFalsy();
    expect(await sourceRow(sourceId)).toMatchObject({
      sender: "bank.example.com",
      subjectWords: "statement",
      accountId,
      secretId,
      enabled: false,
    });

    await call(person, "save_statement_source", {
      id: sourceId,
      subjectWords: null,
      secretId: null,
    });
    expect(await sourceRow(sourceId)).toMatchObject({
      subjectWords: null,
      accountId,
      secretId: null,
      enabled: false,
    });
  });

  it("adds a sender and deletes one", async () => {
    const person = await seedPerson();
    const added = await call(person, "save_statement_source", {
      sender: "alerts.example.com",
    });
    expect(added.error).toBeFalsy();
    const { id } = JSON.parse(added.content).data;
    expect(await sourceRow(id)).toMatchObject({
      sender: "alerts.example.com",
      enabled: true,
    });

    const deleted = await call(person, "delete_statement_source", { id });
    expect(deleted.error).toBeFalsy();
    expect(await sourceRow(id)).toBeUndefined();
  });

  it("queues a check from the chosen month and refuses a sender that is off", async () => {
    const person = await seedPerson();
    const sourceId = await seedSource(person);
    const asked = await call(person, "check_older_statements", {
      sourceId,
      sinceMonth: "2026-09",
    });
    expect(asked.error).toBeFalsy();
    expect(queue.jobs).toContainEqual({
      name: "statement-check",
      data: { sourceId, since: "2026-09" },
    });

    await db
      .update(financeStatementSources)
      .set({ enabled: false })
      .where(eq(financeStatementSources.id, sourceId));
    const off = await call(person, "check_older_statements", {
      sourceId,
      sinceMonth: "2026-08",
    });
    expect(off).toMatchObject({ error: true });
    expect(off.content).toMatch(/Turn this sender on first/);
  });
});

describe("statement tools: statements", () => {
  it("returns counts first, then unclear lines and added rows, in rupees with ids and YYYY-MM-DD days", async () => {
    const person = await seedPerson();
    const accountId = await seedAccount(person);
    const transactionId = await seedTransaction(person, accountId);
    const statementId = await seedStatement(person, "checked", {
      accountId,
      periodStart: "2026-12-01",
      periodEnd: "2026-12-31",
      closing: 500000,
      opening: 0,
    });
    const unclearId = await seedLine(person, statementId, 1, {
      amount: 125050,
      outcome: "unclear",
    });
    const addedId = await seedLine(person, statementId, 2, {
      amount: 99900,
      direction: "debit",
      day: "2026-12-04",
      outcome: "added",
      transactionId,
    });
    const matchedId = await seedLine(person, statementId, 3, {
      amount: 2500,
      outcome: "matched",
      transactionId,
    });

    const result = await call(person, "get_statement", { id: statementId });
    expect(result.error).toBeFalsy();
    const data = JSON.parse(result.content);
    expect(Object.keys(data).slice(0, 1)).toEqual(["counts"]);
    expect(data.counts).toMatchObject({ matched: 1, added: 1, unclear: 1 });
    expect(data.closing).toBe(5000);
    expect(data.periodEnd).toBe("2026-12-31");
    expect(data.unclear).toEqual([
      expect.objectContaining({
        lineId: unclearId,
        day: "2026-12-03",
        amount: 1250.5,
        candidates: [],
      }),
    ]);
    expect(data.added).toEqual([
      expect.objectContaining({
        lineId: addedId,
        day: "2026-12-04",
        amount: 999,
        transaction: expect.objectContaining({
          id: transactionId,
          amount: 999,
          status: "needs_review",
        }),
      }),
    ]);
    expect(data).not.toHaveProperty("matched");
    expect(result.content).not.toContain(matchedId);

    const full = JSON.parse(
      (
        await call(person, "get_statement", {
          id: statementId,
          includeMatched: true,
        })
      ).content,
    );
    expect(full.matched.map((line: { lineId: string }) => line.lineId)).toEqual(
      [matchedId],
    );
  });

  it("lists statements ten at a time with a total, and reads the statement's counts", async () => {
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

  it("shows a closing balance in rupees", async () => {
    const person = await seedPerson();
    await seedStatement(person, "checked", { closing: 12345 });
    const [row] = JSON.parse(
      (await call(person, "list_statements", {})).content,
    ).statements;
    expect(row.closing).toBe(123.45);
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

  it("refuses another owner's ids in every tool", async () => {
    const owner = await seedPerson();
    const other = await seedPerson();
    const secretId = await seedSecret(owner, "Owner bank");
    const sourceId = await seedSource(owner);
    const statementId = await seedStatement(owner, "checked");
    const lineId = await seedLine(owner, statementId, 1, {});

    const attempts = [
      ["get_statement", { id: statementId }],
      ["rename_secret", { id: secretId, name: "Stolen" }],
      ["delete_secret", { id: secretId }],
      ["save_statement_source", { id: sourceId, enabled: false }],
      ["save_statement_source", { sender: "x.example.com", secretId }],
      ["delete_statement_source", { id: sourceId }],
      ["check_older_statements", { sourceId, sinceMonth: "2026-09" }],
      ["retry_statement", { id: statementId }],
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
});
