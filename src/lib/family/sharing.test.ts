import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { saveTransaction } from "@/app/app/finance/actions";
import { applyTransactionScope } from "@/app/app/finance/scope-actions";
import { actAs } from "@/lib/actions";
import { db } from "@/lib/db";
import { familySettings } from "@/lib/db/schema/access";
import { auditLogs } from "@/lib/db/schema/audit";
import { member, organization, user } from "@/lib/db/schema/auth";
import {
  type FinanceAccountShareLevel,
  financeAccountShare,
  financeAccounts,
  financeTransactions,
} from "@/lib/db/schema/finance";
import { loadFamilyScope } from "@/lib/finance/family-scope";
import { PERSONAL } from "@/lib/finance/scope";
import { loadScopeContext, sharingFor } from "@/lib/finance/scope-store";
import { newFinanceAccountId, newFinanceTransactionId } from "@/lib/ids";
import {
  ADMIN_READ,
  ADMIN_WRITE,
  FAMILY_READ,
  FAMILY_WRITE,
} from "@/lib/oauth-scopes";
import { setFamilySiteSettings } from "@/lib/settings/store";
import { runAssistantTool } from "./assistant";
import {
  familyTotals,
  listFamilyPeople,
  listFamilyTransactions,
  listSharedAccounts,
} from "./finance-queries";
import { scopesFor } from "./mcp";
import {
  acceptInvitation,
  adminSetFamilySharing,
  createFamily,
  inviteMember,
  provisionMember,
  setFamilySharing,
  setSiteFamiliesEnabled,
} from "./service";
import { resolveSetupStep } from "./setup-steps";
import {
  FAMILY_SHARING_OFF_MESSAGE,
  FAMILY_SHARING_UNAVAILABLE_MESSAGE,
  familySharingState,
  readFamilySharingState,
  SITE_FAMILIES_OFF_MESSAGE,
  sharingOffMessage,
  sharingOffView,
} from "./sharing";
import {
  approveSpend,
  editPendingSpend,
  listMyPendingSpends,
  listSpendableAccounts,
  rejectSpend,
  spendVersion,
  submitSpend,
  withdrawPendingSpend,
} from "./spend-service";
import { FAMILY_TOOLS } from "./tools";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

type Person = typeof user.$inferSelect;

async function seedUser(name = "Person", role: "admin" | "user" = "admin") {
  const id = randomUUID();
  const [row] = await db
    .insert(user)
    .values({
      id,
      name: `${name} Test`,
      email: `${id}@example.com`,
      emailVerified: true,
      role,
    })
    .returning();
  return row as Person;
}

async function join(familyId: string, person: Person, role = "member") {
  await db.insert(member).values({
    id: randomUUID(),
    organizationId: familyId,
    userId: person.id,
    role,
  });
}

async function household() {
  const owner = await seedUser("Olive");
  const submitter = await seedUser("Sam");
  const [family] = await db
    .insert(organization)
    .values({
      id: randomUUID(),
      name: "Family",
      slug: `family-${randomUUID()}`,
    })
    .returning();
  await join(family.id, owner, "owner");
  await join(family.id, submitter);
  const accountId = newFinanceAccountId();
  await db.insert(financeAccounts).values({
    id: accountId,
    userId: owner.id,
    type: "savings",
    name: "Main",
    balance: 1_000_000,
  });
  const level: FinanceAccountShareLevel = "use";
  await db.insert(financeAccountShare).values({
    familyId: family.id,
    accountId,
    granteeId: submitter.id,
    level,
    showBalance: false,
  });
  return { owner, submitter, familyId: family.id, accountId };
}

async function familyRow(
  owner: Person,
  familyId: string,
  accountId: string,
  description = "Groceries",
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
    description,
    status: "confirmed",
    scope: "family",
    sharedFamilyId: familyId,
  });
  return id;
}

async function audits(action: string) {
  return (await db.select().from(auditLogs)).filter((r) => r.action === action);
}

