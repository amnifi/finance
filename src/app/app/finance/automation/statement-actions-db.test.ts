import { randomBytes, randomUUID } from "node:crypto";
import { asc, eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { actAs } from "@/lib/actions";
import { db } from "@/lib/db";
import { appAccess } from "@/lib/db/schema/access";
import { auditLogs } from "@/lib/db/schema/audit";
import { user } from "@/lib/db/schema/auth";
import {
  type FinanceAccountType,
  type FinanceStatementStatus,
  financeAccounts,
  financeCreditLimitGroups,
  financeInstitutions,
  financeMailboxes,
  financeSecrets,
  financeStatementLines,
  financeStatementSources,
  financeStatements,
  financeTransactions,
} from "@/lib/db/schema/finance";
import { ENQUEUE } from "@/lib/finance/mail-queue";
import { createSecret, openSecret } from "@/lib/finance/secrets";
import {
  getStatement,
  listStatementSources,
  listStatements,
  statementProblems,
} from "@/lib/finance/statement-queries";
import {
  newFinanceAccountId,
  newFinanceStatementId,
  newFinanceStatementLineId,
  newFinanceStatementSourceId,
  newFinanceTransactionId,
} from "@/lib/ids";
import {
  checkOlderStatements,
  deleteStatements,
  fixStatementEntry,
  recheckStatementAction,
  removeSecret,
  removeStatementSource,
  resolveStatementLine,
  restoreStatements,
  retryStatement,
  saveSecret,
  saveStatementSource,
} from "./statement-actions";

/** Every job the queue was asked to add, in order. */
const queue = vi.hoisted(() => ({
  jobs: [] as { name: string; data: Record<string, unknown> }[],
  down: false,
  /** Redis away: BullMQ holds the command and never answers. */
  hung: false,
  /** Runs before an add fails, as another job would in the meantime. */
  meanwhile: null as null | (() => Promise<unknown>),
}));

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("bullmq", () => ({
  Queue: class {
    async add(name: string, data: Record<string, unknown>) {
      if (queue.down) {
        await queue.meanwhile?.();
        throw new Error("queue down");
      }
      if (queue.hung) await new Promise(() => {});
      queue.jobs.push({ name, data });
    }
    async close() {}
  },
}));
vi.mock("@/lib/redis", () => ({ createRedis: () => ({}) }));

process.env.GOOGLE_TOKEN_ENCRYPTION_KEY = randomBytes(32).toString("base64");

const VALUE = "  Zq9#sample pass  ";
const DENIED = "You don't have permission to do that.";

beforeEach(() => {
  queue.jobs = [];
  queue.down = false;
  queue.hung = false;
  queue.meanwhile = null;
  ENQUEUE.timeoutMs = 5_000;
});

async function seedPerson(access = true) {
  const id = randomUUID();
  const [person] = await db
    .insert(user)
    .values({ id, name: "Asha Sample", email: `${id}@example.com` })
    .returning();
  if (access) {
    await db.insert(appAccess).values({ userId: id, app: "finance" });
  }
  return person as Parameters<typeof actAs>[0];
}

type Person = Awaited<ReturnType<typeof seedPerson>>;

const as = <T>(person: Person, run: () => Promise<T>) => actAs(person, run);

async function seedAccount(
  person: Person,
  type: FinanceAccountType = "savings",
  currency = "INR",
) {
  const id = newFinanceAccountId();
  await db.insert(financeAccounts).values({
    id,
    userId: person.id,
    type,
    name: `Sample ${type} ${id}`,
    last4: "1234",
    currency,
  });
  return id;
}

async function seedSecret(person: Person, value = VALUE) {
  return (
    await createSecret(person.id, { name: `Secret ${randomUUID()}`, value })
  ).id;
}

const conditionsFrom = (value: string, ...subjects: string[]) => ({
  combinator: "and" as const,
  conditions: [
    { field: "from", value },
    ...subjects.map((subject) => ({ field: "subject", value: subject })),
  ],
});

const RULE = { name: "Bank", conditions: conditionsFrom("example.com") };

async function seedSource(
  person: Person,
  values: Partial<typeof financeStatementSources.$inferInsert> = {},
) {
  const id = newFinanceStatementSourceId();
  await db.insert(financeStatementSources).values({
    id,
    userId: person.id,
    name: "hdfcbank.net",
    conditions: conditionsFrom("hdfcbank.net"),
    ...values,
  });
  return id;
}

async function seedMailbox(person: Person) {
  const id = randomUUID();
  await db.insert(financeMailboxes).values({
    id,
    userId: person.id,
    email: `${id}@example.com`,
    refreshTokenEncrypted: "sealed",
    scope: "gmail.readonly",
  });
  return id;
}

async function seedStatement(
  person: Person,
  sourceId: string | null,
  status: FinanceStatementStatus,
  values: Partial<typeof financeStatements.$inferInsert> = {},
) {
  const id = newFinanceStatementId();
  await db.insert(financeStatements).values({
    id,
    userId: person.id,
    sourceId,
    mailboxId: await seedMailbox(person),
    gmailMessageId: id,
    partId: "1",
    fileName: "statement.pdf",
    receivedAt: new Date("2026-12-01T20:00:00Z"),
    status,
    ...values,
  });
  return id;
}

const statementRow = async (id: string) =>
  (
    await db
      .select()
      .from(financeStatements)
      .where(eq(financeStatements.id, id))
  )[0];

const sourceRow = async (id: string) =>
  (
    await db
      .select()
      .from(financeStatementSources)
      .where(eq(financeStatementSources.id, id))
  )[0];

const secretsOf = (person: Person) =>
  db.select().from(financeSecrets).where(eq(financeSecrets.userId, person.id));

const sourcesOf = (person: Person) =>
  db
    .select()
    .from(financeStatementSources)
    .where(eq(financeStatementSources.userId, person.id));

const audits = (person: Person) =>
  db
    .select()
    .from(auditLogs)
    .where(eq(auditLogs.userId, person.id))
    .orderBy(asc(auditLogs.createdAt));

const reads = () =>
  queue.jobs
    .filter((job) => job.name === "statement-read")
    .map((job) => job.data.statementId)
    .sort();

describe("without the Finance app", () => {
  it("refuses every action", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const person = await seedPerson(false);
    const results = await as(person, async () => [
      await saveSecret({ name: "Bank", value: VALUE }),
      await removeSecret("x"),
      await saveStatementSource(RULE),
      await removeStatementSource("x"),
      await checkOlderStatements({ sourceId: "x", sinceMonth: "2026-01" }),
      await retryStatement({ id: "x" }),
      await recheckStatementAction("x"),
      await resolveStatementLine({ lineId: "x", action: "dismiss" }),
      await fixStatementEntry({
        statementId: "x",
        transactionId: "x",
        action: "keep",
      }),
    ]);
    for (const result of results) {
      expect(result).toEqual({ ok: false, error: DENIED });
    }
    expect(await secretsOf(person)).toEqual([]);
  });
});

