import type { FinanceCategoryKind } from "@/lib/db/schema/finance";
import type { CategoryLike } from "./categories";

type DefaultCategory = { name: string; children: readonly string[] };

/**
 * The suggested starting set: broad top-level categories, each with the
 * subcategories most households in India split it into.
 */
export const DEFAULT_CATEGORIES: Record<
  FinanceCategoryKind,
  readonly DefaultCategory[]
> = {
  expense: [
    {
      name: "Food & dining",
      children: [
        "Groceries",
        "Restaurants",
        "Food delivery",
        "Snacks & coffee",
      ],
    },
    {
      name: "Housing",
      children: ["Rent", "Maintenance", "Repairs", "Furnishing"],
    },
    {
      name: "Bills & utilities",
      children: [
        "Electricity",
        "Water",
        "Cooking gas",
        "Mobile",
        "Internet",
        "DTH & streaming",
      ],
    },
    {
      name: "Transport",
      children: [
        "Fuel",
        "Cabs & autos",
        "Public transport",
        "Parking & tolls",
        "Vehicle service",
      ],
    },
    {
      name: "Shopping",
      children: [
        "Clothing",
        "Electronics",
        "Household supplies",
        "Personal care",
      ],
    },
    {
      name: "Health",
      children: ["Doctor", "Medicines", "Lab tests", "Fitness"],
    },
    {
      name: "Education",
      children: ["School & college fees", "Courses", "Books"],
    },
    {
      name: "Entertainment",
      children: ["Movies & events", "Subscriptions", "Hobbies"],
    },
    {
      name: "Travel",
      children: ["Flights & trains", "Hotels", "Holidays"],
    },
    {
      name: "Family & giving",
      children: ["Childcare", "Gifts", "Donations"],
    },
    {
      name: "Financial",
      children: [
        "Loan EMI",
        "Insurance premiums",
        "Credit card charges",
        "Bank charges",
        "Taxes",
      ],
    },
  ],
  income: [
    {
      name: "Salary",
      children: ["Base pay", "Bonus", "Reimbursements"],
    },
    {
      name: "Business",
      children: ["Sales", "Freelance"],
    },
    {
      name: "Investments",
      children: ["Interest", "Dividends", "Capital gains", "Rental income"],
    },
    {
      name: "Other income",
      children: ["Refunds & cashback", "Gifts received"],
    },
  ],
};

export type PlannedCategory = CategoryLike;

const key = (parentId: string | null, name: string) =>
  `${parentId ?? ""}\u0000${name.toLocaleLowerCase()}`;

/**
 * The default categories the owner doesn't have yet, ready to insert in order
 * (parents before children). A category the owner already has at the same
 * level, ignoring case, is reused rather than duplicated, and the defaults'
 * subcategories are added under it. Running it twice adds nothing the second
 * time.
 */
export function planDefaultCategories(
  existing: readonly CategoryLike[],
  newId: () => string,
): PlannedCategory[] {
  const known = new Map(existing.map((c) => [key(c.parentId, c.name), c]));
  const planned: PlannedCategory[] = [];

  const ensure = (
    parentId: string | null,
    name: string,
    kind: FinanceCategoryKind,
  ): CategoryLike => {
    const found = known.get(key(parentId, name));
    if (found) return found;
    const row = { id: newId(), parentId, kind, name };
    known.set(key(parentId, name), row);
    planned.push(row);
    return row;
  };

  for (const kind of Object.keys(DEFAULT_CATEGORIES) as FinanceCategoryKind[]) {
    for (const root of DEFAULT_CATEGORIES[kind]) {
      const parent = ensure(null, root.name, kind);
      // A reused parent keeps its own kind, and a child always follows it.
      for (const child of root.children) ensure(parent.id, child, parent.kind);
    }
  }
  return planned;
}
