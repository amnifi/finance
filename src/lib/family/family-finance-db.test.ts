import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import {
  saveTransaction,
  setTransactionStatus,
  setTransactionsStatus,
} from "@/app/app/finance/actions";
import { setAccountShare } from "@/app/app/finance/scope-actions";
import { actAs } from "@/lib/actions";
import { db } from "@/lib/db";
import { auditLogs } from "@/lib/db/schema/audit";
import { member, organization, user } from "@/lib/db/schema/auth";
import {
  type FinanceAccountShareLevel,
  financeAccountShare,
  financeAccounts,
  financeCategories,
  financeTransactions,
} from "@/lib/db/schema/finance";
import { day } from "@/lib/finance/assistant-tools";
import { changeStatus } from "@/lib/finance/ledger";
import { holdReason } from "@/lib/finance/mail-automation";
import { PERSONAL } from "@/lib/finance/scope";
import {
  newFinanceAccountId,
  newFinanceCategoryId,
  newFinanceTransactionId,
} from "@/lib/ids";
import {
  familyTotals,
  getFamilyTransaction,
  listFamilyTransactions,
  listSharedAccounts,
} from "./finance-queries";
import { deleteFamily, leaveFamily, removeMember } from "./service";
import {
  approveSpend,
  editPendingSpend,
  listMyPendingSpends,
  listSpendsAwaitingMe,
  rejectSpend,
  spendVersion,
  submitSpend,
  withdrawPendingSpend,
} from "./spend-service";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

type Person = typeof user.$inferSelect;

async function seedUser(
  name = "Person",
  role: "admin" | "user" = "admin",
): Promise<Person> {
  const id = randomUUID();
  const [row] = await db
    .insert(user)
    .values({
      id,
      name: `${name} Test`,
      email: `${id}@example.com`,
      emailVerified: true,
      // A site admin holds every app, so Finance opens without grants.
      role,
    })
    .returning();
  return row;
}

async function seedFamily(owner: Person) {
  const [family] = await db
    .insert(organization)
    .values({
      id: randomUUID(),
      name: "Family",
      slug: `family-${randomUUID()}`,
    })
    .returning();
  await join(family.id, owner, "owner");
  return family.id;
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

async function seedAccount(owner: Person, balance = 1_000_000, name = "Main") {
  const id = newFinanceAccountId();
  await db
    .insert(financeAccounts)
    .values({ id, userId: owner.id, type: "savings", name, balance });
  return id;
}

async function grant(
  familyId: string,
  accountId: string,
  grantee: Person,
  level: FinanceAccountShareLevel,
  showBalance = false,
) {
  await db
    .insert(financeAccountShare)
    .values({ familyId, accountId, granteeId: grantee.id, level, showBalance });
}

async function category(owner: Person, name: string) {
  const id = newFinanceCategoryId();
  await db
    .insert(financeCategories)
    .values({ id, userId: owner.id, kind: "expense", name });
  return id;
}

/** Confirmed Family spending as a finished row, with private fields filled. */
async function familySpend(
  owner: Person,
  familyId: string,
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
    occurredAt: new Date("2026-11-10T06:00:00Z"),
    description: "Groceries",
    counterparty: "SECRET-PAYEE",
    reference: `SECRET-REF-${id}`,
    notes: "SECRET-NOTE",
    balanceAfter: 777_777,
    status: "confirmed",
    scope: "family",
    sharedFamilyId: familyId,
    ...over,
  });
  return id;
}

async function balance(accountId: string) {
  const [row] = await db
    .select({ balance: financeAccounts.balance })
    .from(financeAccounts)
    .where(eq(financeAccounts.id, accountId));
  return row.balance;
}

async function rowOf(id: string) {
  const [row] = await db
    .select()
    .from(financeTransactions)
    .where(eq(financeTransactions.id, id));
  return row;
}

/** What an owner reading the pending list would be handed for this spend. */
async function versionOf(id: string) {
  const row = await rowOf(id);
  return row ? spendVersion(row) : "gone";
}

async function audits(action: string) {
  return (await db.select().from(auditLogs)).filter((r) => r.action === action);
}

/** An owner, a submitter with Can use and a viewer with Can see, one family. */
async function household() {
  const owner = await seedUser("Olive");
  const submitter = await seedUser("Sam");
  const viewer = await seedUser("Vee");
  const outsider = await seedUser("Hana");
  const familyId = await seedFamily(owner);
  await join(familyId, submitter);
  await join(familyId, viewer);
  const accountId = await seedAccount(owner);
  await grant(familyId, accountId, submitter, "use");
  await grant(familyId, accountId, viewer, "view");
  return { owner, submitter, viewer, outsider, familyId, accountId };
}

const SPEND = { amount: 120.5, date: "2026-11-12", description: "Milk" };

// ---------------------------------------------------------------------------
// reads
// ---------------------------------------------------------------------------