describe("secrets", () => {
  it("stores the value exactly, spaces and all, and never hands it back", async () => {
    const person = await seedPerson();
    const result = await as(person, () =>
      saveSecret({ name: "  My   bank ", value: VALUE }),
    );
    expect(result).toEqual({
      ok: true,
      data: { id: expect.any(String), started: true },
    });
    const [row] = await secretsOf(person);
    expect(row.name).toBe("My bank");
    expect(await openSecret(person.id, row.id)).toBe(VALUE);
    const log = await audits(person);
    expect(log.map((a) => [a.action, a.targetId, a.metadata])).toEqual([
      ["finance.secret.created", row.id, null],
    ]);
    const seen = JSON.stringify([result, log]);
    expect(seen).not.toContain(VALUE.trim());
    expect(seen).not.toContain("My bank");
  });

  it("renames without touching the value or reading anything again", async () => {
    const person = await seedPerson();
    const id = await seedSecret(person);
    const source = await seedSource(person, { secretId: id });
    await seedStatement(person, source, "needs_password");
    const result = await as(person, () => saveSecret({ id, name: "Renamed" }));
    expect(result).toEqual({ ok: true, data: { id, started: true } });
    expect(await openSecret(person.id, id)).toBe(VALUE);
    expect((await secretsOf(person))[0].name).toBe("Renamed");
    expect(queue.jobs).toEqual([]);
  });

  it.each([
    ["no value for a new one", { name: "Bank" }],
    ["an empty value", { name: "Bank", value: "" }],
    ["129 characters", { name: "Bank", value: "x".repeat(129) }],
    ["no name", { name: "   ", value: VALUE }],
    ["a long name", { name: "n".repeat(61), value: VALUE }],
  ])("refuses %s", async (_label, input) => {
    const person = await seedPerson();
    const result = await as(person, () => saveSecret(input));
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain(VALUE.trim());
    expect(await secretsOf(person)).toEqual([]);
  });

  it("accepts 128 characters, and one space", async () => {
    const person = await seedPerson();
    for (const [name, value] of [
      ["long", "x".repeat(128)],
      ["space", " "],
    ]) {
      expect((await as(person, () => saveSecret({ name, value }))).ok).toBe(
        true,
      );
    }
  });

  it("does not take an empty string as a new password", async () => {
    const person = await seedPerson();
    const id = await seedSecret(person);
    const result = await as(person, () =>
      saveSecret({ id, name: "Bank", value: "" }),
    );
    expect(result.ok).toBe(false);
    expect(await openSecret(person.id, id)).toBe(VALUE);
  });

  it("says a name is taken, on create and on rename", async () => {
    const person = await seedPerson();
    await as(person, () => saveSecret({ name: "Bank", value: VALUE }));
    const other = await seedSecret(person);
    const taken = {
      ok: false,
      error:
        "You already have a saved password with that name. Choose another.",
    };
    expect(
      await as(person, () => saveSecret({ name: "Bank", value: "new" })),
    ).toEqual(taken);
    expect(
      await as(person, () => saveSecret({ id: other, name: "Bank" })),
    ).toEqual(taken);
    expect(await secretsOf(person)).toHaveLength(2);
  });

  it("answers another owner's id like a missing one", async () => {
    const owner = await seedPerson();
    const other = await seedPerson();
    const id = await seedSecret(owner);
    const gone = { ok: false, error: "That password is gone." };
    for (const target of [id, "fsc_missing"]) {
      expect(
        await as(other, () =>
          saveSecret({ id: target, name: "Mine", value: "new" }),
        ),
      ).toEqual(gone);
      expect(await as(other, () => removeSecret(target))).toEqual(gone);
    }
    expect(await openSecret(owner.id, id)).toBe(VALUE);
    expect(await audits(other)).toEqual([]);
  });

  it("will not remove one a rule uses", async () => {
    const person = await seedPerson();
    const id = await seedSecret(person);
    const source = await seedSource(person, { secretId: id });
    expect(await as(person, () => removeSecret(id))).toEqual({
      ok: false,
      error: "Used by hdfcbank.net. Choose another password there first.",
    });
    expect(await secretsOf(person)).toHaveLength(1);
    await as(person, () => removeStatementSource(source));
    expect(await as(person, () => removeSecret(id))).toEqual({ ok: true });
    expect(await secretsOf(person)).toEqual([]);
  });

  it("reads again only the owner's statements waiting on that password", async () => {
    const person = await seedPerson();
    const other = await seedPerson();
    const id = await seedSecret(person);
    const source = await seedSource(person, { secretId: id });
    const off = await seedSource(person, { secretId: id, enabled: false });
    const unrelated = await seedSource(person);
    const waiting = await seedStatement(person, source, "needs_password", {
      error: "Wrong password.",
    });
    const paused = await seedStatement(person, off, "needs_password");
    const left = [
      await seedStatement(person, source, "failed"),
      await seedStatement(person, unrelated, "needs_password"),
      await seedStatement(
        other,
        await seedSource(other, { secretId: await seedSecret(other) }),
        "needs_password",
      ),
    ];
    await as(person, () => saveSecret({ id, name: "Bank", value: "new pass" }));
    expect(reads()).toEqual([waiting, paused].sort());
    expect(await statementRow(waiting)).toMatchObject({
      status: "reading",
      error: null,
    });
    for (const statement of left) {
      expect((await statementRow(statement)).status).not.toBe("reading");
    }
  });

  it("keeps the new value when the queue is down", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const person = await seedPerson();
    const id = await seedSecret(person);
    const source = await seedSource(person, { secretId: id });
    const waiting = await seedStatement(person, source, "needs_password");
    queue.down = true;
    const result = await as(person, () =>
      saveSecret({ id, name: "Bank", value: "new pass" }),
    );
    expect(result).toEqual({ ok: true, data: { id, started: false } });
    expect(await openSecret(person.id, id)).toBe("new pass");
    expect((await statementRow(waiting)).status).toBe("reading");
    expect(JSON.stringify(log.mock.calls)).not.toContain("new pass");
  });

  it("answers soon, with the value saved, while Redis is away", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const person = await seedPerson();
    const id = await seedSecret(person);
    const source = await seedSource(person, { secretId: id });
    for (let i = 0; i < 20; i++) {
      await seedStatement(person, source, "needs_password");
    }
    queue.hung = true;
    ENQUEUE.timeoutMs = 200;
    // One wait for the lot, not one for each statement.
    const started = Date.now();
    const result = await as(person, () =>
      saveSecret({ id, name: "Bank", value: "new pass" }),
    );
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(result).toEqual({ ok: true, data: { id, started: false } });
    expect(await openSecret(person.id, id)).toBe("new pass");
  });

  it("says nothing of the database's error, which can quote the row", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const person = await seedPerson();
    // A real database error, whose message carries the query's parameters.
    await db.execute(
      sql`alter table finance_secrets add constraint test_refuse check (name <> 'refused')`,
    );
    const result = await as(person, () =>
      saveSecret({ name: "refused", value: VALUE }),
    );
    await db.execute(
      sql`alter table finance_secrets drop constraint test_refuse`,
    );
    expect(result).toEqual({
      ok: false,
      error: "Couldn't save that password. Try again.",
    });
    expect(log.mock.calls).toEqual([["[finance] saving a secret failed"]]);
  });
});