async function siteOff() {
  const admin = await seedUser("Admin");
  await setFamilySiteSettings({ enabled: false }, admin.id);
  return admin;
}

const SPEND = { amount: 120.5, date: "2026-11-12", description: "Milk" };

function saveForm(accountId: string, fields: Record<string, string> = {}) {
  const form = new FormData();
  for (const [key, value] of Object.entries({
    type: "transaction",
    direction: "debit",
    amount: "50",
    occurredAt: "2026-11-12T10:00",
    description: "Tea",
    accountId,
    ...fields,
  })) {
    form.set(key, value);
  }
  return form;
}

describe("familySharingState", () => {
  it("is on by default, for a family and for nobody", async () => {
    const h = await household();
    expect(await readFamilySharingState(null)).toEqual({
      site: true,
      family: true,
      enabled: true,
    });
    expect(await familySharingState(h.familyId)).toEqual({
      site: true,
      family: true,
      enabled: true,
    });
  });

  it("is off when either switch is off, and the site switch covers every family", async () => {
    const h = await household();
    await db
      .insert(familySettings)
      .values({ familyId: h.familyId, sharingEnabled: false });
    expect(await readFamilySharingState(h.familyId)).toEqual({
      site: true,
      family: false,
      enabled: false,
    });
    // Someone in no family is unaffected by a family's own switch.
    expect((await readFamilySharingState(null)).enabled).toBe(true);

    const other = await household();
    await siteOff();
    expect(await readFamilySharingState(other.familyId)).toEqual({
      site: false,
      family: true,
      enabled: false,
    });
    expect((await readFamilySharingState(null)).enabled).toBe(false);
  });

  it("never throws: an unknown family reads as on", async () => {
    expect((await readFamilySharingState("no-such-family")).enabled).toBe(true);
  });

  it("reads the site switch through the passed transaction, never the global pool", async () => {
    const h = await household();
    const real = db.select.bind(db);
    // A second connection inside a transaction is what starves the pool.
    const spy = vi.spyOn(db, "select").mockImplementation(((
      fields?: object,
    ) => {
      if (fields && "value" in fields) throw new Error("global pool used");
      return real(fields as never);
    }) as never);
    try {
      const state = await db.transaction((tx) =>
        readFamilySharingState(h.familyId, tx),
      );
      expect(state).toEqual({ site: true, family: true, enabled: true });
      const context = await db.transaction((tx) =>
        loadScopeContext(tx, h.owner.id),
      );
      expect(context.familyId).toBe(h.familyId);
    } finally {
      spy.mockRestore();
    }
  });

  it("fails closed: a failed read is unavailable, never enabled", async () => {
    const h = await household();
    const real = db.select.bind(db);
    const spy = vi.spyOn(db, "select").mockImplementation(((
      fields?: object,
    ) => {
      if (fields && "on" in fields) throw new Error("down");
      return real(fields as never);
    }) as never);
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const state = await readFamilySharingState(h.familyId);
      expect(state).toMatchObject({ enabled: false, unavailable: true });
      expect(sharingOffMessage(state)).toBe(FAMILY_SHARING_UNAVAILABLE_MESSAGE);

      // Scope: treated as Personal, and an explicit Family is refused.
      const context = await loadScopeContext(db, h.owner.id);
      expect(context.familyId).toBeNull();
      expect(context.sharingOff).toBe(FAMILY_SHARING_UNAVAILABLE_MESSAGE);
      const row = {
        accountId: h.accountId,
        type: "transaction",
        direction: "debit",
      } as const;
      expect(sharingFor(context, row, "family")).toEqual({
        ok: false,
        error: FAMILY_SHARING_UNAVAILABLE_MESSAGE,
      });
      expect(sharingFor(context, row, "personal")).toEqual({
        ok: true,
        sharing: PERSONAL,
      });

      // Family reads are refused with the temporary error.
      expect(await listFamilyTransactions(h.owner)).toEqual({
        ok: false,
        error: FAMILY_SHARING_UNAVAILABLE_MESSAGE,
      });
    } finally {
      spy.mockRestore();
      quiet.mockRestore();
    }
  });

  it("explains itself to the person who can fix it", async () => {
    const h = await household();
    await actAs(h.owner, () => setFamilySharing(h.owner, false));
    expect(await sharingOffView(h.owner.id)).toEqual({
      message: FAMILY_SHARING_OFF_MESSAGE,
      canTurnOn: true,
    });
    expect(await sharingOffView(h.submitter.id)).toMatchObject({
      canTurnOn: false,
    });
    await siteOff();
    expect(await sharingOffView(h.owner.id)).toEqual({
      message: SITE_FAMILIES_OFF_MESSAGE,
      canTurnOn: false,
    });
  });
});

