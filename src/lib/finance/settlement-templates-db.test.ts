import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { actAs } from "@/lib/actions";
import { replaceUserApps } from "@/lib/app-access";
import { db } from "@/lib/db";
import { user } from "@/lib/db/schema/auth";
import {
  financeAccounts,
  financeCategories,
  financeSettlementItems,
  financeSettlements,
} from "@/lib/db/schema/finance";
import {
  newFinanceAccountId,
  newFinanceCategoryId,
  newFinanceSettlementId,
  newFinanceSettlementItemId,
} from "@/lib/ids";
import { findTool, runTool } from "./assistant-tools";

// The tools import the server actions, which import the auth server; none
// of these tests reaches a session.
vi.mock("@/lib/auth", () => ({ auth: {} }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

async function seed() {
  const id = randomUUID();
  const [owner] = await db
    .insert(user)
    .values({ id, name: "Test User", email: `${id}@example.com` })
    .returning();
  // Finance writes need the Finance app, which a plain user must be given.
  await replaceUserApps(id, ["finance"], id);
  const bank = newFinanceAccountId();
  const card = newFinanceAccountId();
  await db.insert(financeAccounts).values([
    { id: bank, userId: id, name: "Bank", type: "savings", balance: 5000000 },
    {
      id: card,
      userId: id,
      name: "Card",
      type: "credit_card",
      balance: 1234500,
    },
  ]);
  const food = newFinanceCategoryId();
  await db.insert(financeCategories).values({
    id: food,
    userId: id,
    name: "Food",
    kind: "expense",
  });
  const settlementId = newFinanceSettlementId();
  await db.insert(financeSettlements).values({
    id: settlementId,
    userId: id,
    month: "2026-09",
    periodStart: new Date("2026-09-30T04:00:00Z"),
  });
  const line = {
    settlementId,
    userId: id,
    accountId: bank,
  };
  await db.insert(financeSettlementItems).values([
    {
      ...line,
      id: newFinanceSettlementItemId(),
      name: "Rent",
      amount: 2000000,
      position: 0,
    },
    {
      ...line,
      id: newFinanceSettlementItemId(),
      name: "Card",
      type: "bill_settlement",
      targetAccountId: card,
      amount: 999900,
      position: 1,
    },
    {
      ...line,
      id: newFinanceSettlementItemId(),
      section: "budget",
      name: "Food",
      categoryId: food,
      amount: 800000,
      position: 2,
    },
  ]);
  return { owner, ownerId: id, settlementId };
}

type Seeded = Awaited<ReturnType<typeof seed>>;

async function call(
  { owner, ownerId }: Seeded,
  name: string,
  input: Record<string, unknown>,
) {
  const answer = await actAs(owner, () => runTool(name, input, { ownerId }));
  expect(answer.error, answer.content).toBe(false);
  return JSON.parse(answer.content);
}

function linesOf(ownerId: string, month: string) {
  return db
    .select({
      name: financeSettlementItems.name,
      section: financeSettlementItems.section,
      amount: financeSettlementItems.amount,
      transactionId: financeSettlementItems.transactionId,
    })
    .from(financeSettlementItems)
    .innerJoin(
      financeSettlements,
      eq(financeSettlements.id, financeSettlementItems.settlementId),
    )
    .where(
      and(
        eq(financeSettlements.userId, ownerId),
        eq(financeSettlements.month, month),
      ),
    )
    .orderBy(financeSettlementItems.position);
}

describe("settlement templates through the tools", () => {
  it("starts a cycle from a template, with the card at what it owes", async () => {
    const seeded = await seed();
    await call(seeded, "save_settlement_template", {
      settlementId: seeded.settlementId,
      name: "Usual",
    });
    const [template] = await call(seeded, "list_settlement_templates", {});
    expect(template.items.map((i: { amount: number }) => i.amount)).toEqual([
      20000,
      null,
      8000,
    ]);

    await call(seeded, "start_settlement", {
      month: "2026-10",
      periodStart: "2026-10-30T09:00",
      templateId: template.id,
    });
    expect(await linesOf(seeded.ownerId, "2026-10")).toMatchObject([
      { name: "Rent", section: "bills", amount: 2000000 },
      { name: "Card", section: "bills", amount: 1234500 },
      { name: "Food", section: "budget", amount: 800000 },
    ]);
  });

  it("adds only what is missing, and replacing keeps paid lines", async () => {
    const seeded = await seed();
    const { ownerId, settlementId } = seeded;
    await call(seeded, "save_settlement_template", {
      settlementId,
      name: "Usual",
    });
    const [template] = await call(seeded, "list_settlement_templates", {});

    const same = await call(seeded, "apply_settlement_template", {
      settlementId,
      templateId: template.id,
    });
    expect(same.data).toEqual({ added: 0, removed: 0 });

    // Rent is paid and the budget was changed since the template was saved.
    await db
      .update(financeSettlementItems)
      .set({ doneAt: new Date(), recordTransaction: false })
      .where(
        and(
          eq(financeSettlementItems.userId, ownerId),
          eq(financeSettlementItems.name, "Rent"),
        ),
      );
    await db
      .update(financeSettlementItems)
      .set({ amount: 100 })
      .where(
        and(
          eq(financeSettlementItems.userId, ownerId),
          eq(financeSettlementItems.section, "budget"),
        ),
      );

    const replaced = await call(seeded, "apply_settlement_template", {
      settlementId,
      templateId: template.id,
      replace: true,
    });
    expect(replaced.data).toEqual({ added: 2, removed: 2 });
    expect(await linesOf(ownerId, "2026-09")).toMatchObject([
      { name: "Rent", amount: 2000000 },
      { name: "Card", amount: 1234500 },
      { name: "Food", amount: 800000 },
    ]);
  });

  it("adds a line once when two applies race", async () => {
    const seeded = await seed();
    const { ownerId, settlementId } = seeded;
    await call(seeded, "save_settlement_template", {
      settlementId,
      name: "Usual",
    });
    const [template] = await call(seeded, "list_settlement_templates", {});
    await db
      .delete(financeSettlementItems)
      .where(
        and(
          eq(financeSettlementItems.userId, ownerId),
          eq(financeSettlementItems.name, "Rent"),
        ),
      );

    const input = { settlementId, templateId: template.id };
    const answers = await Promise.all([
      call(seeded, "apply_settlement_template", input),
      call(seeded, "apply_settlement_template", input),
    ]);
    expect(answers.map((a) => a.data.added).sort()).toEqual([0, 1]);
    const lines = await linesOf(ownerId, "2026-09");
    expect(lines.filter((l) => l.name === "Rent")).toHaveLength(1);
  });

  it("asks before a save that can overwrite a template", () => {
    expect(findTool("save_settlement_template")?.destructive).toBe(true);
  });

  it("refuses a second template of the same name", async () => {
    const seeded = await seed();
    const input = { settlementId: seeded.settlementId, name: "Usual" };
    await call(seeded, "save_settlement_template", input);
    const again = await actAs(seeded.owner, () =>
      runTool("save_settlement_template", input, { ownerId: seeded.ownerId }),
    );
    expect(again.error).toBe(true);
    expect(again.content).toContain("already have a template");
  });
});
