import { describe, expect, it } from "vitest";
import {
  buildCategoryTree,
  type CategoryLike,
  categoryPath,
  descendantIds,
  flattenCategoryTree,
  validateCategoryParent,
} from "./categories";

const cat = (
  id: string,
  name: string,
  parentId: string | null = null,
): CategoryLike => ({ id, name, parentId, kind: "expense" });

const rows = [
  cat("food", "Food"),
  cat("groceries", "Groceries", "food"),
  cat("dining", "Dining out", "food"),
  cat("cafe", "Cafés", "dining"),
  cat("bills", "Bills"),
];

describe("buildCategoryTree", () => {
  it("nests children under parents, siblings sorted by name", () => {
    const tree = buildCategoryTree(rows);
    expect(tree.map((n) => n.name)).toEqual(["Bills", "Food"]);
    const food = tree[1];
    expect(food.children.map((n) => n.name)).toEqual([
      "Dining out",
      "Groceries",
    ]);
    expect(food.children[0].children[0]).toMatchObject({
      name: "Cafés",
      depth: 2,
    });
  });

  it("treats a row with a missing parent as top-level", () => {
    const tree = buildCategoryTree([cat("orphan", "Orphan", "gone")]);
    expect(tree).toHaveLength(1);
    expect(tree[0].depth).toBe(0);
  });

  it("does not loop on a cycle already in the data", () => {
    const tree = buildCategoryTree([
      cat("a", "A", "b"),
      cat("b", "B", "a"),
      cat("c", "C"),
    ]);
    expect(tree.map((n) => n.name)).toEqual(["C"]);
  });
});

describe("flattenCategoryTree", () => {
  it("lists the tree depth-first", () => {
    expect(
      flattenCategoryTree(buildCategoryTree(rows)).map(
        (n) => `${n.depth}:${n.name}`,
      ),
    ).toEqual(["0:Bills", "0:Food", "1:Dining out", "2:Cafés", "1:Groceries"]);
  });
});

describe("descendantIds", () => {
  it("finds every level below, not the category itself", () => {
    expect([...descendantIds(rows, "food")].sort()).toEqual([
      "cafe",
      "dining",
      "groceries",
    ]);
    expect(descendantIds(rows, "bills").size).toBe(0);
  });
});

describe("categoryPath", () => {
  it("names each level from the top", () => {
    expect(categoryPath(rows, "cafe")).toEqual(["Food", "Dining out", "Cafés"]);
  });
});

describe("validateCategoryParent", () => {
  it("allows top-level and an unrelated parent", () => {
    expect(validateCategoryParent(rows, "dining", null)).toBeNull();
    expect(validateCategoryParent(rows, "dining", "bills")).toBeNull();
    expect(validateCategoryParent(rows, null, "food")).toBeNull();
  });

  it("refuses itself, a descendant, or a missing parent", () => {
    expect(validateCategoryParent(rows, "food", "food")).toMatch(/itself/);
    expect(validateCategoryParent(rows, "food", "cafe")).toMatch(
      /own subcategories/,
    );
    expect(validateCategoryParent(rows, null, "gone")).toMatch(/no longer/);
  });
});
