import type {
  FinanceAccount,
  FinanceCategory,
  FinanceTransaction,
  FinanceTransactionDirection,
  FinanceTransactionType,
} from "@/lib/db/schema/finance";
import { categoryPath } from "./categories";
import { BASE_CURRENCY, parseCurrency } from "./currencies";
import {
  amountInputValue,
  billBalance,
  financeDayKey,
  formatDateInput,
  matchByName,
  parseAmount,
  parseDateInput,
  parseDirection,
  validateCounterpart,
} from "./model";

/**
 * The batch grid: many transactions typed or pasted at once, the way a month
 * is entered in a spreadsheet. Everything here is pure, so the grid's reading
 * of a paste is tested without a browser.
 */
export const BATCH_COLUMNS = [
  "date",
  "description",
  "account",
  "kind",
  "to",
  "amount",
  "currency",
  "category",
  "counterparty",
  "notes",
] as const;

export type BatchColumn = (typeof BATCH_COLUMNS)[number];

/** What a row holds while it is edited: exactly the text in each cell. */
export type BatchCells = Record<BatchColumn, string>;

/**
 * What the "kind" cell can say: money out or in, or a move between your own
 * accounts (a transfer, or paying a card's bill) that needs the "to" cell.
 */
export type BatchKind = "out" | "in" | "transfer" | "bill";

export const BATCH_KIND_LABEL: Record<BatchKind, string> = {
  out: "Out",
  in: "In",
  transfer: "Transfer",
  bill: "Card bill",
};

/** Whether a kind moves money to another of your accounts. */
export function isTwoLeg(kind: string): boolean {
  return kind === "transfer" || kind === "bill";
}

/** One row read into values, as the save action takes it. */
export type BatchRow = {
  /** `YYYY-MM-DD`, in the finance zone. */
  date: string;
  type: FinanceTransactionType;
  description: string;
  accountId: string;
  /** The card paid or the account moved to; null for an ordinary row. */
  settledAccountId: string | null;
  direction: FinanceTransactionDirection;
  /** Hundredths of `currency`, as typed. */
  amount: number;
  /** ISO code; anything but INR is converted to rupees when saved. */
  currency: string;
  categoryId: string | null;
  counterparty: string | null;
  notes: string | null;
};

export type BatchAccount = Pick<
  FinanceAccount,
  "id" | "name" | "last4" | "type"
>;
export type BatchCategory = Pick<
  FinanceCategory,
  "id" | "parentId" | "kind" | "name"
>;

export function emptyCells(carry: Partial<BatchCells> = {}): BatchCells {
  return {
    date: "",
    description: "",
    account: "",
    kind: "out",
    to: "",
    amount: "",
    currency: BASE_CURRENCY,
    category: "",
    counterparty: "",
    notes: "",
    ...carry,
  };
}

/** The cells a new row starts with: the same day and account as the last. */
export function carryOver(previous: BatchCells | undefined): BatchCells {
  return emptyCells(
    previous
      ? {
          date: previous.date,
          account: previous.account,
          kind: previous.kind,
          currency: previous.currency,
        }
      : {},
  );
}

/** The fields of a saved transaction the sheet shows. */
export type SheetTransaction = Pick<
  FinanceTransaction,
  | "type"
  | "direction"
  | "occurredAt"
  | "description"
  | "accountId"
  | "settledAccountId"
  | "amount"
  | "currency"
  | "originalAmount"
  | "originalCurrency"
  | "categoryId"
  | "counterparty"
  | "notes"
>;

/**
 * A saved transaction as the sheet shows it: the same text a person would
 * type, so an untouched row reads back to the values it came from.
 */
export function cellsFromTransaction(
  t: SheetTransaction,
  accounts: readonly BatchAccount[],
  categories: readonly BatchCategory[],
): BatchCells {
  const account = accounts.find((a) => a.id === t.accountId);
  const target = accounts.find((a) => a.id === t.settledAccountId);
  return {
    date: formatDateInput(financeDayKey(new Date(t.occurredAt))),
    description: t.description,
    account: account ? accountLabel(account) : "",
    kind:
      t.type === "bill_settlement"
        ? "bill"
        : t.type === "transfer"
          ? "transfer"
          : t.direction === "credit"
            ? "in"
            : "out",
    to: t.type !== "transaction" && target ? accountLabel(target) : "",
    // A converted row shows what was typed, in its own currency; one
    // imported in another currency and not converted yet is still in it.
    amount: amountInputValue(t.originalAmount ?? t.amount),
    currency: t.originalCurrency ?? t.currency ?? BASE_CURRENCY,
    // A transfer can be filed too; only a card bill never is.
    category:
      t.type !== "bill_settlement" &&
      t.categoryId &&
      categories.some((c) => c.id === t.categoryId)
        ? categoryLabel(categories, t.categoryId)
        : "",
    counterparty: t.counterparty ?? "",
    notes: t.notes ?? "",
  };
}

