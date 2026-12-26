import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { user } from "@/lib/db/schema/auth";
import {
  financeCategories,
  financeCategoryRules,
  financeEmbeddings,
  financeSubscriptions,
  financeTransactions,
} from "@/lib/db/schema/finance";
import {
  newFinanceCategoryId,
  newFinanceCategoryRuleId,
  newFinanceSubscriptionId,
  newFinanceTransactionId,
} from "@/lib/ids";

/**
 * The provider is faked: each text gets a vector pointing along the payee it
 * mentions, so the SQL (pgvector distances, the lateral neighbour lookups)
 * runs for real against Postgres with answers the test can predict.
 */
const calls: string[][] = [];
let provider = "openrouter";
vi.mock("@/lib/ai/embed", () => ({
  embeddingTarget: async () => ({
    provider,
    baseUrl: "http://embeddings.invalid",
    apiKey: "test",
    model: "test-embed",
  }),
  embed: async (_target: unknown, texts: string[]) => {
    calls.push(texts);
    return texts.map(vectorOf);
  },
}));

function vectorOf(text: string): number[] {
  const t = text.toLowerCase();
  if (/swiggy|bundl|food|eating/.test(t)) return [1, 0.05, 0];
  if (/uber|cab|travel/.test(t)) return [0, 1, 0.05];
  return [0.05, 0, 1];
}

const {
  filedNeighbours,
  samePayeePairs,
  semanticMatches,
  subscriptionAliases,
  syncFinanceEmbeddings,
} = await import("./embedding-store");

let owner: string;
let food: string;
let travel: string;

async function txn(counterparty: string, categoryId: string | null) {
  const id = newFinanceTransactionId();
  await db.insert(financeTransactions).values({
    id,
    userId: owner,
    direction: "debit",
    amount: 250_00,
    occurredAt: new Date("2026-10-01T10:00:00Z"),
    description: `UPI to ${counterparty}`,
    counterparty,
    categoryId,
  });
  return id;
}

beforeEach(async () => {
  calls.length = 0;
  provider = "openrouter";
  owner = randomUUID();
  await db
    .insert(user)
    .values({ id: owner, name: "Test User", email: `${owner}@example.com` });
  food = newFinanceCategoryId();
  travel = newFinanceCategoryId();
  await db.insert(financeCategories).values([
    { id: food, userId: owner, kind: "expense", name: "Eating out" },
    { id: travel, userId: owner, kind: "expense", name: "Travel" },
  ]);
});

describe("syncFinanceEmbeddings", () => {
  it("embeds every source once and re-embeds only changed text", async () => {
    await txn("Swiggy", food);
    const changing = await txn("Uber", travel);
    await db.insert(financeCategoryRules).values({
      id: newFinanceCategoryRuleId(),
      userId: owner,
      merchantKey: "swiggy",
      categoryId: food,
    });

    const first = await syncFinanceEmbeddings();
    expect(first).toMatchObject({ embedded: 5, left: 0, error: null });

    const again = await syncFinanceEmbeddings();
    expect(again.embedded).toBe(0);

    await db
      .update(financeTransactions)
      .set({ notes: "Airport cab", updatedAt: new Date(Date.now() + 1000) })
      .where(eq(financeTransactions.id, changing));
    const third = await syncFinanceEmbeddings();
    expect(third.embedded).toBe(1);
    expect(calls.at(-1)?.[0]).toContain("Notes: Airport cab");
  });

  it("re-embeds when another provider uses the same model ID", async () => {
    provider = `custom-${randomUUID()}`;
    await txn("Swiggy", food);
    expect((await syncFinanceEmbeddings()).embedded).toBe(3);
    expect((await syncFinanceEmbeddings()).embedded).toBe(0);
    provider = `custom-${randomUUID()}`;
    expect((await syncFinanceEmbeddings()).embedded).toBe(3);
  });

  it("drops a vector with its row", async () => {
    const id = await txn("Swiggy", food);
    await syncFinanceEmbeddings();
    await db.delete(financeTransactions).where(eq(financeTransactions.id, id));
    const left = await db
      .select()
      .from(financeEmbeddings)
      .where(eq(financeEmbeddings.transactionId, id));
    expect(left).toEqual([]);
  });
});

describe("lookups", () => {
  it("finds a new row's filed neighbours", async () => {
    await txn("Swiggy", food);
    await txn("Swiggy Instamart", food);
    await txn("Uber", travel);
    const fresh = await txn("BUNDL TECHNOLOGIES", null);
    await syncFinanceEmbeddings();

    const found = await filedNeighbours(owner, [fresh]);
    const neighbours = found.get(fresh) ?? [];
    expect(neighbours[0]).toMatchObject({ categoryId: food });
    expect(neighbours[0].similarity).toBeGreaterThan(0.99);
    expect(neighbours.some((n) => n.categoryId === travel)).toBe(true);
  });

  it("matches a search by meaning, rows and categories both", async () => {
    const swiggy = await txn("Swiggy", null);
    await txn("Uber", null);
    await syncFinanceEmbeddings();

    const matches = await semanticMatches(owner, "food delivery");
    expect(matches?.transactionIds).toEqual([swiggy]);
    expect(matches?.categoryIds).toEqual([food]);
  });

  it("reads two spellings of one payee as the same", async () => {
    const a = await txn("Swiggy", null);
    const b = await txn("BUNDL TECHNOLOGIES", null);
    const c = await txn("Uber", null);
    await syncFinanceEmbeddings();

    const same = await samePayeePairs(owner, [
      [a, b],
      [a, c],
    ]);
    expect([...same]).toHaveLength(1);
  });

  it("carries a subscription decision to a new spelling", async () => {
    await db.insert(financeSubscriptions).values({
      id: newFinanceSubscriptionId(),
      userId: owner,
      merchantKey: "swiggy one",
      label: "Swiggy One",
      decision: "cancel",
    });
    const latest = await txn("BUNDL TECHNOLOGIES", null);
    await syncFinanceEmbeddings();

    const aliases = await subscriptionAliases(
      owner,
      new Map([["bundl technologies", latest]]),
    );
    expect(aliases.get("bundl technologies")).toBe("swiggy one");
  });

  it("never reads another owner's vectors", async () => {
    await txn("Swiggy", food);
    const fresh = await txn("Swiggy", null);
    await syncFinanceEmbeddings();
    const stranger = randomUUID();
    await db.insert(user).values({
      id: stranger,
      name: "Stranger",
      email: `${stranger}@example.com`,
    });
    expect((await filedNeighbours(stranger, [fresh])).size).toBe(0);
    expect(await semanticMatches(stranger, "swiggy")).toEqual({
      transactionIds: [],
      categoryIds: [],
    });
  });
});
