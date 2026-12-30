import { randomUUID } from "node:crypto";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { DashboardPanels } from "@/app/app/finance/_components/finance-dashboard";
import {
  previewDashboardChange,
  resolveAssistantCalls,
} from "@/app/app/finance/assistant-actions";
import { readDashboard } from "@/app/app/finance/dashboard-reads";
import { actAs } from "@/lib/actions";
import { db } from "@/lib/db";
import { appAccess } from "@/lib/db/schema/access";
import { auditLogs } from "@/lib/db/schema/audit";
import { user } from "@/lib/db/schema/auth";
import {
  financeAccounts,
  financeAssistantChats,
  financeCategories,
  financeMailQueries,
  financeTransactions,
} from "@/lib/db/schema/finance";
import {
  dashboardProgram,
  panel,
  panelLabels,
  parseDashboard,
} from "./dashboard";
import { identity, rpc } from "./mcp-test-client";

vi.mock("@/lib/rate-limit", () => ({
  consumeRateLimit: async () => ({ allowed: true }),
}));
async function seed() {
  const id = randomUUID();
  const [person] = await db
    .insert(user)
    .values({ id, name: "Fixture", email: `${id}@example.com` })
    .returning();
  await db.insert(appAccess).values({ userId: id, app: "finance" });
  return person;
}
const layout = {
  title: "Monthly review",
  panels: ["Spending", "Family"],
  month: "2026-12",
};
it("accepts only known components and never evaluates user text", () => {
  const parsed = parseDashboard(
    JSON.stringify({
      ...layout,
      title: "Click()",
      expense: { occurredAt: "2026-12-01T10:00", amount: 25 },
    }),
  );
  expect(parsed).toBeTruthy();
  if (parsed)
    expect(dashboardProgram(parsed)).toBe(
      "root = Dashboard([Spending(), Family()])",
    );
  for (const bad of [
    { panels: ["Family", "Family"] },
    { panels: ["Script()"] },
    { month: "2026-13" },
    { rule: { autoConfirm: true } },
  ]) {
    expect(parseDashboard(JSON.stringify({ ...layout, ...bad }))).toBeNull();
  }
});
it("registers dashboard tools, scopes ledger data and saves only layouts for the caller", async () => {
  const owner = await seed(),
    other = await seed();
  identity.sub = owner.id;
  for (const id of [owner.id, other.id]) {
    await db.insert(financeTransactions).values({
      id: randomUUID(),
      userId: id,
      amount: 12345,
      description: "Lunch",
      occurredAt: new Date("2026-12-12T12:00Z"),
      direction: "debit",
      status: "confirmed",
      source: "manual",
    });
  }
  const { tools } = await rpc("tools/list");
  for (const [name, readOnlyHint] of Object.entries({
    list_dashboards: true,
    save_dashboard: false,
    spending_by_scope: true,
  })) {
    expect(tools).toContainEqual(
      expect.objectContaining({
        name,
        annotations: expect.objectContaining({ readOnlyHint }),
      }),
    );
  }
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const response = await rpc("tools/call", { name, arguments: args });
    expect(response.isError, response.content[0].text).toBe(false);
    return JSON.parse(response.content[0].text);
  };
  expect(await call("spending_by_scope", { month: layout.month })).toEqual([
    { scope: "personal", total: 123.45, transactions: 1 },
  ]);
  const {
    data: { id },
  } = await call("save_dashboard", layout);
  expect((await call("list_dashboards")).dashboards).toEqual([
    { id, ...layout },
  ]);
  expect(await db.select().from(auditLogs)).toContainEqual(
    expect.objectContaining({
      action: "finance.dashboard.saved",
      actorId: owner.id,
      userId: owner.id,
      targetId: id,
    }),
  );
  identity.sub = other.id;
  expect((await call("list_dashboards")).dashboards).toEqual([]);
  const data = await actAs(owner, () =>
    readDashboard({
      panels: panel.options,
      month: layout.month,
      filters: {},
      compare: true,
    }),
  );
  expect(data.transactions?.rows).toHaveLength(1);
  expect(data.family?.[0].total).toBe(123.45);
  expect(data.summary).toBeTruthy();
  const html = renderToStaticMarkup(
    createElement(DashboardPanels, {
      layout: { title: "Overview", panels: panel.options },
      data,
      filters: {},
      search: vi.fn(),
      compare: false,
      toggleCompare: vi.fn(),
    }),
  );
  for (const label of Object.values(panelLabels)) expect(html).toContain(label);
  expect(html).toContain("Lunch");
  expect(html).toContain("₹123.45");
});
it("queues a form once, saves only after approval and rejects a replay", async () => {
  const person = await seed();
  await actAs(person, async () => {
    const proposed = await previewDashboardChange(
      null,
      { name: "save_dashboard", input: layout },
      null,
    );
    if (!proposed.ok) throw new Error(proposed.error);
    const { chatId, state } = proposed.data;
    expect(await db.select().from(financeAssistantChats)).toHaveLength(1);
    const ids = state.pending?.map((p) => p.id) ?? [];
    expect(ids).toHaveLength(1);
    const approved = await resolveAssistantCalls(chatId, ids);
    expect(approved.ok).toBe(true);
    expect((await resolveAssistantCalls(chatId, ids)).ok).toBe(false);
    expect(await db.select().from(financeAssistantChats)).toHaveLength(2);
  });
});