/**
 * What a converted row is recorded as in rupees (minor units), while its cells
 * still say the charge that was converted. Null for a rupee row, one not
 * converted yet, or one whose amount, currency or day is being changed, which
 * would be converted again.
 */
export function savedRupees(
  cells: BatchCells,
  base: BatchCells,
  t: Pick<
    FinanceTransaction,
    "amount" | "currency" | "originalAmount" | "originalCurrency"
  >,
): number | null {
  if (t.originalAmount == null || !t.originalCurrency) return null;
  if (t.currency !== BASE_CURRENCY) return null;
  const same = (["amount", "currency", "date"] as const).every(
    (column) => cells[column] === base[column],
  );
  return same ? t.amount : null;
}

/** Whether two rows of cells say the same thing. */
export function sameCells(a: BatchCells, b: BatchCells): boolean {
  return BATCH_COLUMNS.every((column) => a[column] === b[column]);
}

/**
 * A row nobody has typed into yet. The carried-over cells don't count, so the
 * spare row at the bottom of the grid is never saved.
 */
export function isBlankRow(cells: BatchCells): boolean {
  return (
    !cells.description.trim() &&
    !cells.to.trim() &&
    !cells.amount.trim() &&
    !cells.category.trim() &&
    !cells.counterparty.trim() &&
    !cells.notes.trim()
  );
}

/**
 * Reads a typed or pasted kind. Anything that reads as a direction is money
 * out or in; the words for a transfer or a card bill name those. Null when it
 * is none of them.
 */
export function parseKind(input: string): BatchKind | null {
  const value = input.trim().toLowerCase();
  if (["transfer", "trf", "move", "self transfer"].includes(value)) {
    return "transfer";
  }
  if (
    ["bill", "card bill", "cc bill", "settlement", "bill settlement"].includes(
      value,
    )
  ) {
    return "bill";
  }
  const direction = parseDirection(value);
  if (direction === "credit") return "in";
  if (direction === "debit") return "out";
  return null;
}

/** The label the grid shows for a category: its path from the top. */
export function categoryLabel(
  categories: readonly BatchCategory[],
  id: string,
): string {
  return categoryPath(categories, id).join(" / ");
}

/**
 * An account as a picker shows it. The bank and balance are optional: a page
 * that has them passes them, and each option then says which bank it is at
 * and what it holds or owes, so two "Savings" accounts are told apart.
 */
export type AccountChoice = BatchAccount & {
  bank?: string | null;
  balance?: number;
  currency?: string;
};

/** Accounts for a picker, each with its bank's name and its balance. */
export function accountChoices(
  accounts: readonly Pick<
    FinanceAccount,
    | "id"
    | "name"
    | "last4"
    | "type"
    | "institutionId"
    | "balance"
    | "currency"
    | "creditLimit"
    | "limitGroupId"
    | "dueDay"
  >[],
  institutions: readonly { id: string; name: string }[],
): AccountChoice[] {
  const banks = new Map(institutions.map((i) => [i.id, i.name]));
  return accounts.map((a) => ({
    id: a.id,
    name: a.name,
    last4: a.last4,
    type: a.type,
    bank: a.institutionId ? (banks.get(a.institutionId) ?? null) : null,
    // Cards on one statement offer what the bill owes: alone, one reads as
    // overpaid and its partner as owing the payment back.
    balance: billBalance(a, accounts),
    currency: a.currency,
  }));
}

/** How the grid offers an account: its name, and its last four if it has them. */
export function accountLabel(account: BatchAccount): string {
  return account.last4 ? `${account.name} ··${account.last4}` : account.name;
}

export function accountNames(account: BatchAccount): (string | null)[] {
  return [accountLabel(account), account.name, account.last4];
}

export type ResolvedRow =
  | { ok: true; row: BatchRow }
  | { ok: false; errors: Partial<Record<BatchColumn, string>> };