describe("statement senders", () => {
  it.each([
    [{ conditions: RULE.conditions }, "Give the rule a name."],
    [{ ...RULE, name: "  " }, "Give the rule a name."],
    [{ ...RULE, name: "a".repeat(61) }, "Keep the name under 60 characters."],
    [{ name: "Bank" }, "Fill in at least one condition."],
  ])("refuses %j", async (input, error) => {
    const person = await seedPerson();
    expect(await as(person, () => saveStatementSource(input))).toEqual({
      ok: false,
      error,
    });
    expect(await sourcesOf(person)).toEqual([]);
  });

  it.each(["co.in", "HDFC Bank", "a@b@example.com"])(
    "refuses a rule that trusts %j",
    async (sender) => {
      const person = await seedPerson();
      const result = await as(person, () =>
        saveStatementSource({
          name: "Bank",
          conditions: conditionsFrom(sender),
        }),
      );
      expect(result.ok).toBe(false);
      expect(await sourcesOf(person)).toEqual([]);
    },
  );

  it("starts a check for an enabled one", async () => {
    const person = await seedPerson();
    const accountId = await seedAccount(person, "credit_card");
    const secretId = await seedSecret(person);
    const result = await as(person, () =>
      saveStatementSource({
        name: "  Card   bill ",
        conditions: conditionsFrom("example.com", " card  statement "),
        accountId,
        secretId,
        enabled: true,
      }),
    );
    const [row] = await sourcesOf(person);
    expect(result).toEqual({
      ok: true,
      data: { id: row.id, started: true },
    });
    expect(row).toMatchObject({
      name: "Card bill",
      conditions: conditionsFrom("example.com", "card  statement"),
      accountId,
      secretId,
      enabled: true,
    });
    expect(queue.jobs).toEqual([
      { name: "statement-check", data: { sourceId: row.id, since: null } },
    ]);
    const [entry] = await audits(person);
    expect(entry).toMatchObject({
      action: "finance.statement_source.created",
      targetId: row.id,
      metadata: null,
    });
  });

  it("changes only what is passed, and clears with null", async () => {
    const person = await seedPerson();
    const accountId = await seedAccount(person);
    const secretId = await seedSecret(person);
    const id = await seedSource(person, {
      conditions: conditionsFrom("hdfcbank.net", "statement"),
      accountId,
      secretId,
    });
    await as(person, () => saveStatementSource({ id, enabled: false }));
    expect(await sourceRow(id)).toMatchObject({
      name: "hdfcbank.net",
      conditions: conditionsFrom("hdfcbank.net", "statement"),
      accountId,
      secretId,
      enabled: false,
    });
    expect(queue.jobs).toEqual([]);
    await as(person, () =>
      saveStatementSource({
        id,
        name: "HDFC",
        accountId: null,
        secretId: null,
      }),
    );
    expect(await sourceRow(id)).toMatchObject({
      name: "HDFC",
      conditions: conditionsFrom("hdfcbank.net", "statement"),
      accountId: null,
      secretId: null,
      enabled: false,
    });
  });

  it("reads the waiting statements again when given another password", async () => {
    const person = await seedPerson();
    const first = await seedSecret(person);
    const second = await seedSecret(person);
    const id = await seedSource(person, { secretId: first });
    const waiting = await seedStatement(person, id, "needs_password");
    await seedStatement(person, id, "failed");
    await as(person, () => saveStatementSource({ id, secretId: first }));
    expect(reads()).toEqual([]);
    await as(person, () => saveStatementSource({ id, secretId: second }));
    expect(reads()).toEqual([waiting]);
    expect((await statementRow(waiting)).status).toBe("reading");
  });

  it.each([
    ["a loan", "loan", "INR"],
    ["a deposit", "fixed_deposit", "INR"],
    ["a dollar account", "savings", "USD"],
  ] as const)("refuses %s", async (_label, type, currency) => {
    const person = await seedPerson();
    const accountId = await seedAccount(person, type, currency);
    const result = await as(person, () =>
      saveStatementSource({ ...RULE, accountId }),
    );
    expect(result.ok).toBe(false);
    expect(await sourcesOf(person)).toEqual([]);
  });

  it("refuses another owner's source, account and password", async () => {
    const owner = await seedPerson();
    const other = await seedPerson();
    const id = await seedSource(owner);
    const accountId = await seedAccount(owner);
    const secretId = await seedSecret(owner);
    expect(
      await as(other, () => saveStatementSource({ id, enabled: false })),
    ).toEqual({ ok: false, error: "That rule is gone." });
    expect(await as(other, () => removeStatementSource(id))).toEqual({
      ok: false,
      error: "That rule is gone.",
    });
    expect(
      (await as(other, () => saveStatementSource({ ...RULE, accountId }))).ok,
    ).toBe(false);
    expect(
      (await as(other, () => saveStatementSource({ ...RULE, secretId }))).ok,
    ).toBe(false);
    expect(await sourcesOf(other)).toEqual([]);
    expect((await sourceRow(id)).enabled).toBe(true);
    expect(queue.jobs).toEqual([]);
  });

  it("keeps a removed rule's statements", async () => {
    const person = await seedPerson();
    const id = await seedSource(person);
    const statement = await seedStatement(person, id, "checked");
    expect(await as(person, () => removeStatementSource(id))).toEqual({
      ok: true,
    });
    expect((await statementRow(statement)).sourceId).toBeNull();
    expect((await audits(person))[0].action).toBe(
      "finance.statement_source.deleted",
    );
  });

  it("is saved even when the queue is down", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const person = await seedPerson();
    queue.down = true;
    const result = await as(person, () => saveStatementSource(RULE));
    expect(result).toMatchObject({ ok: true, data: { started: false } });
    expect(await sourcesOf(person)).toHaveLength(1);
  });

  it("waits one time limit for the check and every read together", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const person = await seedPerson();
    const id = await seedSource(person);
    await seedStatement(person, id, "needs_password");
    await seedStatement(person, id, "needs_account");
    const secretId = await seedSecret(person);
    const accountId = await seedAccount(person);
    queue.hung = true;
    ENQUEUE.timeoutMs = 600;
    const from = Date.now();
    const result = await as(person, () =>
      saveStatementSource({ id, secretId, accountId }),
    );
    expect(Date.now() - from).toBeLessThan(1_100);
    expect(result).toEqual({ ok: true, data: { id, started: false } });
  });
});

describe("checking older statements", () => {
  const check = async (
    sinceMonth: string,
    values: Partial<typeof financeStatementSources.$inferInsert> = {},
  ) => {
    const person = await seedPerson();
    const sourceId = await seedSource(person, values);
    const result = await as(person, () =>
      checkOlderStatements({ sourceId, sinceMonth }),
    );
    return { result, sourceId };
  };

  /** 01:00 on 1 January 2027 in India, still December in UTC. */
  const newYear = () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-31T19:30:00Z"));
  };

  it.each(["2027-01", "2025-01"])(
    "takes %s, counted in India",
    async (month) => {
      newYear();
      const { result, sourceId } = await check(month);
      vi.useRealTimers();
      expect(result).toEqual({ ok: true });
      expect(queue.jobs).toEqual([
        { name: "statement-check", data: { sourceId, since: month } },
      ]);
    },
  );

  it.each(["2027-02", "2024-12", "2026-13", "2026-1", "2026-12-01", ""])(
    "refuses %j",
    async (month) => {
      newYear();
      const { result } = await check(month);
      vi.useRealTimers();
      expect(result.ok).toBe(false);
      expect(queue.jobs).toEqual([]);
    },
  );

  it("needs the rule on, and the caller's own", async () => {
    const off = await check("2026-12", { enabled: false });
    expect(off.result).toEqual({
      ok: false,
      error: "Turn this rule on first.",
    });
    const other = await seedPerson();
    expect(
      await as(other, () =>
        checkOlderStatements({
          sourceId: off.sourceId,
          sinceMonth: "2026-12",
        }),
      ),
    ).toEqual({ ok: false, error: "That rule is gone." });
    expect(queue.jobs).toEqual([]);
  });

  it("says so when the queue is down", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    queue.down = true;
    const { result } = await check("2026-12");
    expect(result).toEqual({
      ok: false,
      error: "Couldn't start the check. Try again.",
    });
  });
});

describe("deleting statements", () => {
  const list = (person: Person, deleted = false) =>
    listStatements(person.id, { limit: 10, offset: 0, deleted });
  const gone = { ok: false, error: "That statement is gone." };

  it("hides one everywhere, keeps its lines and transactions, and undoes it", async () => {
    const person = await seedPerson();
    const { id, line } = await seedChecked(person);
    const lineId = await line();
    const other = await seedStatement(person, null, "failed");
    const books = () =>
      db
        .select()
        .from(financeTransactions)
        .where(eq(financeTransactions.userId, person.id));
    const before = await books();

    expect(await as(person, () => deleteStatements({ ids: [id] }))).toEqual({
      ok: true,
      data: { ids: [id], stillReading: 0 },
    });
    expect(await list(person)).toMatchObject({
      total: 1,
      statements: [{ id: other }],
    });
    expect(await list(person, true)).toMatchObject({
      total: 1,
      statements: [{ id }],
    });
    expect(await getStatement(person.id, id)).toBeNull();
    expect(await as(person, () => recheckStatementAction(id))).toEqual(gone);
    expect(
      await as(person, () =>
        resolveStatementLine({ lineId, action: "dismiss" }),
      ),
    ).toEqual(gone);
    expect(await as(person, () => deleteStatements({ ids: [id] }))).toEqual(
      gone,
    );
    expect(await books()).toEqual(before);
    const lines = await db
      .select()
      .from(financeStatementLines)
      .where(eq(financeStatementLines.statementId, id));
    expect(lines.map((l) => l.id)).toEqual([lineId]);

    expect(await as(person, () => restoreStatements({ ids: [id] }))).toEqual({
      ok: true,
      data: { ids: [id] },
    });
    expect((await list(person)).total).toBe(2);
    expect(await getStatement(person.id, id)).not.toBeNull();
    expect((await audits(person)).map((a) => a.action)).toEqual([
      "finance.statement.deleted",
      "finance.statement.restored",
    ]);
  });

  it("deletes all but one still being read, and nobody else's", async () => {
    const person = await seedPerson();
    const stranger = await seedPerson();
    const source = await seedSource(person);
    const reading = await seedStatement(person, source, "reading");
    const waiting = await seedStatement(person, source, "needs_password");
    // Its mailbox was removed, so nothing will ever read it.
    const stuck = await seedStatement(person, source, "reading", {
      mailboxId: null,
    });
    const theirs = await seedStatement(stranger, null, "failed");

    expect(
      await as(person, () => deleteStatements({ ids: [reading] })),
    ).toEqual({
      ok: false,
      error: "Still being read. Delete it once that finishes.",
    });
    expect(await as(person, () => deleteStatements({ ids: [theirs] }))).toEqual(
      gone,
    );
    const result = await as(person, () => deleteStatements({ all: true }));
    expect(result).toMatchObject({ ok: true, data: { stillReading: 1 } });
    expect(result.ok && result.data?.ids.sort()).toEqual(
      [waiting, stuck].sort(),
    );
    expect((await list(person)).statements.map((s) => s.id)).toEqual([reading]);
    expect((await list(stranger)).total).toBe(1);
    expect(await statementProblems(person.id)).toEqual([]);
  });

  it("isn't read again when its rule gets a password", async () => {
    const person = await seedPerson();
    const source = await seedSource(person);
    const id = await seedStatement(person, source, "needs_password");
    await as(person, () => deleteStatements({ ids: [id] }));
    const secretId = await seedSecret(person);
    await as(person, () => saveStatementSource({ id: source, secretId }));
    expect(reads()).toEqual([]);
    expect(await as(person, () => retryStatement({ id }))).toEqual(gone);
  });
});