describe("the site switch", () => {
  it("refuses creating, provisioning, inviting and accepting", async () => {
    const h = await household();
    const loner = await seedUser("Loner");
    await siteOff();
    const refused = { ok: false, error: SITE_FAMILIES_OFF_MESSAGE };
    expect(await createFamily(loner, "New")).toEqual(refused);
    expect(
      await provisionMember(h.owner, {
        name: "Kid",
        email: "kid@example.com",
        role: "member",
      }),
    ).toEqual(refused);
    expect(await inviteMember(h.owner, "kid@example.com", "member")).toEqual(
      refused,
    );
    expect(await acceptInvitation(loner, "inv_whatever")).toEqual(refused);
  });

  it("closes the Family book, shared accounts and the setup flow for every family", async () => {
    const h = await household();
    await familyRow(h.owner, h.familyId, h.accountId);
    expect((await listFamilyTransactions(h.submitter)).ok).toBe(true);
    await siteOff();
    for (const read of [
      await listFamilyTransactions(h.submitter),
      await familyTotals(h.submitter, { month: "2026-11" }),
      await listSharedAccounts(h.submitter),
      await listFamilyPeople(h.submitter),
    ]) {
      expect(read).toEqual({ ok: false, error: SITE_FAMILIES_OFF_MESSAGE });
    }
    expect(
      resolveSetupStep(
        { role: "owner", mayCreate: true, hasFinance: true, familiesOn: false },
        3,
      ),
    ).toEqual({ kind: "redirect", to: "/app/organization" });
    expect(
      resolveSetupStep(
        { role: null, mayCreate: true, hasFinance: true, familiesOn: true },
        null,
      ),
    ).toEqual({ kind: "show", step: 1 });
  });

  it("can only be changed by a site admin, and is audited", async () => {
    const plain = await seedUser("Plain", "user");
    const denied = await actAs(plain, () => setSiteFamiliesEnabled(false));
    expect(denied.ok).toBe(false);
    expect((await readFamilySharingState(null)).site).toBe(true);

    const admin = await seedUser("Admin");
    expect(await actAs(admin, () => setSiteFamiliesEnabled(false))).toEqual({
      ok: true,
    });
    expect((await readFamilySharingState(null)).site).toBe(false);
    expect(await actAs(admin, () => setSiteFamiliesEnabled(true))).toEqual({
      ok: true,
    });
    expect((await readFamilySharingState(null)).site).toBe(true);
    const rows = await audits("settings.families.updated");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ actorId: admin.id });
  });
});

