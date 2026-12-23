import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { actAs } from "@/lib/actions";
import { db } from "@/lib/db";
import { member, organization, user } from "@/lib/db/schema/auth";
import {
  financeAccountShare,
  financeAccounts,
  financeTransactions,
} from "@/lib/db/schema/finance";
import { newFinanceAccountId, newFinanceTransactionId } from "@/lib/ids";
import { runTool } from "./assistant-tools";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

type Person = typeof user.$inferSelect;

async function seedUser(): Promise<Person> {
  const id = randomUUID();
  const [row] = await db
    .insert(user)
    .values({
      id,
      name: `Person ${id.slice(0, 4)}`,
      email: `${id}@example.com`,
      role: "admin",
    })
    .returning();
  return row;
}

async function seedFamily() {
  const owner = await seedUser();
  const wife = await seedUser();
  const [family] = await db
    .insert(organization)
    .values({
      id: randomUUID(),
      name: "The Smiths",
      slug: `family-${randomUUID()}`,
    })
    .returning();
  for (const [person, role] of [
    [owner, "owner"],
    [wife, "member"],
  ] as const) {
    await db.insert(member).values({
      id: randomUUID(),
      organizationId: family.id,
      userId: person.id,
      role,
    });
  }
  const account = newFinanceAccountId();
  await db
    .insert(financeAccounts)
    .values({ id: account, userId: owner.id, type: "savings", name: "Main" });
  return { owner, wife, account, familyId: family.id };
}

const call = (owner: Person, name: string, input: Record<string, unknown>) =>
  actAs(owner, () => runTool(name, input, { ownerId: owner.id }));

describe("scope tools", () => {
  it("asks for a scope when the owner's preference is Ask each time", async () => {
    const { owner, account } = await seedFamily();
    const input = {
      amount: 250,
      description: "Groceries",
      accountId: account,
    };
    const asked = await call(owner, "save_transaction", input);
    expect(asked).toMatchObject({ error: true });
    expect(asked.content).toMatch(/Personal or Family/);

    const saved = await call(owner, "save_transaction", {
      ...input,
      scope: "family",
    });
    expect(saved.error).toBeFalsy();
    const [row] = await db.select().from(financeTransactions);
    expect(row.scope).toBe("family");
  });

  it("previews first and applies only with confirm", async () => {
    const { owner, account } = await seedFamily();
    const saved = await call(owner, "save_transaction", {
      amount: 250,
      description: "Groceries",
      accountId: account,
      scope: "personal",
    });
    expect(saved.error).toBeFalsy();
    const [row] = await db.select().from(financeTransactions);

    const preview = await call(owner, "set_transaction_scope", {
      ids: [row.id],
      scope: "family",
    });
    expect(JSON.parse(preview.content)).toMatchObject({
      applied: false,
      preview: { willChange: 1, audience: { familyName: "The Smiths" } },
    });
    expect((await db.select().from(financeTransactions))[0].scope).toBe(
      "personal",
    );

    const { familyId } = JSON.parse(preview.content).preview;
    expect(familyId).toEqual(expect.any(String));

    // Without the previewed family the confirmation is refused.
    const unbound = await call(owner, "set_transaction_scope", {
      ids: [row.id],
      scope: "family",
      confirm: true,
    });
    expect(unbound.error).toBe(true);
    expect((await db.select().from(financeTransactions))[0].scope).toBe(
      "personal",
    );

    const applied = await call(owner, "set_transaction_scope", {
      ids: [row.id],
      scope: "family",
      confirm: true,
      familyId,
    });
    expect(applied.error).toBeFalsy();
    expect((await db.select().from(financeTransactions))[0].scope).toBe(
      "family",
    );
  });

  it("shares an account and reads the grant back with ids and names", async () => {
    const { owner, wife, account } = await seedFamily();
    const shared = await call(owner, "set_account_sharing", {
      accountId: account,
      memberId: wife.id,
      level: "view",
    });
    expect(shared.error).toBeFalsy();
    expect(await db.select().from(financeAccountShare)).toHaveLength(1);

    await call(owner, "set_account_default_scope", {
      accountId: account,
      scope: "family",
    });
    await call(owner, "set_family_default", { preference: "personal" });

    const read = JSON.parse((await call(owner, "list_accounts", {})).content);
    expect(read.familyDefault).toBe("personal");
    expect(read.family.members).toEqual([{ id: wife.id, name: wife.name }]);
    expect(read.accounts[0]).toMatchObject({
      id: account,
      defaultScope: "family",
      sharing: [
        {
          memberId: wife.id,
          name: wife.name,
          level: "view",
          showBalance: false,
        },
      ],
    });
  });

  it("reports scope on searched transactions", async () => {
    const { owner, account } = await seedFamily();
    await db.insert(financeTransactions).values({
      id: newFinanceTransactionId(),
      userId: owner.id,
      accountId: account,
      direction: "debit",
      amount: 10_000,
      occurredAt: new Date(),
      description: "Tea",
    });
    const found = JSON.parse(
      (await call(owner, "search_transactions", {})).content,
    );
    expect(found.transactions[0].scope).toBe("personal");
  });
});