describe("retrying a statement", () => {
  it.each([
    "reading",
    "needs_password",
    "needs_account",
    "unreadable",
    "not_balanced",
    "failed",
  ] as const)("queues one that is %s", async (status) => {
    const person = await seedPerson();
    const source = await seedSource(person);
    const id = await seedStatement(person, source, status, { error: "why" });
    expect(await as(person, () => retryStatement({ id }))).toEqual({
      ok: true,
    });
    expect(await statementRow(id)).toMatchObject({
      status: "reading",
      error: null,
    });
    expect(reads()).toEqual([id]);
  });

  it.each(["checked", "duplicate"] as const)(
    "refuses a %s one",
    async (status) => {
      const person = await seedPerson();
      const id = await seedStatement(person, await seedSource(person), status);
      expect((await as(person, () => retryStatement({ id }))).ok).toBe(false);
      expect((await statementRow(id)).status).toBe(status);
      expect(queue.jobs).toEqual([]);
    },
  );

  it("keeps the chosen account on the statement and password on the rule", async () => {
    const person = await seedPerson();
    const source = await seedSource(person);
    const accountId = await seedAccount(person);
    const secretId = await seedSecret(person);
    const id = await seedStatement(person, source, "needs_password");
    const sibling = await seedStatement(person, source, "needs_password");
    expect(
      await as(person, () => retryStatement({ id, accountId, secretId })),
    ).toEqual({ ok: true });
    expect((await statementRow(id)).accountId).toBe(accountId);
    expect((await sourceRow(source)).secretId).toBe(secretId);
    expect((await sourceRow(source)).accountId).toBeNull();
    expect(reads()).toEqual([id, sibling].sort());
    expect(JSON.stringify(await audits(person))).not.toContain(VALUE.trim());
  });

  it("takes another account than the rule's, for that statement only", async () => {
    const person = await seedPerson();
    const set = await seedAccount(person);
    const source = await seedSource(person, { accountId: set });
    const id = await seedStatement(person, source, "needs_account");
    const accountId = await seedAccount(person);
    expect(await as(person, () => retryStatement({ id, accountId }))).toEqual({
      ok: true,
    });
    expect(await statementRow(id)).toMatchObject({
      status: "reading",
      accountId,
    });
    expect((await sourceRow(source)).accountId).toBe(set);
  });

  it.each([
    [
      "the rule was removed",
      {},
      "The rule this statement was read for was removed. Add the rule again, then check its older statements.",
    ],
    [
      "the rule and the mailbox were removed",
      { mailboxId: null },
      "The rule and the Gmail account for this statement were removed. Connect the account and add the rule again, then check its older statements.",
    ],
  ])("says what to do when %s", async (_label, values, error) => {
    const person = await seedPerson();
    const id = await seedStatement(person, null, "failed", values);
    expect(await as(person, () => retryStatement({ id }))).toEqual({
      ok: false,
      error,
    });
    expect(queue.jobs).toEqual([]);
  });

  it("refuses another owner's statement, account and password", async () => {
    const owner = await seedPerson();
    const other = await seedPerson();
    const theirs = await seedStatement(
      owner,
      await seedSource(owner),
      "needs_password",
    );
    const mine = await seedStatement(
      other,
      await seedSource(other),
      "needs_password",
    );
    const accountId = await seedAccount(owner);
    const secretId = await seedSecret(owner);
    expect(await as(other, () => retryStatement({ id: theirs }))).toEqual({
      ok: false,
      error: "That statement is gone.",
    });
    for (const input of [
      { id: mine, accountId },
      { id: mine, secretId },
    ]) {
      expect((await as(other, () => retryStatement(input))).ok).toBe(false);
    }
    expect((await statementRow(mine)).status).toBe("needs_password");
    expect((await statementRow(mine)).accountId).toBeNull();
    expect(queue.jobs).toEqual([]);
  });

  const NOT_STARTED = {
    ok: false,
    error: "Couldn't start reading it. Try again in a minute.",
  };

  it("puts the statement back when the queue is down, keeping what was saved", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const person = await seedPerson();
    const source = await seedSource(person);
    const id = await seedStatement(person, source, "needs_password", {
      error: "why",
    });
    const accountId = await seedAccount(person);
    const secretId = await seedSecret(person);
    queue.down = true;
    expect(
      await as(person, () => retryStatement({ id, accountId, secretId })),
    ).toEqual(NOT_STARTED);
    expect(await statementRow(id)).toMatchObject({
      status: "needs_password",
      error: "why",
      accountId,
    });
    expect((await sourceRow(source)).secretId).toBe(secretId);
  });

  it("leaves what another job made of it meanwhile", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const person = await seedPerson();
    const id = await seedStatement(person, await seedSource(person), "failed");
    queue.down = true;
    queue.meanwhile = () =>
      db
        .update(financeStatements)
        .set({ status: "unreadable", error: "read meanwhile" })
        .where(eq(financeStatements.id, id));
    expect(await as(person, () => retryStatement({ id }))).toEqual(NOT_STARTED);
    expect(await statementRow(id)).toMatchObject({
      status: "unreadable",
      error: "read meanwhile",
    });
  });

  it("reads one statement of a rule that is turned off", async () => {
    const person = await seedPerson();
    const source = await seedSource(person, { enabled: false });
    const id = await seedStatement(person, source, "failed");
    expect(await as(person, () => retryStatement({ id }))).toEqual({
      ok: true,
    });
    expect(reads()).toEqual([id]);
  });
});

describe("comparing a statement again", () => {
  const checked = async (person: Person) =>
    seedStatement(person, await seedSource(person), "checked", {
      accountId: await seedAccount(person),
      periodStart: "2026-11-01",
      periodEnd: "2026-11-30",
    });

  it("compares a checked one against today's books", async () => {
    const person = await seedPerson();
    const id = await checked(person);
    expect(await as(person, () => recheckStatementAction(id))).toEqual({
      ok: true,
    });
    expect((await statementRow(id)).checkedAt).not.toBeNull();
    const actions = (await audits(person)).map((a) => a.action);
    expect(actions).toContain("finance.statement.rechecked");
  });

  it("refuses one that is not checked, and another owner's", async () => {
    const person = await seedPerson();
    const other = await seedPerson();
    const failed = await seedStatement(person, null, "failed");
    expect(await as(person, () => recheckStatementAction(failed))).toEqual({
      ok: false,
      error: "Only a checked statement can be compared again.",
    });
    const id = await checked(person);
    expect(await as(other, () => recheckStatementAction(id))).toEqual({
      ok: false,
      error: "That statement is gone.",
    });
    expect((await statementRow(id)).checkedAt).toBeNull();
  });
});

