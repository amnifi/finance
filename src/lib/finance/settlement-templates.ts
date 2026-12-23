import type {
  FinanceSettlementSection,
  FinanceTransactionType,
} from "@/lib/db/schema/finance";

/** What a template line holds, and what it needs to become a cycle's line. */
export type TemplateLine = {
  recurringBillId: string | null;
  section: FinanceSettlementSection;
  name: string;
  type: FinanceTransactionType;
  accountId: string | null;
  targetAccountId: string | null;
  categoryId: string | null;
  amount: number | null;
  notes: string | null;
  recordTransaction: boolean;
  countInTotal: boolean;
  sendLater: boolean;
};

/**
 * The amount a cycle's line saves into a template. A template outlives the
 * month, so a figure only that month knew stays out: a bill whose recurring
 * bill has no usual amount goes back to blank, and a card bill keeps only its
 * usual amount, so it starts at what the card owes when the template is used.
 */
export function templateAmount(
  line: Pick<TemplateLine, "recurringBillId" | "type" | "amount">,
  usual: ReadonlyMap<string, number | null>,
): number | null {
  const known = line.recurringBillId
    ? usual.get(line.recurringBillId)
    : undefined;
  if (known === null) return null;
  return line.type === "bill_settlement" ? (known ?? null) : line.amount;
}

type Existing = Pick<
  TemplateLine,
  | "recurringBillId"
  | "section"
  | "name"
  | "type"
  | "accountId"
  | "targetAccountId"
  | "categoryId"
>;

function sameBill(
  a: Existing,
  b: Existing,
  pool: ReadonlyMap<string, string>,
): boolean {
  if (a.recurringBillId && a.recurringBillId === b.recurringBillId) return true;
  // Cards on one shared limit are one bill: a line to either is the same line.
  const target = (line: Existing) =>
    line.type === "bill_settlement"
      ? (pool.get(line.targetAccountId ?? "") ?? line.targetAccountId)
      : line.targetAccountId;
  return (
    (a.type === "bill_settlement" && b.type === "bill_settlement"
      ? true
      : a.name === b.name) &&
    a.type === b.type &&
    a.accountId === b.accountId &&
    target(a) === target(b)
  );
}

/**
 * The template's lines a cycle doesn't have yet. What is already there wins,
 * so nothing is planned or paid twice: a cycle holds one budget line for a
 * category, and a budget line whose category was deleted plans nothing.
 */
export function linesToAdd<T extends Existing>(
  lines: readonly T[],
  existing: readonly Existing[],
  /** Each card's bill (`billCards`), so a card on a shared limit counts once. */
  pool: ReadonlyMap<string, string> = new Map(),
): T[] {
  return lines.filter((line) =>
    line.section === "budget"
      ? line.categoryId != null &&
        !existing.some(
          (e) => e.section === "budget" && e.categoryId === line.categoryId,
        )
      : !existing.some((e) => e.section === "bills" && sameBill(e, line, pool)),
  );
}