describe("the family switch", () => {
  it("is the owner's alone, and audited", async () => {
    const h = await household();
    const admin = await seedUser("Admin", "user");
    await join(h.familyId, admin, "admin");

    expect((await setFamilySharing(h.submitter, false)).ok).toBe(false);
    expect((await setFamilySharing(admin, false)).ok).toBe(false);
    expect((await readFamilySharingState(h.familyId)).family).toBe(true);
    expect(await audits("family.access.denied")).toHaveLength(2);

    expect(await setFamilySharing(h.owner, false)).toEqual({ ok: true });
    expect((await readFamilySharingState(h.familyId)).family).toBe(false);
    const [row] = await audits("family.sharing.updated");
    expect(row).toMatchObject({ actorId: h.owner.id });
    expect(row.metadata).toMatchObject({ enabled: false, was: true });
    const [stored] = await db
      .select()
      .from(familySettings)
      .where(eq(familySettings.familyId, h.familyId));
    expect(stored).toMatchObject({
      sharingEnabled: false,
      updatedBy: h.owner.id,
    });
  });

  it("can also be changed by a site admin, and by nobody else", async () => {
    const h = await household();
    const siteAdmin = await seedUser("Boss");
    const plain = await seedUser("Plain", "user");
    expect(
      (await actAs(plain, () => adminSetFamilySharing(h.familyId, false))).ok,
    ).toBe(false);
    expect(
      await actAs(siteAdmin, () => adminSetFamilySharing(h.familyId, false)),
    ).toEqual({ ok: true });
    expect((await readFamilySharingState(h.familyId)).family).toBe(false);
    const [row] = await audits("family.sharing.updated");
    expect(row.metadata).toMatchObject({ siteAdmin: true, enabled: false });
  });

  it("keeps membership management working while it is off", async () => {
    const h = await household();
    await setFamilySharing(h.owner, false);
    const newcomer = await seedUser("New");
    expect(
      (await inviteMember(h.owner, `${newcomer.id}@example.com`, "member")).ok,
    ).toBe(true);
  });
});