describe("the Family book", () => {
  it("shows confirmed family spending to the family and nobody else's", async () => {
    const a = await household();
    const rowA = await familySpend(a.owner, a.familyId, a.accountId);

    const otherOwner = await seedUser("Zed");
    const otherFamily = await seedFamily(otherOwner);
    const otherAccount = await seedAccount(otherOwner);
    const rowB = await familySpend(otherOwner, otherFamily, otherAccount, {
      description: "Other family",
    });

    const mine = await listFamilyTransactions(a.viewer);
    expect(mine.ok && mine.data.items.map((i) => i.id)).toEqual([rowA]);
    const theirs = await listFamilyTransactions(otherOwner);
    expect(theirs.ok && theirs.data.items.map((i) => i.id)).toEqual([rowB]);

    expect((await getFamilyTransaction(a.viewer, rowB)).ok).toBe(false);
    expect((await getFamilyTransaction(otherOwner, rowA)).ok).toBe(false);
  });

  it("never shows Personal, pending, review or ignored rows", async () => {
    const h = await household();
    await familySpend(h.owner, h.familyId, h.accountId, {
      scope: "personal",
      sharedFamilyId: null,
      description: "Personal",
    });
    for (const status of ["needs_review", "ignored"] as const) {
      await familySpend(h.owner, h.familyId, h.accountId, {
        status,
        scope: "personal",
        sharedFamilyId: null,
      });
    }
    await familySpend(h.owner, h.familyId, h.accountId, {
      status: "awaiting_approval",
      spentByUserId: h.submitter.id,
    });
    const income = await familySpend(h.owner, h.familyId, h.accountId, {
      direction: "credit",
    });

    const list = await listFamilyTransactions(h.viewer);
    expect(list.ok && list.data.items).toEqual([]);
    expect((await getFamilyTransaction(h.viewer, income)).ok).toBe(false);
    const totals = await familyTotals(h.viewer, { month: "2026-11" });
    expect(totals.ok && totals.data.total).toBe(0);
  });

  it("answers an impossible date with a field error, not a crash", async () => {
    const h = await household();
    for (const bad of ["2026-13-01", "2026-02-30", "2026-00-10"]) {
      expect(await listFamilyTransactions(h.viewer, { to: bad })).toEqual({
        ok: false,
        error: "Use YYYY-MM-DD for the end.",
      });
      expect(await listFamilyTransactions(h.viewer, { from: bad })).toEqual({
        ok: false,
        error: "Use YYYY-MM-DD for the start.",
      });
    }
    expect(
      (await listFamilyTransactions(h.viewer, { to: "2026-11-30" })).ok,
    ).toBe(true);
    // The tool's own schema turns it away before it gets here.
    expect(day.safeParse("2026-13-01").success).toBe(false);
    expect(day.safeParse("2026-11-30").success).toBe(true);
  });

  it("drops an ex-member's rows, and rows left bound to an old family", async () => {
    const h = await household();
    const id = await familySpend(h.owner, h.familyId, h.accountId);
    const mine = await familySpend(
      h.viewer,
      h.familyId,
      await seedAccount(h.viewer),
    );
    const ids = async () => {
      const list = await listFamilyTransactions(h.submitter);
      return list.ok ? list.data.items.map((i) => i.id).sort() : null;
    };
    expect(await ids()).toEqual([id, mine].sort());

    // The viewer leaves for another family: their row stays bound to the
    // first, so it is in neither book.
    await db.delete(member).where(eq(member.userId, h.viewer.id));
    const elsewhere = await seedFamily(h.viewer);
    expect(await ids()).toEqual([id]);
    const there = await listFamilyTransactions(h.viewer);
    expect(there.ok && there.data.items).toEqual([]);
    expect(elsewhere).not.toBe(h.familyId);

    // A removed reader reads nothing.
    await db.delete(member).where(eq(member.userId, h.submitter.id));
    expect((await listFamilyTransactions(h.submitter)).ok).toBe(false);
    expect((await getFamilyTransaction(h.submitter, id)).ok).toBe(false);
  });

  it("answers a direct id read from a non-member with not found", async () => {
    const h = await household();
    const id = await familySpend(h.owner, h.familyId, h.accountId);
    const missing = await getFamilyTransaction(h.outsider, id);
    const absent = await getFamilyTransaction(h.outsider, "ftx_nothing");
    expect(missing).toEqual({
      ok: false,
      error: "That transaction wasn't found.",
    });
    expect(absent).toEqual(missing);
    expect((await getFamilyTransaction(h.viewer, id)).ok).toBe(true);
  });

  it("needs the Finance app", async () => {
    const h = await household();
    await familySpend(h.owner, h.familyId, h.accountId);
    const plain = await seedUser("Pat", "user");
    await join(h.familyId, plain);
    expect((await listFamilyTransactions(plain)).ok).toBe(false);
    expect((await familyTotals(plain, { month: "2026-11" })).ok).toBe(false);
    expect((await listSharedAccounts(plain)).ok).toBe(false);
  });

  it("masks the account without a grant and names it with one", async () => {
    const h = await household();
    const id = await familySpend(h.owner, h.familyId, h.accountId);
    const hidden = await seedUser("Hid");
    await join(h.familyId, hidden);

    const seen = await getFamilyTransaction(h.viewer, id);
    expect(seen.ok && seen.data.account).toEqual({
      id: h.accountId,
      name: "Main",
      masked: false,
    });
    const masked = await getFamilyTransaction(hidden, id);
    expect(masked.ok && masked.data.account).toEqual({
      id: null,
      name: "Olive's account",
      masked: true,
    });
    const own = await getFamilyTransaction(h.owner, id);
    expect(own.ok && own.data.account.masked).toBe(false);
    expect(JSON.stringify(masked)).not.toContain(h.accountId);
    expect(JSON.stringify(masked)).not.toContain("Main");
  });

  it("returns a balance only where the grant switches it on", async () => {
    const h = await household();
    await db
      .update(financeAccountShare)
      .set({ showBalance: true })
      .where(eq(financeAccountShare.granteeId, h.viewer.id));

    const sub = await listSharedAccounts(h.submitter);
    expect(sub.ok && sub.data).toEqual([
      expect.objectContaining({
        accountId: h.accountId,
        level: "use",
        balance: null,
        owner: { id: h.owner.id, name: h.owner.name },
      }),
    ]);
    const view = await listSharedAccounts(h.viewer);
    expect(view.ok && view.data[0]).toMatchObject({
      level: "view",
      balance: 10_000,
    });
    // An owner who left takes their accounts out of the list.
    await db.delete(member).where(eq(member.userId, h.owner.id));
    const after = await listSharedAccounts(h.viewer);
    expect(after.ok && after.data).toEqual([]);
  });

  it("projects only what a view needs, with the category as a label", async () => {
    const h = await household();
    const food = await category(h.owner, "Groceries & food");
    const id = await familySpend(h.owner, h.familyId, h.accountId, {
      categoryId: food,
      spentByUserId: h.submitter.id,
    });
    const found = await getFamilyTransaction(h.viewer, id);
    if (!found.ok) throw new Error("expected a row");
    expect(Object.keys(found.data).sort()).toEqual(
      [
        "account",
        "amount",
        "categoryLabel",
        "date",
        "description",
        "id",
        "spender",
      ].sort(),
    );
    expect(Object.keys(found.data.spender).sort()).toEqual(["id", "name"]);
    expect(found.data).toMatchObject({
      amount: 250,
      date: "2026-11-10",
      categoryLabel: "Groceries & food",
      spender: { id: h.submitter.id },
    });
    const text = JSON.stringify([
      found,
      await listFamilyTransactions(h.viewer),
      await familyTotals(h.viewer, { month: "2026-11" }),
    ]);
    for (const forbidden of [
      "SECRET-PAYEE",
      "SECRET-REF",
      "SECRET-NOTE",
      "777777",
      "7777.77",
      food,
    ]) {
      expect(text).not.toContain(forbidden);
    }
  });

  it("totals confirmed spending by person and category label", async () => {
    const h = await household();
    const food = await category(h.owner, "Food");
    await familySpend(h.owner, h.familyId, h.accountId, { categoryId: food });
    await familySpend(h.owner, h.familyId, h.accountId, {
      categoryId: food,
      spentByUserId: h.submitter.id,
      amount: 10_000,
    });
    await familySpend(h.owner, h.familyId, h.accountId, {
      amount: 5_000,
      occurredAt: new Date("2026-10-30T06:00:00Z"),
    });
    await familySpend(h.owner, h.familyId, h.accountId, {
      status: "awaiting_approval",
      spentByUserId: h.submitter.id,
      amount: 999_900,
    });
    const totals = await familyTotals(h.viewer, { month: "2026-11" });
    if (!totals.ok) throw new Error("expected totals");
    expect(totals.data.total).toBe(350);
    expect(totals.data.byPerson).toEqual([
      { person: { id: h.owner.id, name: h.owner.name }, total: 250, count: 1 },
      {
        person: { id: h.submitter.id, name: h.submitter.name },
        total: 100,
        count: 1,
      },
    ]);
    expect(totals.data.byCategory).toEqual([
      { label: "Food", total: 350, count: 2 },
    ]);
  });

  it("filters by person, category, text and page", async () => {
    const h = await household();
    const food = await category(h.owner, "Food");
    for (let i = 0; i < 3; i++) {
      await familySpend(h.owner, h.familyId, h.accountId, {
        categoryId: i === 0 ? food : null,
        spentByUserId: i === 1 ? h.submitter.id : null,
        description: `Item ${i}`,
        occurredAt: new Date(`2026-11-0${i + 1}T06:00:00Z`),
      });
    }
    const pick = async (
      filters: Parameters<typeof listFamilyTransactions>[1],
    ) => {
      const result = await listFamilyTransactions(h.viewer, filters);
      return result.ok ? result.data.items.map((i) => i.description) : null;
    };
    expect(await pick({ memberId: h.submitter.id })).toEqual(["Item 1"]);
    expect(await pick({ categoryLabel: "Food" })).toEqual(["Item 0"]);
    expect(await pick({ categoryLabel: "Uncategorised" })).toEqual([
      "Item 2",
      "Item 1",
    ]);
    expect(await pick({ search: "item 2" })).toEqual(["Item 2"]);
    expect(await pick({ from: "2026-11-02", to: "2026-11-02" })).toEqual([
      "Item 1",
    ]);

    const first = await listFamilyTransactions(h.viewer, { limit: 2 });
    if (!first.ok) throw new Error("expected a page");
    expect(first.data.items).toHaveLength(2);
    const second = await listFamilyTransactions(h.viewer, {
      cursor: first.data.nextCursor,
      limit: 2,
    });
    expect(second.ok && second.data.items.map((i) => i.description)).toEqual([
      "Item 0",
    ]);
    expect(second.ok && second.data.nextCursor).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// pending spends
// ---------------------------------------------------------------------------

describe("submitting a spend", () => {
  it("needs Can use from a member of the same family", async () => {
    const h = await household();
    const accountId = h.accountId;
    const submit = (who: Person) => submitSpend(who, { accountId, ...SPEND });

    expect((await submit(h.viewer)).ok).toBe(false);
    expect((await submit(h.outsider)).ok).toBe(false);
    expect((await submit(h.owner)).ok).toBe(false);
    const hidden = await seedUser("Hid");
    await join(h.familyId, hidden);
    expect((await submit(hidden)).ok).toBe(false);
    expect(await audits("family.access.denied")).not.toHaveLength(0);

    const plain = await seedUser("Pat", "user");
    await join(h.familyId, plain);
    await grant(h.familyId, accountId, plain, "use");
    expect((await submit(plain)).ok).toBe(false);

    const result = await submit(h.submitter);
    if (!result.ok) throw new Error(result.error);
    expect(await rowOf(result.data.id)).toMatchObject({
      userId: h.owner.id,
      accountId,
      status: "awaiting_approval",
      scope: "family",
      sharedFamilyId: h.familyId,
      spentByUserId: h.submitter.id,
      categoryId: null,
      direction: "debit",
      type: "transaction",
      amount: 12_050,
    });
    expect(await balance(accountId)).toBe(1_000_000);
    expect(await audits("family.spend.submitted")).toHaveLength(1);
  });

  it("refuses bad input and accounts that take no spending", async () => {
    const h = await household();
    const base = { accountId: h.accountId, ...SPEND };
    for (const bad of [
      { amount: 0 },
      { amount: -1 },
      { amount: Number.NaN },
      { date: "2026-02-31" },
      { description: "   " },
    ]) {
      expect((await submitSpend(h.submitter, { ...base, ...bad })).ok).toBe(
        false,
      );
    }
    const loan = newFinanceAccountId();
    await db.insert(financeAccounts).values({
      id: loan,
      userId: h.owner.id,
      type: "loan",
      name: "Loan",
    });
    await grant(h.familyId, loan, h.submitter, "use");
    expect(
      (await submitSpend(h.submitter, { ...base, accountId: loan })).ok,
    ).toBe(false);
  });

  it("keeps pending rows out of the book and totals, and lists them to both sides", async () => {
    const h = await household();
    const result = await submitSpend(h.submitter, {
      accountId: h.accountId,
      ...SPEND,
    });
    if (!result.ok) throw new Error(result.error);

    const book = await listFamilyTransactions(h.viewer);
    expect(book.ok && book.data.items).toEqual([]);
    const totals = await familyTotals(h.viewer, { month: "2026-11" });
    expect(totals.ok && totals.data.total).toBe(0);

    const mine = await listMyPendingSpends(h.submitter);
    expect(mine.ok && mine.data).toEqual([
      expect.objectContaining({
        id: result.data.id,
        amount: 120.5,
        date: "2026-11-12",
        account: { id: h.accountId, name: "Main" },
        submittedBy: { id: h.submitter.id, name: h.submitter.name },
      }),
    ]);
    const owners = await listSpendsAwaitingMe(h.owner);
    expect(owners.ok && owners.data.map((p) => p.id)).toEqual([result.data.id]);
    expect((await listSpendsAwaitingMe(h.submitter)).ok).toBe(true);
    const others = await listSpendsAwaitingMe(h.viewer);
    expect(others.ok && others.data).toEqual([]);
  });

  it("lets only the submitter edit and withdraw, while it is pending", async () => {
    const h = await household();
    const made = await submitSpend(h.submitter, {
      accountId: h.accountId,
      ...SPEND,
    });
    if (!made.ok) throw new Error(made.error);
    const id = made.data.id;

    expect((await editPendingSpend(h.owner, id, { amount: 5 })).ok).toBe(false);
    expect((await editPendingSpend(h.viewer, id, { amount: 5 })).ok).toBe(
      false,
    );
    expect((await withdrawPendingSpend(h.viewer, id)).ok).toBe(false);

    const edited = await editPendingSpend(h.submitter, id, {
      amount: 99,
      description: "Bread",
    });
    expect(edited.ok).toBe(true);
    // Left out fields keep their value.
    expect(await rowOf(id)).toMatchObject({
      amount: 9_900,
      description: "Bread",
      occurredAt: new Date("2026-11-12T06:30:00Z"),
    });

    expect((await withdrawPendingSpend(h.submitter, id)).ok).toBe(true);
    expect(await rowOf(id)).toBeUndefined();
    expect((await withdrawPendingSpend(h.submitter, id)).ok).toBe(false);
    expect(await balance(h.accountId)).toBe(1_000_000);
  });

  it("stops the submitter editing once approved", async () => {
    const h = await household();
    const made = await submitSpend(h.submitter, {
      accountId: h.accountId,
      ...SPEND,
    });
    if (!made.ok) throw new Error(made.error);
    expect(
      (await approveSpend(h.owner, made.data.id, await versionOf(made.data.id)))
        .ok,
    ).toBe(true);
    expect(
      (await editPendingSpend(h.submitter, made.data.id, { amount: 1 })).ok,
    ).toBe(false);
    expect((await withdrawPendingSpend(h.submitter, made.data.id)).ok).toBe(
      false,
    );
    expect((await rowOf(made.data.id)).amount).toBe(12_050);
  });
});

describe("a spend that is already recorded", () => {
  /** A pending spend, plus a row the owner (or Gmail) already recorded. */
  async function withExisting(
    over: Partial<typeof financeTransactions.$inferInsert> = {},
  ) {
    const h = await household();
    const made = await submitSpend(h.submitter, {
      accountId: h.accountId,
      ...SPEND,
    });
    if (!made.ok) throw new Error(made.error);
    const existing = await familySpend(h.owner, h.familyId, h.accountId, {
      amount: 12_050,
      occurredAt: new Date("2026-11-13T06:00:00Z"),
      description: "MILK STORE",
      scope: "personal",
      sharedFamilyId: null,
      source: "gmail",
      ...over,
    });
    const listed = await listSpendsAwaitingMe(h.owner);
    if (!listed.ok) throw new Error(listed.error);
    return { ...h, id: made.data.id, existing, listed: listed.data[0] };
  }

  it("lists the likely duplicates, in the owner's list only", async () => {
    const h = await withExisting();
    // Not the pending row itself, not another amount, day or account, and not
    // spending that isn't ordinary or isn't recorded yet.
    await familySpend(h.owner, h.familyId, h.accountId, {
      amount: 12_051,
      occurredAt: new Date("2026-11-12T06:00:00Z"),
    });
    await familySpend(h.owner, h.familyId, h.accountId, {
      amount: 12_050,
      occurredAt: new Date("2026-11-16T06:00:00Z"),
    });
    await familySpend(h.owner, h.familyId, h.accountId, {
      amount: 12_050,
      occurredAt: new Date("2026-11-12T06:00:00Z"),
      direction: "credit",
    });
    await familySpend(h.owner, h.familyId, h.accountId, {
      amount: 12_050,
      occurredAt: new Date("2026-11-12T06:00:00Z"),
      status: "ignored",
    });
    await familySpend(h.owner, h.familyId, await seedAccount(h.owner), {
      amount: 12_050,
      occurredAt: new Date("2026-11-12T06:00:00Z"),
    });
    const review = await familySpend(h.owner, h.familyId, h.accountId, {
      amount: 12_050,
      occurredAt: new Date("2026-11-11T06:00:00Z"),
      status: "needs_review",
      scope: "personal",
      sharedFamilyId: null,
    });

    const listed = await listSpendsAwaitingMe(h.owner);
    expect(listed.ok && listed.data[0].possibleDuplicates).toEqual([
      expect.objectContaining({ id: h.existing, status: "confirmed" }),
      expect.objectContaining({ id: review, status: "needs_review" }),
    ]);
    const mine = await listMyPendingSpends(h.submitter);
    expect(mine.ok && mine.data[0].possibleDuplicates).toBeUndefined();
    // What the owner reviewed includes the matches they were shown.
    expect(h.listed.version).not.toBe(await versionOf(h.id));
  });

  it("refuses to approve without a choice, and posts nothing", async () => {
    const h = await withExisting();
    const refused = await approveSpend(h.owner, h.id, h.listed.version);
    expect(refused.ok).toBe(false);
    expect(refused.ok === false && refused.error).toMatch(/already recorded/);
    expect(await rowOf(h.id)).toMatchObject({ status: "awaiting_approval" });
    expect(await balance(h.accountId)).toBe(1_000_000);

    // A match nobody was shown changes the version rather than slipping by.
    const late = await withExisting();
    await familySpend(late.owner, late.familyId, late.accountId, {
      amount: 12_050,
      occurredAt: new Date("2026-11-12T06:00:00Z"),
      scope: "personal",
      sharedFamilyId: null,
    });
    const stale = await approveSpend(late.owner, late.id, late.listed.version, {
      duplicate: { action: "approve_anyway" },
    });
    expect(stale.ok).toBe(false);
    expect(await balance(late.accountId)).toBe(1_000_000);
  });

  it("approves anyway when told to, posting once and noting the choice", async () => {
    const h = await withExisting();
    const result = await approveSpend(h.owner, h.id, h.listed.version, {
      duplicate: { action: "approve_anyway" },
    });
    expect(result.ok).toBe(true);
    expect(await rowOf(h.id)).toMatchObject({ status: "confirmed" });
    expect(await balance(h.accountId)).toBe(1_000_000 - 12_050);
    expect(await rowOf(h.existing)).toMatchObject({ scope: "personal" });
    expect((await audits("family.spend.approved"))[0].metadata).toMatchObject({
      duplicateAcknowledged: true,
    });
  });

  it("links to the existing row: it becomes the Family spend and nothing posts again", async () => {
    const h = await withExisting();
    const result = await approveSpend(h.owner, h.id, h.listed.version, {
      duplicate: { action: "link", transactionId: h.existing },
    });
    expect(result.ok).toBe(true);
    expect(await rowOf(h.id)).toBeUndefined();
    expect(await rowOf(h.existing)).toMatchObject({
      status: "confirmed",
      scope: "family",
      sharedFamilyId: h.familyId,
      spentByUserId: h.submitter.id,
    });
    expect(await balance(h.accountId)).toBe(1_000_000);
    const book = await getFamilyTransaction(h.viewer, h.existing);
    expect(book.ok && book.data).toMatchObject({
      spender: { id: h.submitter.id },
    });
    expect(await audits("family.spend.approved")).toHaveLength(0);
    expect((await audits("family.spend.linked"))[0]).toMatchObject({
      actorId: h.owner.id,
      targetId: h.id,
      metadata: expect.objectContaining({ linkedTo: h.existing }),
    });
    // Racing a second approval finds nothing left to approve.
    expect((await approveSpend(h.owner, h.id, h.listed.version)).ok).toBe(
      false,
    );
  });

  it("links only a confirmed ordinary spend that was listed", async () => {
    const h = await withExisting({ status: "needs_review" });
    const needsReview = await approveSpend(h.owner, h.id, h.listed.version, {
      duplicate: { action: "link", transactionId: h.existing },
    });
    expect(needsReview.ok).toBe(false);
    expect(await rowOf(h.id)).toMatchObject({ status: "awaiting_approval" });

    // A row that isn't one of the listed matches, even the owner's own.
    const other = await familySpend(h.owner, h.familyId, h.accountId, {
      amount: 99,
      scope: "personal",
      sharedFamilyId: null,
    });
    const unlisted = await approveSpend(h.owner, h.id, h.listed.version, {
      duplicate: { action: "link", transactionId: other },
    });
    expect(unlisted.ok).toBe(false);
    expect(await rowOf(other)).toMatchObject({ scope: "personal" });

    // Already attributed to someone else.
    const taken = await withExisting({ spentByUserId: h.viewer.id });
    const refused = await approveSpend(
      taken.owner,
      taken.id,
      taken.listed.version,
      {
        duplicate: { action: "link", transactionId: taken.existing },
      },
    );
    expect(refused.ok).toBe(false);
    expect(await balance(taken.accountId)).toBe(1_000_000);
  });

  it("needs nothing extra when there is no duplicate", async () => {
    const h = await household();
    const made = await submitSpend(h.submitter, {
      accountId: h.accountId,
      ...SPEND,
    });
    if (!made.ok) throw new Error(made.error);
    const listed = await listSpendsAwaitingMe(h.owner);
    expect(listed.ok && listed.data[0].possibleDuplicates).toEqual([]);
    expect(
      (await approveSpend(h.owner, made.data.id, await versionOf(made.data.id)))
        .ok,
    ).toBe(true);
  });
});

describe("deciding a spend", () => {
  async function pending() {
    const h = await household();
    const made = await submitSpend(h.submitter, {
      accountId: h.accountId,
      ...SPEND,
    });
    if (!made.ok) throw new Error(made.error);
    return { ...h, id: made.data.id };
  }

  it("approves with corrections, posts once and keeps the spender", async () => {
    const h = await pending();
    const food = await category(h.owner, "Food");
    expect(
      (await approveSpend(h.submitter, h.id, await versionOf(h.id))).ok,
    ).toBe(false);
    expect(
      (await approveSpend(h.outsider, h.id, await versionOf(h.id))).ok,
    ).toBe(false);
    expect(await balance(h.accountId)).toBe(1_000_000);

    const result = await approveSpend(h.owner, h.id, await versionOf(h.id), {
      categoryId: food,
      description: "Milk and eggs",
      amount: 100,
    });
    expect(result.ok).toBe(true);
    expect(await rowOf(h.id)).toMatchObject({
      status: "confirmed",
      scope: "family",
      sharedFamilyId: h.familyId,
      spentByUserId: h.submitter.id,
      categoryId: food,
      amount: 10_000,
      description: "Milk and eggs",
    });
    expect(await balance(h.accountId)).toBe(1_000_000 - 10_000);

    const found = await getFamilyTransaction(h.viewer, h.id);
    expect(found.ok && found.data).toMatchObject({
      amount: 100,
      categoryLabel: "Food",
      spender: { id: h.submitter.id },
    });
    expect((await approveSpend(h.owner, h.id, await versionOf(h.id))).ok).toBe(
      false,
    );
    expect(await balance(h.accountId)).toBe(1_000_000 - 10_000);
    expect(await audits("family.spend.approved")).toHaveLength(1);
    // The audit holds ids, never the amount or the description.
    const entry = (await audits("family.spend.approved"))[0];
    expect(JSON.stringify(entry)).not.toContain("Milk");
  });

  it("refuses another person's category", async () => {
    const h = await pending();
    const theirs = await category(h.submitter, "Theirs");
    expect(
      (
        await approveSpend(h.owner, h.id, await versionOf(h.id), {
          categoryId: theirs,
        })
      ).ok,
    ).toBe(false);
    expect((await rowOf(h.id)).status).toBe("awaiting_approval");
  });

  it("refuses an approval of a spend that changed after it was reviewed", async () => {
    const h = await pending();
    const reviewed = await versionOf(h.id);
    expect(
      (await editPendingSpend(h.submitter, h.id, { amount: 9_999 })).ok,
    ).toBe(true);

    const stale = await approveSpend(h.owner, h.id, reviewed);
    expect(stale).toEqual({
      ok: false,
      error: "This spend changed since you opened it — review it again.",
    });
    expect((await rowOf(h.id)).status).toBe("awaiting_approval");
    expect(await balance(h.accountId)).toBe(1_000_000);

    // The list now offers the new version, which does approve, at the new amount.
    const listed = await listSpendsAwaitingMe(h.owner);
    if (!listed.ok) throw new Error(listed.error);
    expect(listed.data[0].version).not.toBe(reviewed);
    expect(listed.data[0].version).toBe(await versionOf(h.id));
    expect((await approveSpend(h.owner, h.id, listed.data[0].version)).ok).toBe(
      true,
    );
    expect(await balance(h.accountId)).toBe(1_000_000 - 999_900);
    // A made-up version never approves.
    const other = await pending();
    expect((await approveSpend(other.owner, other.id, "nope")).ok).toBe(false);
  });

  it("posts exactly once when two approvals race", async () => {
    const h = await pending();
    const seen = await versionOf(h.id);
    const results = await Promise.all([
      approveSpend(h.owner, h.id, seen),
      approveSpend(h.owner, h.id, seen),
      approveSpend(h.owner, h.id, seen, { amount: 1 }),
    ]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect((await rowOf(h.id)).status).toBe("confirmed");
    const posted = 1_000_000 - (await balance(h.accountId));
    expect([12_050, 100]).toContain(posted);
    expect(await audits("family.spend.approved")).toHaveLength(1);
  });

  it("leaves one outcome when an approval races a withdrawal", async () => {
    for (let i = 0; i < 4; i++) {
      const h = await pending();
      const [approved, withdrawn] = await Promise.all([
        approveSpend(h.owner, h.id, await versionOf(h.id)),
        withdrawPendingSpend(h.submitter, h.id),
      ]);
      const row = await rowOf(h.id);
      const moved = 1_000_000 - (await balance(h.accountId));
      expect(approved.ok !== withdrawn.ok).toBe(true);
      if (approved.ok) {
        expect(row.status).toBe("confirmed");
        expect(moved).toBe(12_050);
      } else {
        expect(row).toBeUndefined();
        expect(moved).toBe(0);
      }
    }
  });

  it("leaves one outcome when an approval races a revocation", async () => {
    for (let i = 0; i < 4; i++) {
      const h = await pending();
      const [approved] = await Promise.all([
        approveSpend(h.owner, h.id, await versionOf(h.id)),
        actAs(h.owner, () =>
          setAccountShare(h.accountId, h.submitter.id, { level: "view" }),
        ),
      ]);
      const row = await rowOf(h.id);
      const moved = 1_000_000 - (await balance(h.accountId));
      // Approved before the revocation landed: confirmed and posted once,
      // and the revocation leaves it be. Otherwise cancelled, nothing posted.
      if (approved.ok) {
        expect(row.status).toBe("confirmed");
        expect(moved).toBe(12_050);
      } else {
        expect(row).toBeUndefined();
        expect(moved).toBe(0);
      }
    }
  });

  it("rejects without posting and removes the row", async () => {
    const h = await pending();
    expect((await rejectSpend(h.submitter, h.id)).ok).toBe(false);
    expect((await rejectSpend(h.owner, h.id)).ok).toBe(true);
    expect(await rowOf(h.id)).toBeUndefined();
    expect(await balance(h.accountId)).toBe(1_000_000);
    expect((await rejectSpend(h.owner, h.id)).ok).toBe(false);
    expect((await approveSpend(h.owner, h.id, await versionOf(h.id))).ok).toBe(
      false,
    );
    expect(await audits("family.spend.rejected")).toHaveLength(1);
  });

  it("refuses to approve a row whose grant has gone, and removes it", async () => {
    const h = await pending();
    await db
      .delete(financeAccountShare)
      .where(eq(financeAccountShare.granteeId, h.submitter.id));
    const result = await approveSpend(h.owner, h.id, await versionOf(h.id));
    expect(result.ok).toBe(false);
    expect(await rowOf(h.id)).toBeUndefined();
    expect(await balance(h.accountId)).toBe(1_000_000);
  });
});

describe("revocation", () => {
  async function twoSpends() {
    const h = await household();
    const approved = await submitSpend(h.submitter, {
      accountId: h.accountId,
      ...SPEND,
    });
    const waiting = await submitSpend(h.submitter, {
      accountId: h.accountId,
      ...SPEND,
    });
    if (!approved.ok || !waiting.ok) throw new Error("expected submissions");
    await approveSpend(
      h.owner,
      approved.data.id,
      await versionOf(approved.data.id),
    );
    return { ...h, approvedId: approved.data.id, waitingId: waiting.data.id };
  }

  it("cancels pending spends when Can use is downgraded, keeping confirmed ones", async () => {
    const h = await twoSpends();
    const posted = await balance(h.accountId);
    expect(
      (
        await actAs(h.owner, () =>
          setAccountShare(h.accountId, h.submitter.id, { level: "view" }),
        )
      ).ok,
    ).toBe(true);
    expect(await rowOf(h.waitingId)).toBeUndefined();
    expect((await rowOf(h.approvedId)).status).toBe("confirmed");
    expect(await balance(h.accountId)).toBe(posted);
    const [entry] = await audits("family.spend.cancelled");
    expect(entry.targetId).toBe(h.waitingId);
    expect(entry.metadata).toMatchObject({ reason: "grant_revoked" });
  });

  it("cancels them when Can use is removed", async () => {
    const h = await twoSpends();
    await actAs(h.owner, () =>
      setAccountShare(h.accountId, h.submitter.id, { level: "hidden" }),
    );
    expect(await rowOf(h.waitingId)).toBeUndefined();
    expect((await rowOf(h.approvedId)).status).toBe("confirmed");
  });

  it("keeps them when the grant stays Can use", async () => {
    const h = await twoSpends();
    await actAs(h.owner, () =>
      setAccountShare(h.accountId, h.submitter.id, {
        level: "use",
        showBalance: true,
      }),
    );
    expect((await rowOf(h.waitingId)).status).toBe("awaiting_approval");
  });

  it("cancels a removed submitter's pending spends, and the owner leaving cancels theirs", async () => {
    const h = await twoSpends();
    const removed = await removeMember(h.owner, h.submitter.id);
    expect(removed.ok).toBe(true);
    expect(await rowOf(h.waitingId)).toBeUndefined();
    const kept = await rowOf(h.approvedId);
    expect(kept.status).toBe("confirmed");
    // The ex-member no longer reads it.
    expect((await getFamilyTransaction(h.submitter, h.approvedId)).ok).toBe(
      false,
    );
  });

  it("cancels the pending spends on an owner's accounts when they leave", async () => {
    const h = await household();
    const theirs = await seedAccount(h.viewer, 500_000, "Theirs");
    await grant(h.familyId, theirs, h.submitter, "use");
    const made = await submitSpend(h.submitter, {
      accountId: theirs,
      ...SPEND,
    });
    if (!made.ok) throw new Error(made.error);
    expect((await leaveFamily(h.viewer)).ok).toBe(true);
    expect(await rowOf(made.data.id)).toBeUndefined();
    expect(await balance(theirs)).toBe(500_000);
  });

  it("cancels every pending spend when the family is deleted, without posting", async () => {
    const h = await twoSpends();
    const posted = await balance(h.accountId);
    const result = await deleteFamily(h.owner);
    expect(result.ok).toBe(true);
    expect(await rowOf(h.waitingId)).toBeUndefined();
    expect(await rowOf(h.approvedId)).toMatchObject({
      status: "confirmed",
      scope: "personal",
      sharedFamilyId: null,
      spentByUserId: h.submitter.id,
    });
    expect(await balance(h.accountId)).toBe(posted);
  });
});

describe("the generic confirm paths", () => {
  async function pending() {
    const h = await household();
    const made = await submitSpend(h.submitter, {
      accountId: h.accountId,
      ...SPEND,
    });
    if (!made.ok) throw new Error(made.error);
    return { ...h, id: made.data.id };
  }

  it("cannot confirm, ignore or edit a member's pending spend", async () => {
    const h = await pending();
    const stillPending = async () => {
      expect((await rowOf(h.id)).status).toBe("awaiting_approval");
      expect(await balance(h.accountId)).toBe(1_000_000);
    };

    const single = await actAs(h.owner, () =>
      setTransactionStatus(h.id, "confirmed"),
    );
    expect(single.ok).toBe(false);
    expect(
      (await actAs(h.owner, () => setTransactionStatus(h.id, "ignored"))).ok,
    ).toBe(false);
    await stillPending();

    const bulk = await actAs(h.owner, () =>
      setTransactionsStatus([h.id], "confirmed"),
    );
    expect(bulk.ok && bulk.data).toEqual({ changed: 0, skipped: 1 });
    await stillPending();

    const form = new FormData();
    for (const [key, value] of Object.entries({
      id: h.id,
      type: "transaction",
      direction: "debit",
      amount: "120.50",
      occurredAt: "2026-11-12T10:00",
      description: "Milk",
      accountId: h.accountId,
      scope: "family",
    })) {
      form.set(key, value);
    }
    expect((await actAs(h.owner, () => saveTransaction(form))).ok).toBe(false);
    await stillPending();
  });

  it("cannot be moved by the ledger helper unless it is the approval path", async () => {
    const h = await pending();
    const row = await rowOf(h.id);
    await expect(
      db.transaction((tx) =>
        changeStatus(tx, h.owner.id, row, "confirmed", PERSONAL),
      ),
    ).rejects.toThrow();
    await expect(
      db.transaction((tx) =>
        changeStatus(
          tx,
          h.owner.id,
          { ...row, status: "needs_review" },
          "awaiting_approval",
          PERSONAL,
        ),
      ),
    ).rejects.toThrow();
    expect((await rowOf(h.id)).status).toBe("awaiting_approval");
    expect(await balance(h.accountId)).toBe(1_000_000);
  });

  it("is never auto-confirmed from Gmail", async () => {
    const h = await pending();
    const row = await rowOf(h.id);
    expect(holdReason(row, [])).toBe("not waiting for review");
  });

  it("lets the owner delete it like any row, posting nothing", async () => {
    const h = await pending();
    await db
      .delete(financeTransactions)
      .where(
        and(
          eq(financeTransactions.id, h.id),
          eq(financeTransactions.userId, h.owner.id),
        ),
      );
    expect(await balance(h.accountId)).toBe(1_000_000);
  });
});
