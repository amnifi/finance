import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  reconcileAccount,
  saveTransaction,
  setTransactionStatus,
  setTransactionsStatus,
} from "@/app/app/finance/actions";
import { saveTransactionSheet } from "@/app/app/finance/batch-actions";
import {
  applyTransactionScope,
  previewTransactionScope,
  setAccountDefaultScope,
  setAccountShare,
  setFamilyDefault,
} from "@/app/app/finance/scope-actions";
import { actAs } from "@/lib/actions";
import { db } from "@/lib/db";
import { auditLogs } from "@/lib/db/schema/audit";
import { member, organization, user } from "@/lib/db/schema/auth";
import {
  type FinanceMailbox,
  financeAccountShare,
  financeAccounts,
  financePreferences,
  financeTransactions,
} from "@/lib/db/schema/finance";
import { listFamilyTransactions } from "@/lib/family/finance-queries";
import { deleteFamily, removeMember } from "@/lib/family/service";
import { newFinanceAccountId, newFinanceTransactionId } from "@/lib/ids";
import { loadFamilyScope } from "./family-scope";
import { emptySyncStats, runQueries } from "./mail-automation";
import { importMail } from "./mail-importer";
import { loadFinance } from "./queries";
import { NEEDS_CHOICE_MESSAGE } from "./scope";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("./mail-importer", () => ({ importMail: vi.fn() }));

type Person = typeof user.$inferSelect;

/** A site admin, so every Finance gate opens without grants to seed. */
async function seedUser(): Promise<Person> {
  const id = randomUUID();
  const [row] = await db
    .insert(user)
    .values({
      id,
      name: `Person ${id.slice(0, 4)}`,
      email: `${id}@example.com`,
      emailVerified: true,
      role: "admin",
    })
    .returning();
  return row;
}

async function seedFamily(name = "The Smiths") {
  const owner = await seedUser();
  const [family] = await db
    .insert(organization)
    .values({ id: randomUUID(), name, slug: `family-${randomUUID()}` })
    .returning();
  await join(family.id, owner, "owner");
  return { owner, familyId: family.id };
}

async function join(
  familyId: string,
  person: Person,
  role: "owner" | "member" = "member",
) {
  await db.insert(member).values({
    id: randomUUID(),
    organizationId: familyId,
    userId: person.id,
    role,
  });
}

async function seedAccount(
  owner: Person,
  options: {
    defaultScope?: "personal" | "family" | null;
    type?: "savings" | "credit_card";
    balance?: number;
  } = {},
) {
  const id = newFinanceAccountId();
  await db.insert(financeAccounts).values({
    id,
    userId: owner.id,
    type: options.type ?? "savings",
    name: "Main",
    balance: options.balance ?? 100_000,
    defaultScope: options.defaultScope ?? null,
  });
  return id;
}

async function setPreference(
  owner: Person,
  familyDefault: "family" | "personal" | "ask",
) {
  await db.insert(financePreferences).values({
    userId: owner.id,
    largeSpendThreshold: 500_000,
    budgetAlertPercent: 80,
    smallSpendThreshold: 30_000,
    familyDefault,
  });
}