describe("with Family sharing off", () => {
  async function offHousehold() {
    const h = await household();
    const id = await familyRow(h.owner, h.familyId, h.accountId);
    await setFamilySharing(h.owner, false);
    return { ...h, id };
  }

  it("refuses the Family book to every member", async () => {
    const h = await offHousehold();
    const refused = { ok: false, error: FAMILY_SHARING_OFF_MESSAGE };
    expect(await listFamilyTransactions(h.submitter)).toEqual(refused);
    expect(await listFamilyTransactions(h.owner)).toEqual(refused);
    expect(await familyTotals(h.owner, { month: "2026-11" })).toEqual(refused);
    expect(await listSharedAccounts(h.submitter)).toEqual(refused);
    expect(await listSpendableAccounts(h.submitter)).toEqual(refused);
  });

  it("refuses submit, edit and approve but still lets a spend be withdrawn or rejected", async () => {
    const h = await household();
    const made = await submitSpend(h.submitter, {
      accountId: h.accountId,
      ...SPEND,
    });
    if (!made.ok) throw new Error(made.error);
    const second = await submitSpend(h.submitter, {
      accountId: h.accountId,
      ...SPEND,
    });
    if (!second.ok) throw new Error(second.error);
    await setFamilySharing(h.owner, false);

    const refused = { ok: false, error: FAMILY_SHARING_OFF_MESSAGE };
    expect(
      await submitSpend(h.submitter, { accountId: h.accountId, ...SPEND }),
    ).toEqual(refused);
    expect(
      await editPendingSpend(h.submitter, made.data.id, { amount: 5 }),
    ).toEqual(refused);
    const [row] = await db
      .select()
      .from(financeTransactions)
      .where(eq(financeTransactions.id, made.data.id));
    expect(
      await approveSpend(h.owner, made.data.id, spendVersion(row)),
    ).toEqual(refused);

    // Kept, not cancelled, and nothing posted.
    const mine = await listMyPendingSpends(h.submitter);
    expect(mine.ok && mine.data).toHaveLength(2);
    const [account] = await db
      .select()
      .from(financeAccounts)
      .where(eq(financeAccounts.id, h.accountId));
    expect(account.balance).toBe(1_000_000);

    expect((await withdrawPendingSpend(h.submitter, made.data.id)).ok).toBe(
      true,
    );
    expect((await rejectSpend(h.owner, second.data.id)).ok).toBe(true);
  });

  it("makes new spending Personal, and refuses an explicit Family choice", async () => {
    const h = await household();
    await db
      .update(financeAccounts)
      .set({ defaultScope: "family" })
      .where(eq(financeAccounts.id, h.accountId));
    const row = {
      accountId: h.accountId,
      type: "transaction",
      direction: "debit",
    } as const;

    // On: the account's default sends it to the family.
    const on = await loadScopeContext(db, h.owner.id, [h.accountId]);
    expect(sharingFor(on, row)).toMatchObject({
      ok: true,
      sharing: { scope: "family", sharedFamilyId: h.familyId },
    });

    await setFamilySharing(h.owner, false);
    const offContext = await loadScopeContext(db, h.owner.id, [h.accountId]);
    expect(offContext).toMatchObject({
      familyId: null,
      sharingOff: FAMILY_SHARING_OFF_MESSAGE,
    });
    expect(sharingFor(offContext, row)).toEqual({
      ok: true,
      sharing: PERSONAL,
    });
    expect(sharingFor(offContext, row, "family")).toEqual({
      ok: false,
      error: FAMILY_SHARING_OFF_MESSAGE,
    });
    expect(sharingFor(offContext, row, "personal")).toEqual({
      ok: true,
      sharing: PERSONAL,
    });
  });

  it("does not hold a Gmail row for a choice while sharing is off", async () => {
    const h = await household();
    // The default is "ask": on, auto-confirm would hold the row.
    const row = {
      accountId: h.accountId,
      type: "transaction",
      direction: "debit",
    } as const;
    const on = await loadScopeContext(db, h.owner.id, [h.accountId]);
    expect(sharingFor(on, row).ok).toBe(false);
    await setFamilySharing(h.owner, false);
    const offContext = await loadScopeContext(db, h.owner.id, [h.accountId]);
    expect(sharingFor(offContext, row)).toEqual({
      ok: true,
      sharing: PERSONAL,
    });
  });

  it("saves Personal through the form, refuses Family, and allows bulk Personal only", async () => {
    const h = await household();
    const id = await familyRow(h.owner, h.familyId, h.accountId);
    await setFamilySharing(h.owner, false);

    const explicit = await actAs(h.owner, () =>
      saveTransaction(saveForm(h.accountId, { scope: "family" })),
    );
    expect(explicit).toEqual({ ok: false, error: FAMILY_SHARING_OFF_MESSAGE });
    const plain = await actAs(h.owner, () =>
      saveTransaction(saveForm(h.accountId)),
    );
    expect(plain.ok).toBe(true);
    const saved = (await db.select().from(financeTransactions)).find(
      (r) => r.description === "Tea",
    );
    expect(saved).toMatchObject({ scope: "personal", sharedFamilyId: null });

    const toFamily = await actAs(h.owner, () =>
      applyTransactionScope([id], "family", h.familyId),
    );
    expect(toFamily).toEqual({ ok: false, error: FAMILY_SHARING_OFF_MESSAGE });
    const toPersonal = await actAs(h.owner, () =>
      applyTransactionScope([id], "personal"),
    );
    expect(toPersonal.ok).toBe(true);
  });

  it("hides the Finance controls without a Family scope, but keeps the owner's settings", async () => {
    const h = await household();
    const accounts = [{ id: h.accountId, defaultScope: null }];
    expect(await loadFamilyScope(h.owner.id, accounts)).toMatchObject({
      sharingEnabled: true,
    });
    await setFamilySharing(h.owner, false);
    expect(await loadFamilyScope(h.owner.id, accounts)).toBeNull();
    expect(
      await loadFamilyScope(h.owner.id, accounts, { includeOff: true }),
    ).toMatchObject({ sharingEnabled: false, familyId: h.familyId });
  });

  it("restores the very same rows and grants when turned back on", async () => {
    const h = await household();
    await familyRow(h.owner, h.familyId, h.accountId, "One");
    await familyRow(h.owner, h.familyId, h.accountId, "Two");
    await db
      .update(financeAccounts)
      .set({ defaultScope: "family" })
      .where(eq(financeAccounts.id, h.accountId));
    const snapshot = async () => ({
      rows: (await db.select().from(financeTransactions)).sort((a, b) =>
        a.id.localeCompare(b.id),
      ),
      grants: await db.select().from(financeAccountShare),
      accounts: await db.select().from(financeAccounts),
    });
    const before = await snapshot();
    const book = await listFamilyTransactions(h.submitter);

    await setFamilySharing(h.owner, false);
    expect((await listFamilyTransactions(h.submitter)).ok).toBe(false);
    expect(await snapshot()).toEqual(before);

    await setFamilySharing(h.owner, true);
    expect(await snapshot()).toEqual(before);
    expect(await listFamilyTransactions(h.submitter)).toEqual(book);
  });
});