describe("a rule given an account", () => {
  it("reads its statements that were waiting for one", async () => {
    const person = await seedPerson();
    const first = await seedAccount(person);
    const second = await seedAccount(person);
    const id = await seedSource(person);
    const waiting = await seedStatement(person, id, "needs_account");
    await seedStatement(person, id, "failed");
    await seedStatement(person, await seedSource(person), "needs_account");

    await as(person, () => saveStatementSource({ id, accountId: first }));
    expect(reads()).toEqual([waiting]);
    expect((await statementRow(waiting)).status).toBe("reading");

    const again = async () => {
      queue.jobs = [];
      await db
        .update(financeStatements)
        .set({ status: "needs_account" })
        .where(eq(financeStatements.id, waiting));
    };
    await again();
    await as(person, () => saveStatementSource({ id, accountId: first }));
    await as(person, () => saveStatementSource({ id, accountId: null }));
    expect(reads()).toEqual([]);
    await as(person, () => saveStatementSource({ id, accountId: second }));
    expect(reads()).toEqual([waiting]);
  });
});

// --------------------------------------------------------------- bad requests

/** What a browser can send that the types say it can't. */
const call = <A>(action: (input: A) => Promise<unknown>, input: unknown) =>
  action(input as A);

describe("a request of the wrong shape", () => {
  const NUL = "a\u0000b";
  const WRONG = [undefined, null, 5, true, {}, ["x"], NUL];

  it.each([
    ["saveSecret", saveSecret],
    ["removeSecret", removeSecret],
    ["saveStatementSource", saveStatementSource],
    ["removeStatementSource", removeStatementSource],
    ["checkOlderStatements", checkOlderStatements],
    ["retryStatement", retryStatement],
    ["deleteStatements", deleteStatements],
    ["restoreStatements", restoreStatements],
    ["recheckStatementAction", recheckStatementAction],
    ["resolveStatementLine", resolveStatementLine],
  ] as [string, (input: never) => Promise<unknown>][])(
    "is answered, not thrown, by %s",
    async (_name, action) => {
      const person = await seedPerson();
      for (const input of WRONG) {
        expect(await as(person, () => call(action, input))).toEqual({
          ok: false,
          error: expect.any(String),
        });
      }
    },
  );

  it("is answered for every wrong field", async () => {
    const person = await seedPerson();
    const secretId = await seedSecret(person);
    const sourceId = await seedSource(person);
    const statementId = await seedStatement(person, sourceId, "failed");
    const { id: checkedId, line } = await seedChecked(person);
    const lineId = await line();
    const bad = [5, true, {}, ["x"], NUL];
    const cases: [(input: never) => Promise<unknown>, object, string[]][] = [
      [saveSecret, { name: "Bank", value: "v" }, ["id", "name", "value"]],
      [saveStatementSource, RULE, ["id", "name", "accountId", "secretId"]],
      [
        checkOlderStatements,
        { sourceId, sinceMonth: "2026-12" },
        ["sourceId", "sinceMonth"],
      ],
      [retryStatement, { id: statementId }, ["id", "accountId", "secretId"]],
      [
        resolveStatementLine,
        { lineId, transactionId: "x" },
        ["lineId", "transactionId"],
      ],
      [resolveStatementLine, { lineId, action: "dismiss" }, ["action"]],
    ];
    for (const [action, good, fields] of cases) {
      for (const field of fields) {
        for (const value of bad) {
          const result = await as(person, () =>
            call(action, { ...good, [field]: value }),
          );
          expect({ field, value, result }).toMatchObject({
            result: { ok: false },
          });
        }
      }
    }
    expect((await statementRow(statementId)).status).toBe("failed");
    expect((await statementRow(checkedId)).status).toBe("checked");
    expect((await lineRow(lineId)).outcome).toBe("unclear");
    expect(await sourcesOf(person)).toHaveLength(2);
    expect((await secretsOf(person)).map((s) => s.id)).toEqual([secretId]);
    expect(queue.jobs).toEqual([]);
  });

  it.each([null, "true", "false", 0, 1])(
    "refuses enabled %j rather than turning the rule off",
    async (enabled) => {
      const person = await seedPerson();
      const id = await seedSource(person);
      const result = await as(person, () =>
        call(saveStatementSource, { id, enabled }),
      );
      expect(result).toMatchObject({ ok: false });
      expect((await sourceRow(id)).enabled).toBe(true);
    },
  );
});

describe("next.config", () => {
  // `next dev` prints every Server Action's arguments unless this is off, and
  // saveSecret's argument is a statement password.
  it("does not log Server Function calls", async () => {
    const { default: config } = await import("../../../../../next.config");
    expect(config.logging).toMatchObject({ serverFunctions: false });
  });
});

// ------------------------------------------------------- lines of a statement

type LineSeed = Partial<typeof financeStatementLines.$inferInsert>;

/** A checked November statement of an account tracked all year. */
async function seedChecked(person: Person, accountId?: string) {
  const account = accountId ?? (await seedAccount(person));
  await db
    .update(financeAccounts)
    .set({ createdAt: new Date("2026-01-01T00:00:00Z") })
    .where(eq(financeAccounts.id, account));
  const id = await seedStatement(person, await seedSource(person), "checked", {
    accountId: account,
    periodStart: "2026-11-01",
    periodEnd: "2026-11-30",
    opening: 100_000,
    closing: 50_000,
  });
  let position = 0;
  const line = async (values: LineSeed = {}) => {
    const lineId = newFinanceStatementLineId();
    await db.insert(financeStatementLines).values({
      id: lineId,
      statementId: id,
      userId: person.id,
      position: position++,
      day: "2026-11-10",
      description: "SAMPLE MART",
      direction: "debit",
      amount: 500,
      outcome: "unclear",
      ...values,
    });
    return lineId;
  };
  return { id, accountId: account, line };
}

async function seedTransaction(
  person: Person,
  accountId: string,
  values: Partial<typeof financeTransactions.$inferInsert> = {},
  day = "2026-11-10",
) {
  const id = newFinanceTransactionId();
  await db.insert(financeTransactions).values({
    id,
    userId: person.id,
    accountId,
    direction: "debit",
    amount: 500,
    description: "Sample mart",
    occurredAt: new Date(`${day}T06:00:00Z`),
    ...values,
  });
  return id;
}

const lineRow = async (id: string) =>
  (
    await db
      .select()
      .from(financeStatementLines)
      .where(eq(financeStatementLines.id, id))
  )[0];

const transactionsOf = (person: Person) =>
  db
    .select()
    .from(financeTransactions)
    .where(eq(financeTransactions.userId, person.id));

const balanceOf = async (id: string) =>
  (await db.select().from(financeAccounts).where(eq(financeAccounts.id, id)))[0]
    .balance;

/** Two cards on one bill: the second has no due day of its own. */
async function seedPool(person: Person) {
  const institutionId = randomUUID();
  await db
    .insert(financeInstitutions)
    .values({ id: institutionId, userId: person.id, name: "Sample Bank" });
  const limitGroupId = randomUUID();
  await db.insert(financeCreditLimitGroups).values({
    id: limitGroupId,
    userId: person.id,
    institutionId,
    name: "Shared",
    creditLimit: 1_000_000,
  });
  const first = await seedAccount(person, "credit_card");
  const second = await seedAccount(person, "credit_card");
  await db
    .update(financeAccounts)
    .set({ limitGroupId, dueDay: 20 })
    .where(eq(financeAccounts.id, first));
  await db
    .update(financeAccounts)
    .set({ limitGroupId })
    .where(eq(financeAccounts.id, second));
  return [first, second] as const;
}

/** Two equal lines and one recorded payment: both unclear. */
async function seedUnclear(person: Person) {
  const statement = await seedChecked(person);
  const first = await statement.line();
  const second = await statement.line();
  const transactionId = await seedTransaction(person, statement.accountId);
  return { ...statement, first, second, transactionId };
}

const resolve = (
  person: Person,
  input: Parameters<typeof resolveStatementLine>[0],
) => as(person, () => resolveStatementLine(input));

