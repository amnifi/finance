import { describe, expect, it } from "vitest";
import type { CategoryLike } from "./categories";
import {
  DEFAULT_CATEGORIES,
  planDefaultCategories,
} from "./default-categories";

const counter = () => {
  let n = 0;
  return () => `new${++n}`;
};

const total = Object.values(DEFAULT_CATEGORIES)
  .flat()
  .reduce((sum, root) => sum + 1 + root.children.length, 0);

describe("planDefaultCategories", () => {
  it("plans the whole set for an owner with none, parents first", () => {
    const plan = planDefaultCategories([], counter());
    expect(plan).toHaveLength(total);
    const seen = new Set<string>();
    for (const row of plan) {
      if (row.parentId) expect(seen.has(row.parentId)).toBe(true);
      seen.add(row.id);
    }
  });

  it("adds nothing when run over its own result", () => {
    const first = planDefaultCategories([], counter());
    expect(planDefaultCategories(first, counter())).toEqual([]);
  });

  it("reuses an existing category, ignoring case, and fills in below it", () => {
    const existing: CategoryLike[] = [
      { id: "mine", parentId: null, kind: "expense", name: "food & DINING" },
      { id: "g", parentId: "mine", kind: "expense", name: "Groceries" },
    ];
    const plan = planDefaultCategories(existing, counter());
    expect(plan.some((c) => c.name === "Food & dining")).toBe(false);
    expect(plan.some((c) => c.name === "Groceries")).toBe(false);
    expect(plan.find((c) => c.name === "Restaurants")?.parentId).toBe("mine");
    expect(plan).toHaveLength(total - 2);
  });

  it("gives children the kind of a reused parent", () => {
    const existing: CategoryLike[] = [
      { id: "s", parentId: null, kind: "expense", name: "Salary" },
    ];
    const plan = planDefaultCategories(existing, counter());
    expect(plan.find((c) => c.name === "Bonus")?.kind).toBe("expense");
  });
});