describe("tools", () => {
  const call = (
    who: Person,
    name: string,
    input: Record<string, unknown> = {},
  ) =>
    actAs(who, () =>
      runAssistantTool(name, input, {
        ownerId: who.id,
        siteAdmin: who.role === "admin",
      }),
    );
  const find = (name: string) => FAMILY_TOOLS.find((t) => t.name === name);

  it("annotates the new tools honestly", () => {
    const own = find("set_family_sharing");
    expect(own).toMatchObject({ write: true, admin: false, finance: false });
    expect(own?.destructive).toBeFalsy();
    expect(scopesFor(own as never)).toEqual([FAMILY_READ, FAMILY_WRITE]);
    for (const name of [
      "admin_set_families_enabled",
      "admin_set_family_sharing",
    ]) {
      const tool = find(name);
      expect(tool).toMatchObject({ write: true, admin: true });
      expect(tool?.destructive).toBeFalsy();
      expect(scopesFor(tool as never)).toEqual([ADMIN_READ, ADMIN_WRITE]);
    }
  });

  it("reports both switches and lets only the owner change the family's", async () => {
    const h = await household();
    const read = async () =>
      JSON.parse((await call(h.owner, "get_family")).content);
    expect(await read()).toMatchObject({
      sharingEnabled: true,
      siteFamiliesEnabled: true,
    });

    const refused = await call(h.submitter, "set_family_sharing", {
      enabled: false,
    });
    expect(refused.error).toBe(true);
    expect(
      (await call(h.owner, "set_family_sharing", { enabled: false })).error,
    ).toBe(false);
    expect(await read()).toMatchObject({ sharingEnabled: false });
    const book = await call(h.submitter, "list_family_transactions");
    expect(book.error).toBe(true);
    expect(book.content).toContain(FAMILY_SHARING_OFF_MESSAGE);
  });

  it("lets a site admin flip the site and a family, and refuses everyone else", async () => {
    const h = await household();
    const admin = await seedUser("Boss");
    const plain = await seedUser("Plain", "user");

    expect(
      (await call(plain, "admin_set_families_enabled", { enabled: false }))
        .error,
    ).toBe(true);
    expect(
      (await call(admin, "admin_set_families_enabled", { enabled: false }))
        .error,
    ).toBe(false);
    const state = JSON.parse((await call(h.owner, "get_family")).content);
    expect(state.siteFamiliesEnabled).toBe(false);
    const create = await call(h.owner, "create_family", { name: "X" });
    expect(create.error).toBe(true);
    await call(admin, "admin_set_families_enabled", { enabled: true });

    expect(
      (
        await call(admin, "admin_set_family_sharing", {
          familyId: h.familyId,
          enabled: false,
        })
      ).error,
    ).toBe(false);
    const listed = JSON.parse(
      (await call(admin, "admin_list_families")).content,
    );
    expect(listed[0]).toMatchObject({
      familyId: h.familyId,
      sharingEnabled: false,
    });
  });
});