function spendForm(accountId: string, extra: Record<string, string> = {}) {
  const data = new FormData();
  const values: Record<string, string> = {
    type: "transaction",
    direction: "debit",
    amount: "250.00",
    occurredAt: "2026-11-01T10:00",
    description: "Groceries",
    accountId,
    ...extra,
  };
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

async function row(id: string) {
  const [found] = await db
    .select()
    .from(financeTransactions)
    .where(eq(financeTransactions.id, id));
  return found;
}

async function balance(accountId: string) {
  const [found] = await db
    .select({ balance: financeAccounts.balance })
    .from(financeAccounts)
    .where(eq(financeAccounts.id, accountId));
  return found.balance;
}

async function newestRow(owner: Person) {
  const rows = await db
    .select()
    .from(financeTransactions)
    .where(eq(financeTransactions.userId, owner.id));
  return rows[rows.length - 1];
}

/** A row waiting for review, as the Gmail importer leaves it. */
async function pendingRow(
  owner: Person,
  accountId: string,
  over: Partial<typeof financeTransactions.$inferInsert> = {},
) {
  const id = newFinanceTransactionId();
  await db.insert(financeTransactions).values({
    id,
    userId: owner.id,
    accountId,
    type: "transaction",
    direction: "debit",
    amount: 25_000,
    occurredAt: new Date("2026-11-01T10:00:00Z"),
    description: `Pending ${id.slice(-4)}`,
    status: "needs_review",
    source: "gmail",
    ...over,
  });
  return id;
}

async function audits(action: string) {
  return (await db.select().from(auditLogs)).filter((r) => r.action === action);
}

beforeEach(() => vi.mocked(importMail).mockReset());

describe("saving a transaction", () => {
  it("shares spending with the family when the preference says so, without double-posting", async () => {
    const { owner, familyId } = await seedFamily();
    const account = await seedAccount(owner);
    await setPreference(owner, "family");

    const result = await actAs(owner, () =>
      saveTransaction(spendForm(account)),
    );
    expect(result.ok).toBe(true);
    const saved = await newestRow(owner);
    expect(saved).toMatchObject({
      scope: "family",
      sharedFamilyId: familyId,
      status: "confirmed",
    });
    expect(await balance(account)).toBe(100_000 - 25_000);
  });

  it("asks when the preference is Ask each time, and an explicit scope answers", async () => {
    const { owner } = await seedFamily();
    const account = await seedAccount(owner);

    const asked = await actAs(owner, () => saveTransaction(spendForm(account)));
    expect(asked).toEqual({ ok: false, error: NEEDS_CHOICE_MESSAGE });
    expect(await db.select().from(financeTransactions)).toHaveLength(0);
    expect(await balance(account)).toBe(100_000);

    const answered = await actAs(owner, () =>
      saveTransaction(spendForm(account, { scope: "personal" })),
    );
    expect(answered.ok).toBe(true);
    expect((await newestRow(owner)).scope).toBe("personal");
  });

  it("follows the account's default before the preference, and an explicit choice before both", async () => {
    const { owner } = await seedFamily();
    await setPreference(owner, "personal");
    const shared = await seedAccount(owner, { defaultScope: "family" });

    await actAs(owner, () => saveTransaction(spendForm(shared)));
    expect((await newestRow(owner)).scope).toBe("family");

    await actAs(owner, () =>
      saveTransaction(spendForm(shared, { scope: "personal" })),
    );
    expect((await newestRow(owner)).scope).toBe("personal");
  });

  it("keeps transfers, card bills and money in Personal, and refuses an explicit Family for them", async () => {
    const { owner } = await seedFamily();
    await setPreference(owner, "family");
    const from = await seedAccount(owner);
    const to = await seedAccount(owner);
    const card = await seedAccount(owner, { type: "credit_card", balance: 0 });

    const transfer = await actAs(owner, () =>
      saveTransaction(
        spendForm(from, { type: "transfer", settledAccountId: to }),
      ),
    );
    expect(transfer.ok).toBe(true);
    expect((await newestRow(owner)).scope).toBe("personal");

    const bill = await actAs(owner, () =>
      saveTransaction(
        spendForm(from, { type: "bill_settlement", settledAccountId: card }),
      ),
    );
    expect(bill.ok).toBe(true);
    expect((await newestRow(owner)).scope).toBe("personal");

    const income = await actAs(owner, () =>
      saveTransaction(spendForm(from, { direction: "credit" })),
    );
    expect(income.ok).toBe(true);
    expect((await newestRow(owner)).scope).toBe("personal");

    const refused = await actAs(owner, () =>
      saveTransaction(
        spendForm(from, {
          type: "transfer",
          settledAccountId: to,
          scope: "family",
        }),
      ),
    );
    expect(refused).toMatchObject({ ok: false });
  });

  it("saves Personal for someone in no family and refuses an explicit Family", async () => {
    const loner = await seedUser();
    const account = await seedAccount(loner);
    await actAs(loner, () => saveTransaction(spendForm(account)));
    expect((await newestRow(loner)).scope).toBe("personal");
    const refused = await actAs(loner, () =>
      saveTransaction(spendForm(account, { scope: "family" })),
    );
    expect(refused).toMatchObject({ ok: false });
  });

  it("keeps a confirmed row's scope and family on edit, and rebinds only on an explicit mark after a move", async () => {
    const { owner, familyId } = await seedFamily();
    const account = await seedAccount(owner);
    await actAs(owner, () =>
      saveTransaction(spendForm(account, { scope: "family" })),
    );
    const saved = await newestRow(owner);
    expect(saved.sharedFamilyId).toBe(familyId);

    // The owner moves to another family.
    await db.delete(member).where(eq(member.userId, owner.id));
    const other = await seedFamily("Next door");
    await join(other.familyId, owner);

    await setPreference(owner, "personal");
    const edited = await actAs(owner, () =>
      saveTransaction(
        spendForm(account, { id: saved.id, description: "Renamed" }),
      ),
    );
    expect(edited.ok).toBe(true);
    expect(await row(saved.id)).toMatchObject({
      scope: "family",
      sharedFamilyId: familyId,
      description: "Renamed",
    });

    await actAs(owner, () =>
      saveTransaction(spendForm(account, { id: saved.id, scope: "family" })),
    );
    expect((await row(saved.id)).sharedFamilyId).toBe(other.familyId);
  });

  it("resolves a row coming back from review through the rule", async () => {
    const { owner } = await seedFamily();
    const account = await seedAccount(owner);
    const pending = await pendingRow(owner, account);
    const asked = await actAs(owner, () =>
      saveTransaction(spendForm(account, { id: pending })),
    );
    expect(asked).toEqual({ ok: false, error: NEEDS_CHOICE_MESSAGE });
    expect((await row(pending)).status).toBe("needs_review");
  });
});

describe("confirming from review", () => {
  it("asks for a choice on one row, and a reopened row goes back to Personal", async () => {
    const { owner } = await seedFamily();
    const account = await seedAccount(owner);
    const id = await pendingRow(owner, account);

    expect(
      await actAs(owner, () => setTransactionStatus(id, "confirmed")),
    ).toEqual({ ok: false, error: NEEDS_CHOICE_MESSAGE });
    expect(await balance(account)).toBe(100_000);

    await actAs(owner, () => setTransactionStatus(id, "confirmed", "family"));
    expect((await row(id)).scope).toBe("family");
    expect(await balance(account)).toBe(100_000 - 25_000);

    await actAs(owner, () => setTransactionStatus(id, "needs_review"));
    expect(await row(id)).toMatchObject({
      scope: "personal",
      sharedFamilyId: null,
    });
    expect(await balance(account)).toBe(100_000);
  });

  it("refuses a bulk confirm that leaves rows to ask about, naming how many", async () => {
    const { owner } = await seedFamily();
    const account = await seedAccount(owner);
    const a = await pendingRow(owner, account);
    const b = await pendingRow(owner, account);

    const refused = await actAs(owner, () =>
      setTransactionsStatus([a, b], "confirmed"),
    );
    expect(refused).toMatchObject({
      ok: false,
      error: expect.stringMatching(/^2 of these need/),
    });
    expect((await row(a)).status).toBe("needs_review");
    expect(await balance(account)).toBe(100_000);

    const answered = await actAs(owner, () =>
      setTransactionsStatus([a, b], "confirmed", "family"),
    );
    expect(answered).toMatchObject({ ok: true, data: { changed: 2 } });
    expect((await row(a)).scope).toBe("family");
  });

  it("uses an answer only for rows that needed asking, never over an account default", async () => {
    const { owner } = await seedFamily();
    const mine = await seedAccount(owner, { defaultScope: "personal" });
    const open = await seedAccount(owner);
    const kept = await pendingRow(owner, mine);
    const asked = await pendingRow(owner, open);
    const transfer = await pendingRow(owner, open, {
      type: "transfer",
      settledAccountId: mine,
    });

    const result = await actAs(owner, () =>
      setTransactionsStatus([kept, asked, transfer], "confirmed", "family"),
    );
    expect(result).toMatchObject({ ok: true, data: { changed: 3 } });
    expect((await row(kept)).scope).toBe("personal");
    expect((await row(asked)).scope).toBe("family");
    expect((await row(transfer)).scope).toBe("personal");
  });
});

describe("the batch sheet", () => {
  const sheetRow = (accountId: string) => ({
    date: "2026-11-02",
    type: "transaction" as const,
    direction: "debit" as const,
    amount: 12_000,
    accountId,
    settledAccountId: null,
    categoryId: null,
    description: "Milk",
    counterparty: null,
    notes: null,
    currency: "INR",
  });

  it("refuses a new spending row that has to be asked, and a scope answers it", async () => {
    const { owner, familyId } = await seedFamily();
    const account = await seedAccount(owner);
    const changes = [{ key: 1, row: sheetRow(account) }];

    const refused = await actAs(owner, () =>
      saveTransactionSheet(changes, [], true),
    );
    expect(refused).toMatchObject({
      ok: false,
      rowErrors: { 1: NEEDS_CHOICE_MESSAGE },
    });
    expect(await balance(account)).toBe(100_000);

    const saved = await actAs(owner, () =>
      saveTransactionSheet(changes, [], true, "family"),
    );
    expect(saved).toMatchObject({ ok: true, created: 1 });
    expect(await newestRow(owner)).toMatchObject({
      scope: "family",
      sharedFamilyId: familyId,
    });
    expect(await balance(account)).toBe(100_000 - 12_000);
  });

  it("keeps an edited row's scope, and its review status", async () => {
    const { owner, familyId } = await seedFamily();
    const account = await seedAccount(owner);
    await actAs(owner, () =>
      saveTransaction(spendForm(account, { scope: "family" })),
    );
    const saved = await newestRow(owner);
    const result = await actAs(owner, () =>
      saveTransactionSheet(
        [
          {
            key: 1,
            id: saved.id,
            row: { ...sheetRow(account), amount: 30_000 },
          },
        ],
        [],
        true,
      ),
    );
    expect(result).toMatchObject({ ok: true, updated: 1 });
    expect(await row(saved.id)).toMatchObject({
      scope: "family",
      sharedFamilyId: familyId,
      amount: 30_000,
    });
  });
});

describe("Gmail auto-confirm", () => {
  const mailbox = { id: "mb1" };
  const query = {
    id: "q1",
    name: "Alerts",
    gmailQuery: "from:bank.example",
    autoConfirm: true,
    senders: ["bank.example"],
  };
  const found = (ids: string[]) => ({
    scanned: ids.length,
    imported: ids.length,
    skipped: 0,
    failed: 0,
    alreadyRead: 0,
    more: false,
    transactionIds: ids,
    verifiedSenders: Object.fromEntries(
      ids.map((id) => [id, "alerts@bank.example"]),
    ),
    error: null,
  });

  async function runFor(owner: Person, ids: string[]) {
    vi.mocked(importMail).mockResolvedValueOnce(found(ids));
    const stats = emptySyncStats();
    await runQueries(
      { ...mailbox, userId: owner.id } as FinanceMailbox,
      [query],
      stats,
    );
    return stats;
  }

  it("leaves a row pending when the answer would be Ask each time", async () => {
    const { owner } = await seedFamily();
    const account = await seedAccount(owner);
    const id = await pendingRow(owner, account);
    const stats = await runFor(owner, [id]);
    expect(stats.confirmed).toBe(0);
    expect((await row(id)).status).toBe("needs_review");
    expect(await balance(account)).toBe(100_000);
  });

  it("confirms with the account's default, or Personal without a family", async () => {
    const { owner, familyId } = await seedFamily();
    const shared = await seedAccount(owner, { defaultScope: "family" });
    const id = await pendingRow(owner, shared);
    await runFor(owner, [id]);
    expect(await row(id)).toMatchObject({
      status: "confirmed",
      scope: "family",
      sharedFamilyId: familyId,
    });

    const loner = await seedUser();
    const account = await seedAccount(loner);
    const lonely = await pendingRow(loner, account);
    await runFor(loner, [lonely]);
    expect(await row(lonely)).toMatchObject({
      status: "confirmed",
      scope: "personal",
    });
  });
});

describe("reclassifying", () => {
  async function confirmed(owner: Person, account: string, count = 1) {
    const ids: string[] = [];
    for (let i = 0; i < count; i++) {
      await actAs(owner, () =>
        saveTransaction(spendForm(account, { scope: "personal" })),
      );
      ids.push((await newestRow(owner)).id);
    }
    return ids;
  }

  it("previews without changing anything, then applies without touching a balance", async () => {
    const { owner, familyId } = await seedFamily();
    const account = await seedAccount(owner);
    const [a, b] = await confirmed(owner, account, 2);
    const waiting = await pendingRow(owner, account);
    await db
      .update(financeTransactions)
      .set({ scope: "family", sharedFamilyId: familyId })
      .where(eq(financeTransactions.id, b));
    const income = newFinanceTransactionId();
    await db.insert(financeTransactions).values({
      id: income,
      userId: owner.id,
      accountId: account,
      direction: "credit",
      amount: 10_000,
      occurredAt: new Date(),
      description: "Refund",
    });
    const before = await balance(account);

    const preview = await actAs(owner, () =>
      previewTransactionScope([a, b, waiting, income], "family"),
    );
    expect(preview).toEqual({
      ok: true,
      data: {
        target: "family",
        willChange: 1,
        notSpending: 1,
        notConfirmed: 1,
        already: 1,
        missing: 0,
        audience: { familyName: "The Smiths", memberCount: 1 },
        familyId,
      },
    });
    expect((await row(a)).scope).toBe("personal");

    const applied = await actAs(owner, () =>
      applyTransactionScope([a, b, waiting, income], "family", familyId),
    );
    expect(applied).toMatchObject({ ok: true, data: { willChange: 1 } });
    expect(await row(a)).toMatchObject({
      scope: "family",
      sharedFamilyId: familyId,
    });
    expect((await row(waiting)).scope).toBe("personal");
    expect((await row(income)).scope).toBe("personal");
    expect(await balance(account)).toBe(before);
    expect(await audits("finance.transaction.scope_changed")).toHaveLength(1);

    await actAs(owner, () => applyTransactionScope([a], "personal"));
    expect(await row(a)).toMatchObject({
      scope: "personal",
      sharedFamilyId: null,
    });
    expect(await balance(account)).toBe(before);
  });

  it("rebinds a row shared with an earlier family only when re-marked", async () => {
    const { owner, familyId } = await seedFamily();
    const account = await seedAccount(owner);
    const [id] = await confirmed(owner, account);
    await actAs(owner, () => applyTransactionScope([id], "family", familyId));
    await db.delete(member).where(eq(member.userId, owner.id));
    const other = await seedFamily("Next door");
    await join(other.familyId, owner);
    expect((await row(id)).sharedFamilyId).toBe(familyId);

    await actAs(owner, () =>
      applyTransactionScope([id], "family", other.familyId),
    );
    expect((await row(id)).sharedFamilyId).toBe(other.familyId);
  });

  it("applies Family only to the family that was previewed", async () => {
    const { owner, familyId } = await seedFamily();
    const account = await seedAccount(owner);
    const [id] = await confirmed(owner, account);
    const preview = await actAs(owner, () =>
      previewTransactionScope([id], "family"),
    );
    expect(preview).toMatchObject({ ok: true, data: { familyId } });

    // The owner moves to another family between preview and confirm.
    await db.delete(member).where(eq(member.userId, owner.id));
    const other = await seedFamily("Next door");
    await join(other.familyId, owner);

    const stale = await actAs(owner, () =>
      applyTransactionScope([id], "family", familyId),
    );
    expect(stale).toEqual({
      ok: false,
      error: "Your family changed — preview again.",
    });
    // A confirmation that names no family is refused too.
    expect(
      await actAs(owner, () => applyTransactionScope([id], "family")),
    ).toMatchObject({ ok: false });
    expect((await row(id)).scope).toBe("personal");

    const fresh = await actAs(owner, () =>
      applyTransactionScope([id], "family", other.familyId),
    );
    expect(fresh.ok).toBe(true);
    expect((await row(id)).sharedFamilyId).toBe(other.familyId);
  });

  it("refuses Family outside a family, over 50 rows, and other people's rows", async () => {
    const loner = await seedUser();
    const account = await seedAccount(loner);
    const [id] = await confirmed(loner, account);
    expect(
      await actAs(loner, () => applyTransactionScope([id], "family")),
    ).toMatchObject({ ok: false });

    const { owner, familyId } = await seedFamily();
    const many = Array.from({ length: 51 }, (_, i) => `t${i}`);
    expect(
      await actAs(owner, () => previewTransactionScope(many, "family")),
    ).toMatchObject({ ok: false });
    const theirs = await actAs(owner, () =>
      previewTransactionScope([id], "family"),
    );
    expect(theirs).toMatchObject({
      ok: true,
      data: { willChange: 0, missing: 1 },
    });
    await actAs(owner, () => applyTransactionScope([id], "family", familyId));
    expect((await row(id)).scope).toBe("personal");
  });
});

describe("balance adjustments", () => {
  async function reconciled() {
    const { owner, familyId } = await seedFamily();
    const account = await seedAccount(owner, { defaultScope: "family" });
    await setPreference(owner, "family");
    const form = new FormData();
    form.set("id", account);
    form.set("actual", "800");
    const result = await actAs(owner, () => reconcileAccount(form));
    expect(result.ok).toBe(true);
    const adjustment = await newestRow(owner);
    return { owner, familyId, account, adjustment };
  }

  it("marks a balance check's row, and it never counts as shareable spending", async () => {
    const { owner, familyId, adjustment } = await reconciled();
    expect(adjustment).toMatchObject({
      balanceCheck: true,
      direction: "debit",
      status: "confirmed",
      scope: "personal",
    });

    const preview = await actAs(owner, () =>
      previewTransactionScope([adjustment.id], "family"),
    );
    expect(preview).toMatchObject({
      ok: true,
      data: { willChange: 0, notSpending: 1 },
    });
    await actAs(owner, () =>
      applyTransactionScope([adjustment.id], "family", familyId),
    );
    expect((await row(adjustment.id)).scope).toBe("personal");

    // An explicit Family on its edit is refused; a plain edit stays Personal.
    const edit = (extra: Record<string, string>) =>
      spendForm(adjustment.accountId as string, {
        id: adjustment.id,
        amount: "200.00",
        description: adjustment.description,
        ...extra,
      });
    expect(
      await actAs(owner, () => saveTransaction(edit({ scope: "family" }))),
    ).toMatchObject({ ok: false });
    expect(await actAs(owner, () => saveTransaction(edit({})))).toMatchObject({
      ok: true,
    });
    expect(await row(adjustment.id)).toMatchObject({
      scope: "personal",
      balanceCheck: true,
    });
  });

  it("stays out of the Family book even if a row were marked Family", async () => {
    const { owner, familyId, adjustment } = await reconciled();
    await db
      .update(financeTransactions)
      .set({ scope: "family", sharedFamilyId: familyId })
      .where(eq(financeTransactions.id, adjustment.id));
    const list = await listFamilyTransactions(owner);
    expect(list.ok && list.data.items).toEqual([]);
  });

  it("is returned to Personal by the migration, which marks only recognisable rows", async () => {
    const { owner, familyId } = await seedFamily();
    const account = await seedAccount(owner);
    const base = {
      userId: owner.id,
      accountId: account,
      type: "transaction" as const,
      amount: 10_000,
      occurredAt: new Date("2026-11-01T10:00:00Z"),
      scope: "family" as const,
      sharedFamilyId: familyId,
    };
    const rows = {
      gap: {
        description: "Balance check: spending not recorded",
        direction: "debit" as const,
        balanceAfter: 5_000,
      },
      found: {
        description: "Balance check: money not recorded",
        direction: "credit" as const,
        balanceAfter: 5_000,
      },
      typed: {
        description: "Balance check: spending not recorded",
        direction: "debit" as const,
        balanceAfter: null,
      },
      wrongWay: {
        description: "Balance check: money not recorded",
        direction: "debit" as const,
        balanceAfter: 5_000,
      },
      gmail: {
        description: "Balance check: spending not recorded",
        direction: "debit" as const,
        balanceAfter: 5_000,
        source: "gmail" as const,
      },
      ordinary: {
        description: "Groceries",
        direction: "debit" as const,
        balanceAfter: 5_000,
      },
    };
    const ids: Record<string, string> = {};
    for (const [name, values] of Object.entries(rows)) {
      ids[name] = newFinanceTransactionId();
      await db
        .insert(financeTransactions)
        .values({ id: ids[name], ...base, ...values });
    }

    // The migration's backfill step, replayed (the test database is already
    // migrated, so only the data step can be run again).
    const step = readFileSync("drizzle/0057_finance_balance_check.sql", "utf8")
      .split("--> statement-breakpoint")
      .map((part) => part.trim())
      .find((part) => part.includes("UPDATE"));
    await db.execute(step as never);

    const marked = async (name: string) => {
      const found = await row(ids[name]);
      return [found.balanceCheck, found.scope, found.sharedFamilyId];
    };
    expect(await marked("gap")).toEqual([true, "personal", null]);
    expect(await marked("found")).toEqual([true, "personal", null]);
    for (const name of ["typed", "wrongWay", "gmail", "ordinary"]) {
      expect(await marked(name)).toEqual([false, "family", familyId]);
    }
  });
});

describe("account sharing", () => {
  async function setup() {
    const { owner, familyId } = await seedFamily();
    const wife = await seedUser();
    const son = await seedUser();
    await join(familyId, wife);
    await join(familyId, son);
    const account = await seedAccount(owner);
    return { owner, wife, son, familyId, account };
  }
  const grants = (accountId: string) =>
    db
      .select()
      .from(financeAccountShare)
      .where(eq(financeAccountShare.accountId, accountId));

  it("grants, partially edits and removes access", async () => {
    const { owner, wife, account, familyId } = await setup();
    expect(
      (
        await actAs(owner, () =>
          setAccountShare(account, wife.id, { level: "view" }),
        )
      ).ok,
    ).toBe(true);
    expect(await grants(account)).toEqual([
      expect.objectContaining({
        granteeId: wife.id,
        familyId,
        level: "view",
        showBalance: false,
      }),
    ]);

    await actAs(owner, () =>
      setAccountShare(account, wife.id, { level: "use", showBalance: true }),
    );
    // Omitted showBalance keeps what the grant has.
    await actAs(owner, () =>
      setAccountShare(account, wife.id, { level: "view" }),
    );
    expect(await grants(account)).toEqual([
      expect.objectContaining({ level: "view", showBalance: true }),
    ]);

    await actAs(owner, () =>
      setAccountShare(account, wife.id, { level: "hidden" }),
    );
    expect(await grants(account)).toEqual([]);
    // Fresh grant: the balance starts off again.
    await actAs(owner, () =>
      setAccountShare(account, wife.id, { level: "view" }),
    );
    expect((await grants(account))[0].showBalance).toBe(false);
  });

  it("refuses a balance on a hidden account, and writes audits without names or amounts", async () => {
    const { owner, wife, account } = await setup();
    expect(
      await actAs(owner, () =>
        setAccountShare(account, wife.id, {
          level: "hidden",
          showBalance: true,
        }),
      ),
    ).toMatchObject({ ok: false });
    await actAs(owner, () =>
      setAccountShare(account, wife.id, { level: "use", showBalance: true }),
    );
    const [entry] = await audits("finance.account.share_changed");
    expect(entry.metadata).toMatchObject({
      granteeId: wife.id,
      level: "use",
      showBalance: true,
    });
    expect(JSON.stringify(entry.metadata)).not.toContain(wife.name);
  });

  it("is for the account's owner, and only to current members of their family", async () => {
    const { owner, wife, account } = await setup();
    const stranger = await seedUser();
    const other = await seedFamily();

    expect(
      await actAs(owner, () =>
        setAccountShare(account, stranger.id, { level: "view" }),
      ),
    ).toMatchObject({ ok: false });
    expect(
      await actAs(owner, () =>
        setAccountShare(account, other.owner.id, { level: "view" }),
      ),
    ).toMatchObject({ ok: false });
    expect(
      await actAs(owner, () =>
        setAccountShare(account, owner.id, { level: "view" }),
      ),
    ).toMatchObject({ ok: false });
    // Not the owner of the account: a family admin gets no special right.
    expect(
      await actAs(wife, () =>
        setAccountShare(account, owner.id, { level: "view" }),
      ),
    ).toMatchObject({ ok: false });
    expect(await grants(account)).toEqual([]);
  });

  it("sets an account's default scope for its owner only, and the family default", async () => {
    const { owner, wife, account } = await setup();
    expect(
      (await actAs(owner, () => setAccountDefaultScope(account, "family"))).ok,
    ).toBe(true);
    const [stored] = await db
      .select()
      .from(financeAccounts)
      .where(eq(financeAccounts.id, account));
    expect(stored.defaultScope).toBe("family");
    expect(
      await actAs(wife, () => setAccountDefaultScope(account, null)),
    ).toMatchObject({ ok: false });
    await actAs(owner, () => setAccountDefaultScope(account, null));
    const [cleared] = await db
      .select()
      .from(financeAccounts)
      .where(eq(financeAccounts.id, account));
    expect(cleared.defaultScope).toBeNull();

    await actAs(owner, () => setFamilyDefault("family"));
    await actAs(owner, () => setFamilyDefault("personal"));
    const [prefs] = await db
      .select()
      .from(financePreferences)
      .where(eq(financePreferences.userId, owner.id));
    expect(prefs.familyDefault).toBe("personal");
  });

  it("reads a saved family default and account default back through loadFamilyScope", async () => {
    const { owner, account } = await setup();
    const read = async () => {
      const { accounts } = await loadFinance(owner.id);
      return loadFamilyScope(owner.id, accounts);
    };
    expect((await read())?.familyDefault).toBe("ask");

    expect((await actAs(owner, () => setFamilyDefault("family"))).ok).toBe(
      true,
    );
    await actAs(owner, () => setAccountDefaultScope(account, "personal"));
    const saved = await read();
    expect(saved?.familyDefault).toBe("family");
    expect(saved?.accountDefaults[account]).toBe("personal");

    await actAs(owner, () => setAccountDefaultScope(account, null));
    expect((await read())?.accountDefaults[account]).toBeNull();
    expect(
      await actAs(owner, () => setFamilyDefault("nonsense" as "family")),
    ).toMatchObject({ ok: false });
    expect((await read())?.familyDefault).toBe("family");
  });

  it("clears grants given to a member and by a member when they leave the family", async () => {
    const { owner, wife, son, account, familyId } = await setup();
    const wifeAccount = await seedAccount(wife);
    await actAs(owner, () =>
      setAccountShare(account, wife.id, { level: "view" }),
    );
    await actAs(owner, () =>
      setAccountShare(account, son.id, { level: "use" }),
    );
    await actAs(wife, () =>
      setAccountShare(wifeAccount, owner.id, { level: "view" }),
    );
    await actAs(wife, () =>
      setAccountShare(wifeAccount, son.id, { level: "view" }),
    );

    const removed = await removeMember(owner, wife.id);
    expect(removed.ok).toBe(true);
    const left = await db
      .select()
      .from(financeAccountShare)
      .where(eq(financeAccountShare.familyId, familyId));
    // Only the owner's grant to the son survives.
    expect(left).toEqual([
      expect.objectContaining({ accountId: account, granteeId: son.id }),
    ]);

    // Rejoining starts from nothing.
    await join(familyId, wife);
    expect(
      (await db.select().from(financeAccountShare)).filter(
        (g) => g.granteeId === wife.id,
      ),
    ).toEqual([]);
  });

  it("deleting the family removes every grant and returns its rows to Personal, keeping who spent them", async () => {
    const { owner, wife, account, familyId } = await setup();
    await actAs(owner, () =>
      setAccountShare(account, wife.id, { level: "use" }),
    );
    await actAs(owner, () =>
      saveTransaction(spendForm(account, { scope: "family" })),
    );
    const shared = await newestRow(owner);
    await db
      .update(financeTransactions)
      .set({ spentByUserId: wife.id })
      .where(eq(financeTransactions.id, shared.id));
    const balanceBefore = await balance(account);

    const result = await deleteFamily(owner);
    expect(result.ok).toBe(true);
    expect(await db.select().from(financeAccountShare)).toEqual([]);
    expect(await row(shared.id)).toMatchObject({
      scope: "personal",
      sharedFamilyId: null,
      spentByUserId: wife.id,
    });
    expect(await balance(account)).toBe(balanceBefore);
    expect(
      await db.select().from(organization).where(eq(organization.id, familyId)),
    ).toEqual([]);
  });
});

describe("the database check", () => {
  it("ties Family to a family id", async () => {
    const { owner } = await seedFamily();
    const account = await seedAccount(owner);
    const id = await pendingRow(owner, account);
    await expect(
      db
        .update(financeTransactions)
        .set({ scope: "family" })
        .where(eq(financeTransactions.id, id)),
    ).rejects.toMatchObject({ cause: { code: "23514" } });
    await expect(
      db
        .update(financeTransactions)
        .set({ sharedFamilyId: null, scope: "personal" })
        .where(and(eq(financeTransactions.id, id))),
    ).resolves.toBeDefined();
  });
});
