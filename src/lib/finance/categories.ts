import type { FinanceCategoryKind } from "@/lib/db/schema/finance";

export const CATEGORY_KIND_LABEL: Record<FinanceCategoryKind, string> = {
  expense: "Expense",
  income: "Income",
};

export type CategoryLike = {
  id: string;
  parentId: string | null;
  kind: FinanceCategoryKind;
  name: string;
};

export type CategoryNode<T extends CategoryLike> = T & {
  depth: number;
  children: CategoryNode<T>[];
};

const byName = (a: CategoryLike, b: CategoryLike) =>
  a.name.localeCompare(b.name, undefined, { sensitivity: "base" });

/**
 * Assembles the flat rows into trees, siblings sorted by name. A row whose
 * parent is missing is treated as top-level rather than dropped, so nothing
 * the owner created can vanish from the page.
 */
export function buildCategoryTree<T extends CategoryLike>(
  categories: readonly T[],
): CategoryNode<T>[] {
  const ids = new Set(categories.map((c) => c.id));
  const childrenOf = new Map<string | null, T[]>();
  for (const category of categories) {
    const parent =
      category.parentId && ids.has(category.parentId)
        ? category.parentId
        : null;
    const siblings = childrenOf.get(parent) ?? [];
    siblings.push(category);
    childrenOf.set(parent, siblings);
  }

  // `seen` guards against a cycle already in the data: each row is placed
  // once, and a loop with no way in from the top is simply left out.
  const seen = new Set<string>();
  const build = (parent: string | null, depth: number): CategoryNode<T>[] =>
    (childrenOf.get(parent) ?? [])
      .filter((c) => !seen.has(c.id))
      .sort(byName)
      .map((c) => {
        seen.add(c.id);
        return { ...c, depth, children: build(c.id, depth + 1) };
      });
  return build(null, 0);
}

/** The tree in display order, depth-first, for a list or a <select>. */
export function flattenCategoryTree<T extends CategoryLike>(
  nodes: readonly CategoryNode<T>[],
): CategoryNode<T>[] {
  return nodes.flatMap((node) => [node, ...flattenCategoryTree(node.children)]);
}

/** Every category below `id`, at any depth. `id` itself is not included. */
export function descendantIds(
  categories: readonly CategoryLike[],
  id: string,
): Set<string> {
  const found = new Set<string>();
  const queue = [id];
  while (queue.length > 0) {
    const current = queue.shift();
    for (const c of categories) {
      if (c.parentId === current && !found.has(c.id) && c.id !== id) {
        found.add(c.id);
        queue.push(c.id);
      }
    }
  }
  return found;
}

/** Names from the top of the tree down to `id`, for a breadcrumb. */
export function categoryPath(
  categories: readonly CategoryLike[],
  id: string,
): string[] {
  const byId = new Map(categories.map((c) => [c.id, c]));
  const path: string[] = [];
  const visited = new Set<string>();
  let current = byId.get(id);
  while (current && !visited.has(current.id)) {
    visited.add(current.id);
    path.unshift(current.name);
    current = current.parentId ? byId.get(current.parentId) : undefined;
  }
  return path;
}

/**
 * Checks that `parentId` may hold the category `id` (null for a new one).
 * Returns the message to show, or null when the move is allowed.
 */
export function validateCategoryParent(
  categories: readonly CategoryLike[],
  id: string | null,
  parentId: string | null,
): string | null {
  if (!parentId) return null;
  if (!categories.some((c) => c.id === parentId)) {
    return "That parent category no longer exists.";
  }
  if (!id) return null;
  if (parentId === id) return "A category can't sit under itself.";
  if (descendantIds(categories, id).has(parentId)) {
    return "A category can't sit under one of its own subcategories.";
  }
  return null;
}