describe("resolving a line", () => {
  it("takes a candidate without changing the transaction", async () => {
    const person = await seedPerson();
    const { first, transactionId } = await seedUnclear(person);
    const before = await transactionsOf(person);
    expect(await resolve(person, { lineId: first, transactionId })).toEqual({
      ok: true,
    });
    expect(await lineRow(first)).toMatchObject({
      outcome: "matched",
      transactionId,
    });
    expect(await transactionsOf(person)).toEqual(before);
    const [entry] = await audits(person);
    expect(entry).toMatchObject({
      action: "finance.statement_line.resolved",
      targetId: first,
      metadata: { choice: "match", transactionId },
    });
  });

  it("gives one row to only one of two simultaneous choices", async () => {
    const person = await seedPerson();
    const { first, second, transactionId } = await seedUnclear(person);
    const results = await Promise.all([
      resolve(person, { lineId: first, transactionId }),
      resolve(person, { lineId: second, transactionId }),
    ]);
    expect(results.map((r) => r.ok).sort()).toEqual([false, true]);
    const held = [await lineRow(first), await lineRow(second)].filter(
      (l) => l.transactionId === transactionId,
    );
    expect(held).toHaveLength(1);
  });

  it("shares another statement's row only with a line of the same day", async () => {
    const person = await seedPerson();
    const { accountId, line } = await seedChecked(person);
    const transactionId = await seedTransaction(person, accountId);
    const other = await seedChecked(person, accountId);
    await other.line({ outcome: "matched", transactionId });
    const later = await line({ outcome: "dismissed", day: "2026-11-11" });
    expect(await resolve(person, { lineId: later, transactionId })).toEqual({
      ok: false,
      error: "Another statement line already has that transaction.",
    });
    // Overlapping statements print one payment twice.
    const same = await line({ outcome: "dismissed" });
    expect((await resolve(person, { lineId: same, transactionId })).ok).toBe(
      true,
    );
    const twin = await line({ outcome: "dismissed" });
    expect((await resolve(person, { lineId: twin, transactionId })).ok).toBe(
      false,
    );
  });

  it.each(["unclear", "dismissed"] as const)(
    "takes a row on its card from a sibling card's line, for a %s line",
    async (outcome) => {
      const person = await seedPerson();
      const [first, second] = await seedPool(person);
      const { line } = await seedChecked(person, first);
      const sibling = await seedChecked(person, second);
      const transactionId = await seedTransaction(person, first);
      const theirs = await sibling.line({ outcome: "matched", transactionId });
      const lineId = await line({ outcome });

      expect(await resolve(person, { lineId, transactionId })).toEqual({
        ok: true,
      });
      expect(await lineRow(lineId)).toMatchObject({
        outcome: "matched",
        transactionId,
      });
      expect(await lineRow(theirs)).toMatchObject({
        outcome: "unclear",
        transactionId: null,
      });
      expect((await audits(person))[0].metadata).toMatchObject({
        releasedLineIds: [theirs],
      });
    },
  );

  it("refuses an action sent with a transaction", async () => {
    const person = await seedPerson();
    const { first, transactionId } = await seedUnclear(person);
    for (const input of [
      { lineId: first, action: "dismiss", transactionId },
      { lineId: first, action: "add", transactionId: "anything at all" },
    ]) {
      expect(
        (await as(person, () => call(resolveStatementLine, input))) as object,
      ).toMatchObject({ ok: false });
    }
    expect((await lineRow(first)).outcome).toBe("unclear");
    expect(await audits(person)).toEqual([]);
  });

  it("leaves a sibling card's row with the line of its own card", async () => {
    const person = await seedPerson();
    const [first, second] = await seedPool(person);
    const { line } = await seedChecked(person, first);
    const sibling = await seedChecked(person, second);
    const transactionId = await seedTransaction(person, second);
    const theirs = await sibling.line({ outcome: "matched", transactionId });
    const lineId = await line({ outcome: "dismissed" });

    expect((await resolve(person, { lineId, transactionId })).ok).toBe(false);
    expect(await lineRow(theirs)).toMatchObject({ transactionId });
    expect((await lineRow(lineId)).outcome).toBe("dismissed");
  });

  it("refuses a row that isn't a candidate", async () => {
    const person = await seedPerson();
    const { first, accountId } = await seedUnclear(person);
    const transactionId = await seedTransaction(person, accountId, {
      amount: 900,
    });
    expect(await resolve(person, { lineId: first, transactionId })).toEqual({
      ok: false,
      error: "That transaction can't be this line.",
    });
    expect((await lineRow(first)).outcome).toBe("unclear");
  });

  it.each(["before_tracking", "dismissed"] as const)(
    "links a %s line to a row of the same account, side, amount and days",
    async (outcome) => {
      const person = await seedPerson();
      const { accountId, line } = await seedChecked(person);
      const elsewhere = await seedAccount(person);
      const refused = [
        await seedTransaction(person, elsewhere),
        await seedTransaction(person, accountId, { direction: "credit" }),
        await seedTransaction(person, accountId, { amount: 501 }),
        await seedTransaction(person, accountId, {}, "2026-11-14"),
        await seedTransaction(person, accountId, { balanceCheck: true }),
      ];
      const lineId = await line({ outcome });
      for (const transactionId of refused) {
        expect((await resolve(person, { lineId, transactionId })).ok).toBe(
          false,
        );
      }
      const transactionId = await seedTransaction(
        person,
        accountId,
        {},
        "2026-11-13",
      );
      expect((await resolve(person, { lineId, transactionId })).ok).toBe(true);
    },
  );

  it("links the receiving leg of a transfer", async () => {
    const person = await seedPerson();
    const { accountId, line } = await seedChecked(person);
    const transactionId = await seedTransaction(
      person,
      await seedAccount(person),
      { type: "transfer", settledAccountId: accountId },
    );
    const lineId = await line({ outcome: "dismissed", direction: "credit" });
    expect((await resolve(person, { lineId, transactionId })).ok).toBe(true);
  });

  it("refuses a line already in the books, until its row is deleted", async () => {
    const person = await seedPerson();
    const { accountId, line } = await seedChecked(person);
    const transactionId = await seedTransaction(person, accountId);
    const lineId = await line({ outcome: "matched", transactionId });
    for (const input of [
      { lineId, action: "dismiss" as const },
      { lineId, action: "add" as const },
      { lineId, transactionId },
    ]) {
      expect(await resolve(person, input)).toEqual({
        ok: false,
        error: "This line is already in your books.",
      });
    }
    await db
      .delete(financeTransactions)
      .where(eq(financeTransactions.id, transactionId));
    expect((await resolve(person, { lineId, action: "dismiss" })).ok).toBe(
      true,
    );
    expect((await lineRow(lineId)).outcome).toBe("dismissed");
  });

  it.each(["added", "matched"] as const)(
    "adds a %s line again once its row was deleted",
    async (outcome) => {
      const person = await seedPerson();
      const { line } = await seedChecked(person);
      const lineId = await line({ outcome });
      expect((await resolve(person, { lineId, action: "add" })).ok).toBe(true);
      const [row] = await transactionsOf(person);
      expect(await lineRow(lineId)).toMatchObject({
        outcome: "added",
        transactionId: row.id,
      });
    },
  );

  /** An added line whose row was deleted: open to be added again. */
  const orphaned = async (person: Person, outcome: "added" | "matched") => {
    const statement = await seedChecked(person);
    const lineId = await statement.line({
      outcome,
      reference: "612345678901",
    });
    return { ...statement, lineId, before: await lineRow(lineId) };
  };

  it.each(["added", "matched"] as const)(
    "leaves a %s line as it was when adding is refused",
    async (outcome) => {
      const person = await seedPerson();
      const { accountId, lineId, before } = await orphaned(person, outcome);
      // Its reference is on another amount.
      await seedTransaction(person, accountId, {
        reference: "612345678901",
        amount: 900,
      });
      expect((await resolve(person, { lineId, action: "add" })).ok).toBe(false);
      expect(await lineRow(lineId)).toEqual(before);
      expect(await audits(person)).toEqual([]);
    },
  );

  it.each(["added", "matched"] as const)(
    "leaves a %s line as it was when adding throws",
    async (outcome) => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      const person = await seedPerson();
      const { lineId, before } = await orphaned(person, outcome);
      await db.execute(
        sql`alter table finance_transactions add constraint test_refuse check (source <> 'statement')`,
      );
      const result = await resolve(person, { lineId, action: "add" });
      await db.execute(
        sql`alter table finance_transactions drop constraint test_refuse`,
      );
      expect(result).toEqual({
        ok: false,
        error: "Couldn't save that choice. Try again.",
      });
      expect(await lineRow(lineId)).toEqual(before);
    },
  );

  it("adds one review row after a dismissal, and moves no balance", async () => {
    const person = await seedPerson();
    const { accountId, line } = await seedChecked(person);
    const lineId = await line();
    const balance = await balanceOf(accountId);
    await resolve(person, { lineId, action: "dismiss" });
    expect(await lineRow(lineId)).toMatchObject({
      outcome: "dismissed",
      transactionId: null,
    });
    expect(await transactionsOf(person)).toEqual([]);
    const results = await Promise.all([
      resolve(person, { lineId, action: "add" }),
      resolve(person, { lineId, action: "add" }),
    ]);
    expect(results.map((r) => r.ok).sort()).toEqual([false, true]);
    expect(await transactionsOf(person)).toEqual([
      expect.objectContaining({ status: "needs_review", source: "statement" }),
    ]);
    expect(await balanceOf(accountId)).toBe(balance);
    expect((await audits(person)).map((a) => a.metadata)).toMatchObject([
      { choice: "dismiss" },
      { choice: "add", transactionId: (await transactionsOf(person))[0].id },
    ]);
  });

  it("takes more choices at once than there are database connections", async () => {
    const person = await seedPerson();
    const { accountId, line } = await seedChecked(person);
    const inputs: { lineId: string; transactionId: string }[] = [];
    for (let i = 0; i < 15; i++) {
      const amount = 1000 + i;
      inputs.push({
        lineId: await line({ outcome: "dismissed", amount }),
        transactionId: await seedTransaction(person, accountId, { amount }),
      });
    }
    const results = await Promise.all(
      inputs.map((input) => resolve(person, input)),
    );
    expect(results.filter((r) => r.ok)).toHaveLength(inputs.length);
  }, 10_000);

  it("answers another owner's line and transaction like missing ones", async () => {
    const person = await seedPerson();
    const other = await seedPerson();
    const mine = await seedUnclear(person);
    const theirs = await seedUnclear(other);
    const gone = { ok: false, error: "That statement line is gone." };
    for (const input of [
      { lineId: mine.first, action: "dismiss" as const },
      { lineId: mine.first, action: "add" as const },
      { lineId: mine.first, transactionId: mine.transactionId },
      { lineId: "fsn_missing", action: "dismiss" as const },
    ]) {
      expect(await resolve(other, input)).toEqual(gone);
    }
    for (const lineId of [
      mine.first,
      await mine.line({ outcome: "dismissed" }),
    ]) {
      expect(
        (
          await resolve(person, {
            lineId,
            transactionId: theirs.transactionId,
          })
        ).ok,
      ).toBe(false);
    }
    expect((await lineRow(mine.first)).outcome).toBe("unclear");
    expect(await audits(other)).toEqual([]);
  });
});