it("keeps a declined expense off the ledger and posts edited fields only once", async () => {
  const person = await seed();
  const accountId = randomUUID();
  await db.insert(financeAccounts).values({
    id: accountId,
    userId: person.id,
    type: "cash",
    name: "Wallet",
    balance: 100000,
  });
  await actAs(person, async () => {
    for (const accept of [false, true]) {
      const proposal = await previewDashboardChange(
        null,
        {
          name: "save_transaction",
          input: {
            accountId,
            amount: 87.45,
            occurredAt: "2026-12-10T18:35",
            description: "Dinner",
            scope: "personal",
            type: "transaction",
            direction: "debit",
          },
        },
        null,
      );
      if (!proposal.ok) throw new Error(proposal.error);
      expect(await db.select().from(financeTransactions)).toHaveLength(0);
      const { chatId, state } = proposal.data;
      expect(state.pending?.[0].details).toContainEqual(
        expect.objectContaining({ value: "Wallet" }),
      );
      await resolveAssistantCalls(
        chatId,
        accept ? (state.pending?.map((p) => p.id) ?? []) : [],
      );
      expect(await db.select().from(financeTransactions)).toHaveLength(
        accept ? 1 : 0,
      );
    }
    const [wallet] = await db.select().from(financeAccounts);
    expect(wallet.balance).toBe(91255);
    const proposal = await previewDashboardChange(
      null,
      {
        name: "save_mail_query",
        input: {
          name: "Card alerts",
          conditions: {
            combinator: "and",
            conditions: [
              { field: "from", value: "hdfcbank.net" },
              { field: "subject", value: "debit" },
            ],
          },
        },
      },
      null,
    );
    if (!proposal.ok) throw new Error(proposal.error);
    await resolveAssistantCalls(
      proposal.data.chatId,
      proposal.data.state.pending?.map((p) => p.id) ?? [],
    );
    expect(await db.select().from(financeMailQueries)).toMatchObject([
      { name: "Card alerts", autoImport: false, autoConfirm: false },
    ]);
  });
});

it("pages complete category records through MCP without limiting the dashboard picker", async () => {
  const person = await seed();
  identity.sub = person.id;
  const rows = Array.from({ length: 95 }, (_, i) => ({
    id: randomUUID(),
    userId: person.id,
    kind: "expense" as const,
    name: `Category ${String(i).padStart(2, "0")} ${"x".repeat(55)}`,
  }));
  await db.insert(financeCategories).values(rows);
  await db.insert(financeCategories).values({
    id: randomUUID(),
    userId: person.id,
    parentId: rows[94].id,
    kind: "expense",
    name: "Water",
  });
  const read = async (args: Record<string, unknown>) => {
    const response = await rpc("tools/call", {
      name: "list_categories",
      arguments: args,
    });
    expect(response.isError).toBe(false);
    return JSON.parse(response.content[0].text);
  };
  const ids: string[] = [];
  do {
    const page = await read({ offset: ids.length, limit: 50 });
    expect(page.total).toBe(96);
    expect(page.categories.length).toBeGreaterThan(0);
    expect(page.categories.length).toBeLessThan(50);
    ids.push(...page.categories.map((row: { id: string }) => row.id));
    expect(page.more).toBe(ids.length < 96);
    expect(page.nextOffset).toBe(page.more ? ids.length : null);
  } while (ids.length < 96);
  expect(new Set(ids).size).toBe(96);
  const filtered = await read({ query: "CATEGORY 94", kind: "expense" });
  expect(filtered.categories.map((c: { name: string }) => c.name)).toEqual([
    rows[94].name,
    "Water",
  ]);
  expect((await read({ query: "water", kind: "income" })).categories).toEqual(
    [],
  );
  const data = await actAs(person, () =>
    readDashboard({
      panels: ["Expense"],
      month: "2026-12",
      filters: {},
      compare: false,
    }),
  );
  expect(data.categories).toHaveLength(96);
  expect(data.categories?.at(-1)?.path).toBe(`${rows[94].name} > Water`);
});