/** Reads a row's cells into values, naming the cells that can't be read. */
export function resolveRow(
  cells: BatchCells,
  accounts: readonly BatchAccount[],
  categories: readonly BatchCategory[],
  defaultYear: number,
): ResolvedRow {
  const errors: Partial<Record<BatchColumn, string>> = {};

  const date = parseDateInput(cells.date, defaultYear);
  if (!date) errors.date = cells.date.trim() ? "Not a date" : "Enter a date";

  const kind = parseKind(cells.kind);
  if (!kind) errors.kind = "Out, in, transfer or bill";
  const twoLeg = kind ? isTwoLeg(kind) : false;

  // A bill or a transfer names itself when left blank, as the form does.
  const description =
    cells.description.trim() ||
    (kind === "bill"
      ? "Credit card bill"
      : kind === "transfer"
        ? "Transfer"
        : "");
  if (!description) errors.description = "Enter a description";

  const account = matchByName(cells.account, accounts, accountNames);
  if (!account) {
    errors.account = cells.account.trim() ? "No such account" : "Choose one";
  }

  let target: BatchAccount | null = null;
  if (twoLeg) {
    target = matchByName(cells.to, accounts, accountNames);
    if (!target) {
      errors.to = cells.to.trim()
        ? "No such account"
        : kind === "bill"
          ? "Choose the card"
          : "Choose where to";
    } else if (account) {
      const invalid = validateCounterpart(
        kind === "bill" ? "bill_settlement" : "transfer",
        account,
        target,
      );
      if (invalid) errors.to = invalid;
    }
  }

  const amount = parseAmount(cells.amount);
  if (amount == null || amount <= 0) {
    errors.amount = cells.amount.trim() ? "Not an amount" : "Enter an amount";
  }

  const currency = cells.currency.trim()
    ? parseCurrency(cells.currency)
    : BASE_CURRENCY;
  if (!currency) errors.currency = "Not a currency";

  let categoryId: string | null = null;
  if (cells.category.trim()) {
    const category = matchByName(cells.category, categories, (c) => [
      categoryLabel(categories, c.id),
      c.name,
    ]);
    if (kind === "bill") errors.category = "Not for a card bill";
    else if (category) categoryId = category.id;
    else errors.category = "No such category";
  }

  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    row: {
      date: date as string,
      type:
        kind === "bill"
          ? "bill_settlement"
          : kind === "transfer"
            ? "transfer"
            : "transaction",
      description,
      accountId: (account as BatchAccount).id,
      settledAccountId: target?.id ?? null,
      direction: kind === "in" ? "credit" : "debit",
      amount: amount as number,
      currency: currency as string,
      categoryId,
      counterparty: twoLeg ? null : cells.counterparty.trim() || null,
      notes: cells.notes.trim() || null,
    },
  };
}

/**
 * What decides whether a row has to ask "Personal or Family?", read from its
 * cells as they are now: the account, type and direction being edited, not
 * the ones last saved. Null when the kind cell can't be read. An account the
 * cells don't name yet is `accountId` null.
 */
export function editedScopeShape(
  cells: Pick<BatchCells, "account" | "kind">,
  accounts: readonly BatchAccount[],
): {
  accountId: string | null;
  type: FinanceTransactionType;
  direction: FinanceTransactionDirection;
} | null {
  const kind = parseKind(cells.kind);
  if (!kind) return null;
  const account = matchByName(cells.account, accounts, accountNames);
  return {
    accountId: account?.id ?? null,
    type:
      kind === "bill"
        ? "bill_settlement"
        : kind === "transfer"
          ? "transfer"
          : "transaction",
    direction: kind === "in" ? "credit" : "debit",
  };
}

/** What a saved transaction holds, as the duplicate check reads it. */
export type ChargeRecord = {
  amount: number;
  currency: string;
  originalAmount: number | null;
  originalCurrency: string | null;
};

/**
 * Whether a saved transaction records the same charge as a new row: the same
 * rupees, or the same amount in the same other currency, whether the saved
 * one was converted already or is still in the currency its email was in.
 * `inr` is the new row in rupees; `typed` is what was entered.
 */
export function sameCharge(
  saved: ChargeRecord,
  inr: number,
  typed: { amount: number; currency: string },
): boolean {
  if (saved.currency === BASE_CURRENCY && saved.amount === inr) return true;
  if (typed.currency === BASE_CURRENCY) return false;
  return (
    (saved.currency === typed.currency && saved.amount === typed.amount) ||
    (saved.originalCurrency === typed.currency &&
      saved.originalAmount === typed.amount)
  );
}