describe("showing a statement", () => {
  it("is null for another owner's and for a duplicate", async () => {
    const person = await seedPerson();
    const { id } = await seedChecked(person);
    const duplicate = await seedStatement(person, null, "duplicate");
    expect(await getStatement((await seedPerson()).id, id)).toBeNull();
    expect(await getStatement(person.id, duplicate)).toBeNull();
    expect(await getStatement(person.id, "fsm_missing")).toBeNull();
  });

  it("has no lines until it is checked", async () => {
    const person = await seedPerson();
    const id = await seedStatement(person, await seedSource(person), "failed", {
      error: "why",
    });
    expect(await getStatement(person.id, id)).toMatchObject({
      status: "failed",
      error: "why",
      lines: [],
      booksOnly: [],
      balanceCheckInPeriod: false,
    });
  });

  it("shows lines, candidates and what only the books have", async () => {
    const person = await seedPerson();
    const { id, accountId, first, second, transactionId, line } =
      await seedUnclear(person);
    const linked = await seedTransaction(person, accountId, { amount: 700 });
    const matched = await line({
      amount: 700,
      outcome: "matched",
      transactionId: linked,
      reference: "612345678901",
      balanceAfter: 90_000,
    });
    // The period ends on the 30th: the 28th is one of its last three days.
    const early = await seedTransaction(
      person,
      accountId,
      { amount: 111 },
      "2026-11-27",
    );
    const late = await seedTransaction(
      person,
      accountId,
      { amount: 222 },
      "2026-11-28",
    );
    await seedTransaction(person, accountId, {
      amount: 333,
      balanceCheck: true,
    });
    const short = (txId: string, amount: number, day = "2026-11-10") => ({
      id: txId,
      day,
      description: "Sample mart",
      amount,
      currency: "INR",
      direction: "debit",
      type: "transaction",
      recordedAt: expect.any(String),
      accountName: `Sample savings ${accountId}`,
      status: "confirmed",
    });

    const shown = await getStatement(person.id, id);
    expect(shown).toMatchObject({
      id,
      opening: 100_000,
      closing: 50_000,
      accountLast4: "1234",
      periodStart: "2026-11-01",
      balanceCheckInPeriod: true,
      counts: { matched: 1, unclear: 2, added: 0 },
    });
    expect(shown?.lines.map((l) => l.id)).toEqual([first, second, matched]);
    expect(shown?.lines[0]).toEqual({
      id: first,
      day: "2026-11-10",
      description: "SAMPLE MART",
      reference: null,
      direction: "debit",
      amount: 500,
      balanceAfter: null,
      outcome: "unclear",
      transaction: null,
      candidates: [short(transactionId, 500)],
    });
    expect(shown?.lines[2]).toMatchObject({
      reference: "612345678901",
      balanceAfter: 90_000,
      transaction: short(linked, 700),
      candidates: [],
    });
    expect(shown?.booksOnly).toEqual([
      {
        ...short(early, 111, "2026-11-27"),
        mayBeNext: false,
        suggestion: null,
      },
      { ...short(late, 222, "2026-11-28"), mayBeNext: true, suggestion: null },
    ]);

    const list = await listStatements(person.id, { limit: 10, offset: 0 });
    expect(list.statements[0].booksOnly).toBe(shown?.booksOnly.length);
  });
});

describe("what still needs review", () => {
  it("counts added lines until their transaction is confirmed", async () => {
    const person = await seedPerson();
    const { id, accountId, line } = await seedChecked(person);
    const transactionId = await seedTransaction(person, accountId, {
      status: "needs_review",
    });
    await line({ outcome: "added", transactionId });
    // Deleted since: nothing waits for it.
    await line({ outcome: "added" });
    await line({
      outcome: "matched",
      transactionId: await seedTransaction(person, accountId, {
        status: "needs_review",
      }),
    });
    const counts = async () => {
      const list = await listStatements(person.id, { limit: 10, offset: 0 });
      const shown = await getStatement(person.id, id);
      expect(shown?.counts).toEqual(list.statements[0].counts);
      return list.statements[0].counts;
    };
    expect(await counts()).toMatchObject({
      added: 1,
      unclear: 1,
      addedToReview: 1,
    });
    await db
      .update(financeTransactions)
      .set({ status: "confirmed" })
      .where(eq(financeTransactions.id, transactionId));
    expect(await counts()).toMatchObject({
      added: 1,
      unclear: 1,
      addedToReview: 0,
    });
  });
});

describe("a statement whose mailbox was removed", () => {
  it("says so, and is not retried or given anything", async () => {
    const person = await seedPerson();
    const source = await seedSource(person);
    const id = await seedStatement(person, source, "needs_password", {
      mailboxId: null,
    });
    const accountId = await seedAccount(person);
    const secretId = await seedSecret(person);
    expect((await getStatement(person.id, id))?.mailboxRemoved).toBe(true);
    const list = await listStatements(person.id, { limit: 10, offset: 0 });
    expect(list.statements[0].mailboxRemoved).toBe(true);
    expect(
      await as(person, () => retryStatement({ id, accountId, secretId })),
    ).toEqual({
      ok: false,
      error:
        "The Gmail account this statement came from was disconnected. Connect it again, then check this rule's older statements.",
    });
    expect(await statementRow(id)).toMatchObject({
      status: "needs_password",
      accountId: null,
    });
    expect((await sourceRow(source)).secretId).toBeNull();
    expect(queue.jobs).toEqual([]);
  });

  it("is not flagged once checked, or while the mailbox is there", async () => {
    const person = await seedPerson();
    const source = await seedSource(person);
    const checked = await seedStatement(person, source, "checked", {
      mailboxId: null,
    });
    const failed = await seedStatement(person, source, "failed");
    for (const id of [checked, failed]) {
      expect((await getStatement(person.id, id))?.mailboxRemoved).toBe(false);
    }
  });
});