/**
 * Splits clipboard text into rows of cells. A spreadsheet copies tab-
 * separated lines and wraps a cell that holds a tab, newline or quote in
 * double quotes, doubling any quote inside.
 */
export function parseClipboard(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (char === '"') {
        quoted = false;
      } else {
        cell += char;
      }
    } else if (char === '"' && cell === "") {
      quoted = true;
    } else if (char === "\t") {
      row.push(cell);
      cell = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += char;
    }
  }
  if (cell !== "" || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

/** Where a pasted column goes. Statements split amounts into two columns. */
export type PasteTarget = BatchColumn | "debitAmount" | "creditAmount";

const HEADER_ALIASES: [PasteTarget, string[]][] = [
  ["date", ["date", "txn date", "transaction date", "value date", "day"]],
  [
    "description",
    ["description", "narration", "particulars", "details", "remarks", "name"],
  ],
  ["account", ["account", "bank", "paid from", "from"]],
  ["kind", ["kind", "direction", "type", "dr/cr", "cr/dr", "in/out"]],
  ["to", ["to account", "transfer to", "card", "paid to account"]],
  [
    "debitAmount",
    [
      "debit",
      "withdrawal",
      "withdrawals",
      "withdrawal amt.",
      "money out",
      "out",
    ],
  ],
  [
    "creditAmount",
    ["credit", "deposit", "deposits", "deposit amt.", "money in", "in"],
  ],
  ["amount", ["amount", "amt", "value", "total"]],
  ["currency", ["currency", "ccy", "cur", "curr"]],
  ["category", ["category", "head"]],
  ["counterparty", ["payee", "paid to", "to", "merchant", "counterparty"]],
  ["notes", ["notes", "note", "comment", "comments", "memo"]],
];

/**
 * Reads a first pasted row as column headings, when it is one: at least two
 * cells name known columns, one of them an amount. Null otherwise, so data
 * pasted without headings fills the grid from the cell it lands on.
 */
export function headerTargets(cells: string[]): (PasteTarget | null)[] | null {
  const targets = cells.map((cell) => {
    const value = cell.trim().toLowerCase().replace(/\s+/g, " ");
    return (
      HEADER_ALIASES.find(([, aliases]) => aliases.includes(value))?.[0] ?? null
    );
  });
  const known = targets.filter(Boolean);
  const hasAmount = known.some(
    (t) => t === "amount" || t === "debitAmount" || t === "creditAmount",
  );
  return known.length >= 2 && hasAmount ? targets : null;
}

/**
 * Writes pasted cells into the grid. With headings, each column goes where
 * its heading says and rows are appended from `startRow`; without, the block
 * lands with its top-left corner on the focused cell, as in a spreadsheet.
 * Rows are added at the bottom as needed, each carrying over from the one
 * before it.
 */
export function applyPaste(
  rows: readonly BatchCells[],
  startRow: number,
  startColumn: BatchColumn,
  pasted: string[][],
): BatchCells[] {
  const next = rows.map((row) => ({ ...row }));
  const headers = pasted.length > 1 ? headerTargets(pasted[0]) : null;
  const body = headers ? pasted.slice(1) : pasted;
  const firstColumn = BATCH_COLUMNS.indexOf(startColumn);
  const targets: (PasteTarget | null)[] =
    headers ??
    (body[0] ?? []).map((_, i) => BATCH_COLUMNS[firstColumn + i] ?? null);

  body.forEach((cells, offset) => {
    const index = startRow + offset;
    while (next.length <= index) next.push(carryOver(next.at(-1)));
    const row = next[index];
    cells.forEach((raw, i) => {
      const target = targets[i];
      const value = raw.trim();
      if (!target) return;
      if (target === "debitAmount" || target === "creditAmount") {
        if (!value || parseAmount(value) === 0) return;
        row.amount = value;
        row.kind = target === "creditAmount" ? "in" : "out";
      } else if (target === "kind") {
        row.kind = parseKind(value) ?? "out";
      } else if (target === "currency") {
        row.currency = parseCurrency(value) ?? value;
      } else if (target === "amount") {
        // A signed amount says its direction: a minus is money out.
        if (value.startsWith("-")) {
          row.amount = value.slice(1).trim();
          // A transfer or bill keeps its kind; it is always money out.
          if (row.kind === "in") row.kind = "out";
        } else {
          row.amount = value;
        }
      } else {
        row[target] = value;
      }
    });
  });
  return next;
}