describe("which way a transaction went on the statement's account", () => {
  it("is credit for money received by a transfer", async () => {
    const person = await seedPerson();
    const { id, accountId, line } = await seedChecked(person);
    const from = await seedAccount(person);
    const received = { type: "transfer" as const, settledAccountId: accountId };
    const linked = await seedTransaction(person, from, received);
    await line({
      outcome: "matched",
      direction: "credit",
      transactionId: linked,
    });
    const candidate = await seedTransaction(person, from, {
      ...received,
      amount: 700,
    });
    await line({ direction: "credit", amount: 700 });
    await line({ direction: "credit", amount: 700 });
    await seedTransaction(person, from, { ...received, amount: 900 });

    const shown = await getStatement(person.id, id);
    expect(shown?.lines[0].transaction?.direction).toBe("credit");
    expect(shown?.lines[1].candidates).toMatchObject([
      { id: candidate, direction: "credit" },
    ]);
    expect(shown?.booksOnly).toMatchObject([
      { amount: 900, direction: "credit" },
    ]);
  });

  it("follows the line for a transfer between cards of one bill", async () => {
    const person = await seedPerson();
    const [first, second] = await seedPool(person);
    const { id, line } = await seedChecked(person, first);
    const transactionId = await seedTransaction(person, first, {
      type: "transfer",
      settledAccountId: second,
    });
    await line({ outcome: "matched", transactionId });
    await line({ outcome: "matched", transactionId, direction: "credit" });

    const shown = await getStatement(person.id, id);
    expect(shown?.lines.map((l) => l.transaction?.direction)).toEqual([
      "debit",
      "credit",
    ]);
  });
});

describe("reads", () => {
  it("lists the owner's senders with their account and password names", async () => {
    const person = await seedPerson();
    const accountId = await seedAccount(person);
    const secret = await as(person, () =>
      saveSecret({ name: "Bank", value: VALUE }),
    );
    const secretId = secret.ok ? secret.data.id : "";
    const id = await seedSource(person, { accountId, secretId });
    await seedSource(await seedPerson());
    expect(await listStatementSources(person.id)).toEqual([
      {
        id,
        name: "hdfcbank.net",
        conditions: conditionsFrom("hdfcbank.net"),
        accountId,
        accountName: `Sample savings ${accountId}`,
        accountLast4: "1234",
        secretId,
        secretName: "Bank",
        enabled: true,
        lastCheckedAt: null,
        lastError: null,
      },
    ]);
  });

  it("says when a rule was last checked and what went wrong", async () => {
    const person = await seedPerson();
    const lastCheckedAt = new Date("2026-12-20T04:00:00Z");
    await seedSource(person, { lastCheckedAt, lastError: "Reconnect it." });
    expect(await listStatementSources(person.id)).toMatchObject([
      { lastCheckedAt, lastError: "Reconnect it." },
    ]);
  });

  it("lists statements needing the owner first, with each one's counts", async () => {
    const person = await seedPerson();
    const source = await seedSource(person);
    const accountId = await seedAccount(person);
    const older = await seedStatement(person, source, "checked", {
      accountId,
      periodStart: "2026-11-01",
      periodEnd: "2026-11-30",
      closing: 1_475_000,
    });
    const newer = await seedStatement(person, source, "failed", {
      receivedAt: new Date("2026-12-10T05:00:00Z"),
      error: "why",
    });
    await seedStatement(person, source, "duplicate");
    await seedStatement(await seedPerson(), null, "failed");
    const outcomes = [
      "matched",
      "matched",
      "added",
      "unclear",
      "before_tracking",
      "dismissed",
    ] as const;
    // A matched or added line counts as one only while it has its transaction.
    const held: (string | null)[] = [];
    for (const outcome of outcomes) {
      held.push(
        outcome === "matched" || outcome === "added"
          ? await seedTransaction(person, accountId, { status: "confirmed" })
          : null,
      );
    }
    await db.insert(financeStatementLines).values(
      outcomes.map((outcome, position) => ({
        transactionId: held[position],
        id: newFinanceStatementLineId(),
        statementId: older,
        userId: person.id,
        position,
        day: "2026-11-02",
        description: "SAMPLE",
        direction: "debit" as const,
        amount: 100,
        outcome,
      })),
    );
    const none = {
      matched: 0,
      added: 0,
      unclear: 0,
      beforeTracking: 0,
      dismissed: 0,
      addedToReview: 0,
    };
    const all = await listStatements(person.id, { limit: 10, offset: 0 });
    expect(all.total).toBe(2);
    expect(all.statements.map((s) => s.id)).toEqual([older, newer]);
    expect(all.statements[1]).toMatchObject({
      accountName: null,
      periodStart: null,
      error: "why",
      booksOnly: null,
      receivedDay: "2026-12-10",
      counts: none,
    });
    expect(all.statements[0]).toEqual({
      id: older,
      sourceId: source,
      accountHint: null,
      ruleName: "hdfcbank.net",
      status: "checked",
      error: null,
      fileName: "statement.pdf",
      // 01:30 on the 2nd in India.
      receivedDay: "2026-12-02",
      accountId,
      accountName: `Sample savings ${accountId}`,
      accountLast4: "1234",
      periodStart: "2026-11-01",
      periodEnd: "2026-11-30",
      closing: 1_475_000,
      booksOnly: 0,
      lost: 0,
      mailboxRemoved: false,
      counts: {
        // All three linked rows are 500 paise against 100 on the statement.
        linkedToReview: 3,
        matched: 2,
        added: 1,
        unclear: 1,
        beforeTracking: 1,
        dismissed: 1,
        addedToReview: 0,
      },
    });
    const second = await listStatements(person.id, { limit: 1, offset: 1 });
    expect(second.statements.map((s) => s.id)).toEqual([newer]);
    expect(second.total).toBe(2);
  });

  it("caps the rows", async () => {
    const person = await seedPerson();
    const mailboxId = await seedMailbox(person);
    await db.insert(financeStatements).values(
      Array.from({ length: 11 }, (_, i) => ({
        id: newFinanceStatementId(),
        userId: person.id,
        mailboxId,
        gmailMessageId: String(i),
        partId: "1",
        fileName: "statement.pdf",
        receivedAt: new Date(),
        status: "checked" as const,
      })),
    );
    const list = await listStatements(person.id, { limit: 1000, offset: 0 });
    expect(list.statements).toHaveLength(10);
    expect(list.total).toBe(11);
  });

  it("names the statements that need the owner, and what to do", async () => {
    const person = await seedPerson();
    const source = await seedSource(person);
    const needing = [
      "needs_password",
      "needs_account",
      "unreadable",
      "not_balanced",
      "failed",
    ] as const;
    for (const status of needing) {
      await seedStatement(person, source, status, { error: `why ${status}` });
    }
    for (const status of ["reading", "checked", "duplicate"] as const) {
      await seedStatement(person, source, status);
    }
    // Nothing can be done for these two.
    await seedStatement(person, null, "failed");
    await seedStatement(person, source, "failed", { mailboxId: null });
    await seedStatement(await seedPerson(), null, "failed");

    const problems = await statementProblems(person.id);
    expect(problems.map((p) => p.status).sort()).toEqual([...needing].sort());
    for (const problem of problems) {
      expect(problem).toMatchObject({
        ruleName: "hdfcbank.net",
        sourceId: source,
        fileName: "statement.pdf",
        error: `why ${problem.status}`,
      });
      expect(problem.fix.length).toBeGreaterThan(10);
    }
    expect(new Set(problems.map((p) => p.fix)).size).toBe(needing.length);
  });
});
