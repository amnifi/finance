"use client";

import {
  ArrowRightLeft,
  Check,
  ChevronDown,
  CircleAlert,
  ClipboardPaste,
  EyeOff,
  FileText,
  Globe,
  LoaderCircle,
  Mail,
  Paperclip,
  PencilLine,
  Plus,
  RotateCcw,
  Save,
  Trash2,
  Undo2,
} from "lucide-react";
import {
  Fragment,
  useEffect,
  useMemo,
  useOptimistic,
  useRef,
  useState,
  useTransition,
} from "react";
import { SourceStamp } from "@/components/brand/source-stamp";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { SearchSelect } from "@/components/ui/search-select";
import { toast } from "@/components/ui/toast";
import type { FinanceTransactionStatus } from "@/lib/db/schema/finance";
import {
  type AccountChoice,
  accountLabel,
  accountNames,
  applyPaste,
  BATCH_COLUMNS,
  BATCH_KIND_LABEL,
  type BatchCategory,
  type BatchCells,
  type BatchColumn,
  type BatchKind,
  carryOver,
  categoryLabel,
  cellsFromTransaction,
  editedScopeShape,
  emptyCells,
  isBlankRow,
  isTwoLeg,
  parseClipboard,
  parseKind,
  resolveRow,
  sameCells,
  savedRupees,
} from "@/lib/finance/batch";
import {
  BASE_CURRENCY,
  CURRENCY_OPTIONS,
  parseCurrency,
} from "@/lib/finance/currencies";
import {
  conversionLabel,
  formatDateInput,
  formatMoney,
  parseDateInput,
} from "@/lib/finance/model";
import type { TransactionRow } from "@/lib/finance/queries";
import type { ScopeChoice } from "@/lib/finance/scope";
import type { SheetSort, SortDirection } from "@/lib/finance/sheet-query";
import { ribbonStyle } from "@/lib/ribbon";
import { cn } from "@/lib/utils";
import {
  convertTransactions,
  setTransactionStatus,
  setTransactionsStatus,
} from "../actions";
import { type SheetChange, saveTransactionSheet } from "../batch-actions";
import { AccountSelect } from "./account-select";
import type { BillFile } from "./bill-uploader";
import { CategorySelect } from "./category-select";
import { useColumnWidths } from "./column-resizer";
import { CurrencyNote } from "./currency-note";
import { TransactionDialog } from "./finance-dialogs";
import {
  ConfirmScope,
  ConfirmScopeBar,
  needsScopeChoice,
  ScopeBadge,
  ScopeBulkButton,
  useConfirmScope,
} from "./scope-controls";
import {
  BulkButton,
  RowCheck,
  SelectAll,
  SelectionBar,
  STICKY_FOOTER,
} from "./selection-bar";
import {
  ACTIONS_REM,
  AMOUNT_REM,
  COLUMN_LABEL,
  GRID_MIN_WIDTH,
  SHEET_VARS,
  type SheetFilterValues,
  SheetHeader,
  sheetTracks,
} from "./sheet-header";
import { SheetPagination } from "./sheet-pagination";
import {
  CELL_CHANGED,
  CELL_INPUT,
  GRID_ADD,
  GRID_BAND,
  GRID_CELL,
  GRID_CELLS,
  GRID_ROW,
  MONEY_TEXT,
  PIN_ACTIONS,
  PIN_AMOUNT,
  PIN_FILL,
  REVIEW_CHIP,
  ROW_ACCENT,
  ROW_ACTION,
  SUCCESS_INK,
  WARNING_INK,
} from "./sheet-style";
import type { TransactionLookups } from "./transactions-view";

// v2 added the kind and "to" columns; a v1 draft has neither. The draft holds
// only rows not saved yet: an edit to a saved row lives until it is saved.
const DRAFT_KEY = "finance.batch-draft.v2";
/** One is enough to start from: Enter, "Add row" and a paste bring more. */
const NEW_ROWS = 1;

/**
 * A line of the sheet. A saved one has its `id` and `base`, the cells it was
 * loaded with, so an edit is whatever differs from them.
 */
type Row = {
  key: number;
  cells: BatchCells;
  id?: string;
  base?: BatchCells;
  /** Marked for deletion on the next save. */
  removed?: boolean;
};

const NO_ROWS: ReadonlySet<number> = new Set();

const MAIL_HREF = "/app/finance/automation";

/** A short name for where an import came from: the sender's bank, else the mailbox. */
function stampSource(email: {
  fromAddress: string | null;
  mailbox: string | null;
}): string {
  const domain = email.fromAddress?.split("@")[1]?.toLowerCase();
  const labels = domain?.split(".").filter(Boolean) ?? [];
  const main = labels.length > 1 ? labels[labels.length - 2] : labels[0];
  if (main) return main.replace(/bank$/, "") || main;
  return email.mailbox?.split("@")[0] || "Mail";
}

/** What a gmail-imported row's stamp says, or nothing for a manual one. */
function importedFrom(source: TransactionRow | undefined) {
  const t = source?.transaction;
  const email = source?.email;
  if (t?.source !== "gmail" || !t.emailImportId || !email?.receivedAt) {
    return null;
  }
  return { ...email, receivedAt: email.receivedAt, name: stampSource(email) };
}

/** An import's stamp, small enough for a line: the initial, and the rest on hover. */
function RowStamp({
  email,
  size,
  className,
}: {
  email: NonNullable<ReturnType<typeof importedFrom>>;
  size: number;
  className?: string;
}) {
  return (
    <SourceStamp
      compact
      source={email.name}
      className={className}
      date={email.receivedAt}
      detail={[email.fromAddress, email.subject].filter(Boolean).join(" · ")}
      href={MAIL_HREF}
      size={size}
    />
  );
}

/** New rows come first, so they are the rows before the first saved one. */
function newRowCount(rows: readonly Row[]): number {
  const first = rows.findIndex((row) => row.id);
  return first === -1 ? rows.length : first;
}

// Seeded from the clock, not 0: when the module is evaluated again (Fast
// Refresh keeps the sheet's state), a restart at 0 would hand out keys rows
// already hold.
let nextKey = Date.now();
const makeRow = (cells: BatchCells, id?: string): Row => ({
  key: nextKey++,
  cells,
  ...(id ? { id, base: cells } : {}),
});

const isEdited = (row: Row) =>
  Boolean(
    row.id && row.base && !row.removed && !sameCells(row.cells, row.base),
  );

function readDraft(): BatchCells[] | null {
  try {
    const raw = window.localStorage.getItem(DRAFT_KEY);
    const parsed = raw ? (JSON.parse(raw) as BatchCells[]) : null;
    // A draft from before a column existed gets that column's default.
    return Array.isArray(parsed) && parsed.length > 0
      ? parsed.map((cells) => emptyCells(cells))
      : null;
  } catch {
    return null;
  }
}

function writeDraft(rows: BatchCells[] | null) {
  try {
    if (rows) window.localStorage.setItem(DRAFT_KEY, JSON.stringify(rows));
    else window.localStorage.removeItem(DRAFT_KEY);
  } catch {
    // Storage blocked or full: the sheet still works, it just isn't kept.
  }
}

/** Where a saved row stands with its review and unsaved edits, for its buttons. */
type ReviewState = {
  status: FinanceTransactionStatus;
  /** Still in its email's currency: converted before it can be confirmed. */
  foreign: boolean;
  /** No account yet, saved or typed. */
  homeless: boolean;
};

/** Spare rows to type into, each carrying over from the one before. */
function spareRows(from: BatchCells, count = NEW_ROWS): Row[] {
  return Array.from({ length: count }, () => makeRow(carryOver(from)));
}

/**
 * The transactions on this page as a spreadsheet: every saved row is editable
 * in place, new rows are typed or pasted (from Excel or a bank statement) at
 * the top, and the trash marks a row for removal. Nothing is written until
 * "Save" records every change in one go. Tab and Enter move between cells, a
 * new row starts with the date and account of the one above.
 *
 * New rows always come first, then the saved ones in the page's order, so a
 * paste into the new rows grows them without running into saved rows.
 *
 * The pencil opens the full form for what the sheet leaves out: the time,
 * payment method, reference and bills.
 */
/**
 * Holds the answer to "Personal or Family?" for spending that has to be asked
 * about, so the sheet and the Confirm buttons in its rows share it.
 */
export function TransactionSheet(props: SheetProps) {
  const [answer, setAnswer] = useState<ScopeChoice | null>(null);
  // `asks` comes from the sheet itself, which knows what each row's cells say
  // now; this level only holds the answer.
  return (
    <ConfirmScope.Provider value={{ answer, setAnswer, asks: () => false }}>
      <SheetBody {...props} />
    </ConfirmScope.Provider>
  );
}

type SheetProps = {
  transactions: TransactionRow[];
  /** Bills per transaction id. */
  bills: Record<string, BillFile[]>;
  lookups: TransactionLookups;
  /** `YYYY-MM-DD` from the server, so the first render matches. */
  today: string;
  basePath: string;
  filters: SheetFilterValues;
  order: { sort: SheetSort; dir: SortDirection };
  cycles: { month: string; label: string }[];
  pagination: {
    page: number;
    totalPages: number;
    total: number;
    pageSize: number;
  };
};

function SheetBody({
  transactions,
  bills,
  lookups,
  today,
  basePath,
  filters,
  order,
  cycles,
  pagination,
}: SheetProps) {
  const { accounts, categories, family } = lookups;
  const { answer: confirmAs, setAnswer: setConfirmAs } = useConfirmScope();
  const defaultYear = Number(today.slice(0, 4));
  const firstCells = useMemo(
    () => emptyCells({ date: formatDateInput(today) }),
    [today],
  );
  const saved = useMemo(
    () => new Map(transactions.map((r) => [r.transaction.id, r])),
    [transactions],
  );
  const [rows, setRows] = useState<Row[]>(() => [
    ...spareRows(firstCells),
    ...transactions.map((r) =>
      makeRow(
        cellsFromTransaction(r.transaction, accounts, categories),
        r.transaction.id,
      ),
    ),
  ]);
  // Whether confirming this saved row has to ask Personal or Family. Worked
  // out from the row's cells as edited, not as saved: the edits are saved
  // first, so an account changed here decides, and a choice made for the old
  // account is never sent for a new one that has its own default.
  const asks = (id: string): boolean => {
    const t = saved.get(id)?.transaction;
    if (!t || t.status === "confirmed") return false;
    const row = rows.find((r) => r.id === id);
    const edited = row ? editedScopeShape(row.cells, accounts) : null;
    return needsScopeChoice(family, {
      accountId: edited ? edited.accountId : t.accountId,
      type: edited ? edited.type : t.type,
      direction: edited ? edited.direction : t.direction,
      balanceCheck: t.balanceCheck,
    });
  };
  const [serverErrors, setServerErrors] = useState<Record<number, string>>({});
  const [duplicates, setDuplicates] = useState<Record<number, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Set<number>>(() => new Set());
  const [pending, startTransition] = useTransition();
  const [restored, setRestored] = useState(false);
  // Ticked saved rows, by transaction id, for the bulk actions.
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [bulkPending, startBulk] = useTransition();
  const [, startConfirm] = useTransition();
  // Rows whose status is being changed, by key. What is sent is what was on
  // the row then, and under a filter the row goes once it is done, so typing
  // into it meanwhile would be lost. Optimistic state holds them from the
  // press until the refreshed rows are on the page, and then lets go.
  const [heldRows, holdRows] = useOptimistic<
    ReadonlySet<number>,
    Iterable<number>
  >(NO_ROWS, (current, keys) => new Set([...current, ...keys]));
  // Rows being confirmed from the keyboard, so a held key does it once.
  const confirming = useRef(new Set<number>());
  const grid = useRef<HTMLDivElement>(null);

  // The page re-renders after any save, filter or page change. Saved rows
  // follow it, except one being edited, which keeps what was typed; rows not
  // saved yet stay where they are.
  useEffect(() => {
    setRows((current) => {
      const byId = new Map(
        current.filter((row) => row.id).map((row) => [row.id, row]),
      );
      const kept = transactions.map((r) => {
        const base = cellsFromTransaction(r.transaction, accounts, categories);
        const local = byId.get(r.transaction.id);
        if (!local) return makeRow(base, r.transaction.id);
        if (local.removed || isEdited(local)) return { ...local, base };
        return { ...local, cells: base, base };
      });
      return [...current.filter((row) => !row.id), ...kept];
    });
  }, [transactions, accounts, categories]);

  // The draft is read after mount: the server can't see this browser's
  // storage, and reading it during render would not match the server's HTML.
  useEffect(() => {
    const draft = readDraft();
    if (draft) {
      setRows((current) => [
        ...draft.map((cells) => makeRow(cells)),
        ...spareRows(draft.at(-1) ?? firstCells, 1),
        ...current.filter((row) => row.id),
      ]);
    }
    setRestored(true);
  }, [firstCells]);

  useEffect(() => {
    if (!restored) return;
    const typed = rows.filter((row) => !row.id && !isBlankRow(row.cells));
    writeDraft(typed.length > 0 ? typed.map((row) => row.cells) : null);
  }, [rows, restored]);

  const cards = useMemo(
    () => accounts.filter((a) => a.type === "credit_card"),
    [accounts],
  );
  const held = useMemo(
    () => accounts.filter((a) => a.type !== "credit_card"),
    [accounts],
  );
  // The category cell holds a category's label, as typed or pasted; the
  // picker works in ids.
  const categoryIds = useMemo(
    () =>
      new Map(
        categories.map((c) => [
          categoryLabel(categories, c.id).toLowerCase(),
          c.id,
        ]),
      ),
    [categories],
  );

  // Only what changed is read and checked: an untouched saved row, even one
  // imported without an account, is left as it is.
  const resolved = useMemo(
    () =>
      rows.map((row) =>
        row.removed || (row.id ? !isEdited(row) : isBlankRow(row.cells))
          ? null
          : resolveRow(row.cells, accounts, categories, defaultYear),
      ),
    [rows, accounts, categories, defaultYear],
  );
  const changed = resolved.filter((r) => r !== null);
  const invalidCount = changed.filter((r) => !r.ok).length;
  const newCount = rows.filter(
    (row, i) => !row.id && resolved[i] !== null,
  ).length;
  const editCount = rows.filter(isEdited).length;
  const removeCount = rows.filter((row) => row.removed).length;
  const changeCount = newCount + editCount + removeCount;
  const busy = heldRows.size > 0;

  function clearFeedback() {
    setServerErrors({});
    setDuplicates({});
    setFormError(null);
  }

  function setCell(index: number, column: BatchColumn, value: string) {
    if (heldRows.has(rows[index].key)) return;
    clearFeedback();
    setRows((current) =>
      current.map((row, i) =>
        i === index
          ? { ...row, cells: { ...row.cells, [column]: value } }
          : row,
      ),
    );
  }

  /** Sets a line to rupees, as "Use ₹… in INR" under it asks. */
  function applyInr(index: number, amount: string) {
    if (heldRows.has(rows[index].key)) return;
    clearFeedback();
    setRows((current) =>
      current.map((row, i) =>
        i === index
          ? {
              ...row,
              cells: { ...row.cells, amount, currency: BASE_CURRENCY },
            }
          : row,
      ),
    );
  }

  function focusCell(index: number, column: BatchColumn) {
    // After a state update the new row's inputs exist on the next frame.
    requestAnimationFrame(() => {
      grid.current
        ?.querySelector<HTMLElement>(
          `[data-row="${index}"][data-col="${column}"]`,
        )
        ?.focus();
    });
  }

  /** Adds a row under the last new one, above the saved rows. */
  function addRow(focus?: BatchColumn) {
    // Taken here, not in the updater, so the row can be opened on a phone
    // (see `dormant`) under the key it will actually get.
    const key = nextKey++;
    setRows((current) => {
      const end = newRowCount(current);
      return [
        ...current.slice(0, end),
        {
          ...makeRow(carryOver(current[end - 1]?.cells ?? firstCells)),
          key,
        },
        ...current.slice(end),
      ];
    });
    setExpanded((current) => new Set(current).add(key));
    if (focus) focusCell(newRowCount(rows), focus);
  }

  /** A saved row is marked for removal (and back); a new one just goes. */
  function removeRow(index: number) {
    if (heldRows.has(rows[index].key)) return;
    clearFeedback();
    setRows((current) => {
      const target = current[index];
      if (target.id) {
        return current.map((row, i) =>
          i === index ? { ...row, removed: !row.removed } : row,
        );
      }
      const next = current.filter((_, i) => i !== index);
      // Keep a spare row to type into.
      return next.some((row) => !row.id)
        ? next
        : [makeRow(carryOver(target.cells)), ...next];
    });
  }

  function revertRow(index: number) {
    if (heldRows.has(rows[index].key)) return;
    clearFeedback();
    setRows((current) =>
      current.map((row, i) =>
        i === index && row.base ? { ...row, cells: row.base } : row,
      ),
    );
  }

  function discardChanges() {
    if (busy) return;
    clearFeedback();
    writeDraft(null);
    // New rows always lead: the paste, numbering and "Add row" logic all
    // read the rows before the first saved one as the new ones.
    setRows((current) => [
      ...spareRows(firstCells),
      ...current
        .filter((row) => row.id)
        .map((row) => ({
          ...row,
          cells: row.base ?? row.cells,
          removed: false,
        })),
    ]);
  }

  function toggleExpanded(key: number) {
    setExpanded((current) => {
      const next = new Set(current);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  }

  function onKeyDown(
    event: React.KeyboardEvent<HTMLElement>,
    index: number,
    column: BatchColumn,
  ) {
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      save(false);
      return;
    }
    if (event.key === "Enter" && event.altKey) {
      event.preventDefault();
      confirmFromKeyboard(index, column);
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      const target = event.shiftKey ? index - 1 : index + 1;
      if (target < 0 || target >= rows.length) return;
      // Down from the last new row adds another rather than running into
      // the saved rows, as at the bottom of a spreadsheet.
      if (!event.shiftKey && target === newRowCount(rows)) addRow(column);
      else focusCell(target, column);
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const target = index + (event.key === "ArrowDown" ? 1 : -1);
      if (target >= 0 && target < rows.length) focusCell(target, column);
      return;
    }
    // Ctrl+D fills the cell from the one above, as in a spreadsheet.
    if (
      event.key.toLowerCase() === "d" &&
      (event.ctrlKey || event.metaKey) &&
      index > 0
    ) {
      event.preventDefault();
      setCell(index, column, rows[index - 1].cells[column]);
    }
  }

  function onPaste(
    event: React.ClipboardEvent<HTMLElement>,
    index: number,
    column: BatchColumn,
  ) {
    const text = event.clipboardData.getData("text/plain");
    // A single value pastes into the cell as usual.
    if (!/[\t\n]/.test(text.replace(/\r?\n$/, ""))) return;
    event.preventDefault();
    const pasted = parseClipboard(text);
    clearFeedback();
    setRows((current) => {
      const end = newRowCount(current);
      if (index < end) {
        // Into the new rows: they grow to fit, above the saved ones.
        const block = current.slice(0, end);
        const next = applyPaste(
          block.map((row) => row.cells),
          index,
          column,
          pasted,
        );
        // Keep each existing row's key so React keeps its inputs.
        return [
          ...next.map((cells, i) =>
            block[i] ? { ...block[i], cells } : makeRow(cells),
          ),
          ...current.slice(end),
        ];
      }
      // Over saved rows: overwrites them in place, and what runs past the
      // last one is left out rather than turned into new rows down there.
      const block = current.slice(end);
      const next = applyPaste(
        block.map((row) => row.cells),
        index - end,
        column,
        pasted,
      );
      return [
        ...current.slice(0, end),
        ...block.map((row, i) =>
          row.removed || heldRows.has(row.key)
            ? row
            : { ...row, cells: next[i] },
        ),
      ];
    });
    toast.add({
      type: "success",
      title: `Pasted ${pasted.length} ${pasted.length === 1 ? "row" : "rows"}`,
    });
  }

  function normalizeDate(index: number) {
    const value = rows[index].cells.date;
    const day = parseDateInput(value, defaultYear);
    if (day && formatDateInput(day) !== value) {
      setCell(index, "date", formatDateInput(day));
    }
  }

  function save(allowDuplicates: boolean) {
    // A row being confirmed is saving its own edits.
    if (busy) return;
    if (invalidCount > 0) {
      setFormError(
        `Fix ${invalidCount} ${invalidCount === 1 ? "row" : "rows"} marked in red first.`,
      );
      return;
    }
    const changes: SheetChange[] = [];
    resolved.forEach((r, i) => {
      if (r?.ok) changes.push({ key: rows[i].key, id: rows[i].id, row: r.row });
    });
    const deleted = rows.flatMap((row) =>
      row.removed && row.id ? [row.id] : [],
    );
    if (changes.length === 0 && deleted.length === 0) {
      setFormError("Type, paste or change a transaction first.");
      return;
    }
    clearFeedback();
    startTransition(async () => {
      const result = await saveTransactionSheet(
        changes,
        deleted,
        allowDuplicates,
        confirmAs,
      );
      if (result.ok) {
        writeDraft(null);
        // Saved rows now match what was saved; the new ones come back from
        // the server in their place in the list.
        setRows((current) => {
          const lastNew = current.filter((row) => !row.id).at(-1)?.cells;
          return [
            ...spareRows(lastNew ?? firstCells),
            ...current
              .filter((row) => row.id && !row.removed)
              .map((row) => ({ ...row, base: row.cells })),
          ];
        });
        const parts = [
          result.created > 0 ? `${result.created} added` : null,
          result.updated > 0 ? `${result.updated} updated` : null,
          result.deleted > 0 ? `${result.deleted} deleted` : null,
        ].filter(Boolean);
        toast.add({ type: "success", title: `Saved: ${parts.join(", ")}` });
        return;
      }
      setServerErrors(result.rowErrors ?? {});
      setDuplicates(result.duplicates ?? {});
      setFormError(result.error);
    });
  }

  /**
   * Saves the edits on these rows and nothing else, so that confirming a row
   * counts what it shows rather than what it said before. Returns what went
   * wrong, if anything did; rows without edits have nothing to save.
   */
  async function saveEdits(keys: ReadonlySet<number>): Promise<string | null> {
    const changes: SheetChange[] = [];
    let invalid = 0;
    rows.forEach((row, i) => {
      if (!keys.has(row.key) || !isEdited(row)) return;
      const r = resolved[i];
      if (r?.ok) changes.push({ key: row.key, id: row.id, row: r.row });
      else invalid += 1;
    });
    if (invalid > 0) {
      return `Fix ${invalid === 1 ? "the row" : `${invalid} rows`} marked in red first.`;
    }
    if (changes.length === 0) return null;
    clearFeedback();
    const result = await saveTransactionSheet(changes, [], false, confirmAs);
    if (!result.ok) {
      setServerErrors(result.rowErrors ?? {});
      return result.error;
    }
    // What was sent is now what is saved; anything typed since stays an edit.
    const sent = new Map(rows.map((row) => [row.key, row.cells]));
    const savedKeys = new Set(changes.map((c) => c.key));
    setRows((current) =>
      current.map((row) =>
        savedKeys.has(row.key)
          ? { ...row, base: sent.get(row.key) ?? row.base }
          : row,
      ),
    );
    return null;
  }

  /** Where a saved row stands, for its Confirm, Ignore and Restore. */
  function reviewState(row: Row): ReviewState | null {
    const t = row.id ? saved.get(row.id)?.transaction : undefined;
    if (!t || row.removed) return null;
    return {
      status: t.status,
      // Retyped in rupees, it needs no rate; otherwise it is converted first,
      // so the rupee amount is seen before it is confirmed.
      foreign:
        t.currency !== BASE_CURRENCY &&
        parseCurrency(row.cells.currency) !== BASE_CURRENCY,
      homeless: !t.accountId && !row.cells.account.trim(),
    };
  }

  /** Alt+Enter: confirms the row and moves on to the next one to review. */
  function confirmFromKeyboard(index: number, column: BatchColumn) {
    const row = rows[index];
    const state = reviewState(row);
    if (!row.id || state?.status !== "needs_review") return;
    if (heldRows.has(row.key) || confirming.current.has(row.key)) return;
    if (state.foreign || state.homeless) {
      toast.add({
        type: "warning",
        title: state.foreign
          ? "Convert it to INR first."
          : "Choose its account first.",
      });
      return;
    }
    const id = row.id;
    if (asks(id) && !confirmAs) {
      toast.add({
        type: "warning",
        title: "Choose Personal or Family above first.",
      });
      return;
    }
    // Moved now, while this row is still here to count from.
    const next = rows.findIndex(
      (other, i) => i > index && reviewState(other)?.status === "needs_review",
    );
    if (next !== -1) focusCell(next, column);
    confirming.current.add(row.key);
    startConfirm(async () => {
      holdRows([row.key]);
      try {
        const error = await saveEdits(new Set([row.key]));
        const result = error
          ? { ok: false as const, error }
          : await setTransactionStatus(
              id,
              "confirmed",
              asks(id) ? confirmAs : null,
            );
        toast.add(
          result.ok
            ? { type: "success", title: STATUS_TOAST.confirmed }
            : { type: "error", title: result.error },
        );
      } finally {
        confirming.current.delete(row.key);
      }
    });
  }

  // Only rows still on the page and not marked for deletion stay ticked.
  const selectable = rows.filter((row) => row.id && !row.removed);
  const picked = selectable.filter((row) => selected.has(row.id as string));
  const pickedSaved = picked.flatMap((row) => {
    const t = saved.get(row.id as string)?.transaction;
    return t ? [t] : [];
  });
  // Balances are in rupees: a row still in another currency is converted
  // before it can be confirmed.
  const canConvert = pickedSaved.filter((t) => t.currency !== BASE_CURRENCY);
  const canConfirm = picked.flatMap((row) => {
    const t = saved.get(row.id as string)?.transaction;
    const state = reviewState(row);
    return t &&
      state &&
      t.status !== "confirmed" &&
      !state.foreign &&
      !state.homeless
      ? [t]
      : [];
  });
  // Rows whose confirmation has to ask Personal or Family.
  const askingToConfirm = canConfirm.filter((t) => asks(t.id)).length;
  const canIgnore = pickedSaved.filter(
    // A member's spend awaiting approval is decided on the Family page.
    (t) => t.status !== "ignored" && t.status !== "awaiting_approval",
  );
  const canReview = pickedSaved.filter((t) => t.status === "ignored");
  // A category files money in or out, or a transfer; a card bill has none.
  const canFile = picked.filter((row) => parseKind(row.cells.kind) !== "bill");

  function toggleSelected(id: string, on: boolean) {
    setSelected((current) => {
      const next = new Set(current);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  function selectAll(on: boolean) {
    setSelected(
      on ? new Set(selectable.map((row) => row.id as string)) : new Set(),
    );
  }

  function bulkStatus(
    list: readonly { id: string }[],
    status: FinanceTransactionStatus,
  ) {
    setFormError(null);
    const ids = new Set(list.map((t) => t.id));
    const keys = new Set(
      rows.flatMap((row) => (row.id && ids.has(row.id) ? [row.key] : [])),
    );
    startBulk(async () => {
      holdRows(keys);
      const error = status === "confirmed" ? await saveEdits(keys) : null;
      if (error) {
        setFormError(error);
        return;
      }
      const result = await setTransactionsStatus(
        list.map((t) => t.id),
        status,
        status === "confirmed" ? confirmAs : null,
      );
      if (!result.ok) {
        setFormError(result.error);
        return;
      }
      const { changed } = result.data;
      toast.add({
        type: "success",
        title: `${BULK_STATUS_TOAST[status]} ${changed} ${changed === 1 ? "transaction" : "transactions"}`,
      });
      setSelected(new Set());
    });
  }

  /** Converts the ticked rows still in another currency to rupees. */
  function bulkConvert() {
    setFormError(null);
    startBulk(async () => {
      const result = await convertTransactions(canConvert.map((t) => t.id));
      if (!result.ok) {
        setFormError(result.error);
        return;
      }
      const { converted } = result.data;
      toast.add({
        type: "success",
        title: `Converted ${converted} ${converted === 1 ? "transaction" : "transactions"} to INR`,
        description: "Check the rupee amounts, then confirm.",
      });
    });
  }

  /** Marks the ticked rows for deletion, for the next save, as the trash does. */
  function bulkRemove() {
    const ids = new Set(picked.map((row) => row.id));
    clearFeedback();
    setRows((current) =>
      current.map((row) =>
        row.id && ids.has(row.id) ? { ...row, removed: true } : row,
      ),
    );
    setSelected(new Set());
    toast.add({
      type: "warning",
      title: `${ids.size} marked for deletion`,
      description: "Save to delete them, or Discard to keep them.",
    });
  }

  /** Files the ticked rows under one category, as an edit to save. */
  function bulkCategory(categoryId: string) {
    const label =
      categoryId === NO_CATEGORY ? "" : categoryLabel(categories, categoryId);
    const keys = new Set(canFile.map((row) => row.key));
    clearFeedback();
    setRows((current) =>
      current.map((row) =>
        keys.has(row.key)
          ? { ...row, cells: { ...row.cells, category: label } }
          : row,
      ),
    );
    setSelected(new Set());
    toast.add({
      type: "success",
      title: `Category set on ${keys.size} ${keys.size === 1 ? "row" : "rows"}`,
      description: "Save to keep it.",
    });
  }

  const hasDuplicates = Object.keys(duplicates).length > 0;
  const newRows = newRowCount(rows);
  const locked = editCount + removeCount > 0;
  // Rows on this page waiting for review; their buttons need the room.
  const waiting = rows.filter(
    (row) => reviewState(row)?.status === "needs_review",
  );
  const actionsRem =
    waiting.length > 0
      ? ACTIONS_REM.review
      : transactions.some((r) => r.transaction.status === "ignored")
        ? ACTIONS_REM.ignored
        : ACTIONS_REM.plain;
  const tracks = useMemo(() => sheetTracks(actionsRem), [actionsRem]);
  const columns = useColumnWidths("transactions", tracks, SHEET_VARS);
  const pinnedRem = actionsRem + (columns.widths.amount ?? AMOUNT_REM);
  // Edits to saved rows and rows marked for deletion live only on this page
  // until saved; new rows are kept in the draft, so they are not the risk.
  useEffect(() => {
    if (!locked) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [locked]);
  const onLocked = () =>
    setFormError(
      "Save or discard your changes to saved rows before changing the page, filters or sort.",
    );

  const askingWaiting = waiting.filter((row) => row.id && asks(row.id)).length;

  return (
    <ConfirmScope.Provider
      value={{ answer: confirmAs, setAnswer: setConfirmAs, asks }}
    >
      <div className="space-y-4">
        {family && askingWaiting + newRows > 0 ? (
          <ConfirmScopeBar
            family={family}
            answer={confirmAs}
            onChange={setConfirmAs}
            waiting={askingWaiting}
          />
        ) : null}
        <div
          ref={grid}
          {...columns.frameProps}
          style={
            {
              ...columns.style,
              "--sheet-actions": `${actionsRem}rem`,
              "--sheet-pinned": `${pinnedRem}rem`,
            } as React.CSSProperties
          }
          className="space-y-2 lg:space-y-0 lg:overflow-hidden lg:surface lg:rounded-2xl"
        >
          <SheetHeader
            basePath={basePath}
            filters={filters}
            order={order}
            cycles={cycles}
            accounts={accounts}
            categories={categories}
            today={today}
            locked={locked}
            onLocked={onLocked}
            columns={columns}
            selectAll={
              <SelectAll
                boxOnly
                selected={picked.length}
                total={selectable.length}
                onChange={selectAll}
                label="Select all saved rows on this page"
              />
            }
          >
            {newRows > 0 ? (
              <SectionBand
                tone="new"
                title="New entries"
                hint="Type, or paste rows from Excel or a statement"
              />
            ) : null}

            {rows.map((row, index) => {
              const result = resolved[index];
              const errors = result && !result.ok ? result.errors : {};
              const message = serverErrors[row.key] ?? duplicates[row.key];
              const source = row.id ? saved.get(row.id) : undefined;
              const t = source?.transaction;
              const rowBills = row.id ? (bills[row.id] ?? []) : [];
              const edited = isEdited(row);
              const reviewing = t?.status === "needs_review";
              const stamp = importedFrom(source);
              const state = reviewState(row);
              // New and saved rows are counted apart, so a saved row keeps its
              // number while rows are added above it.
              const number = row.id
                ? (pagination.page - 1) * pagination.pageSize +
                  index -
                  newRows +
                  1
                : index + 1;
              const name = row.id ? `row ${number}` : `new row ${number}`;
              const beforeConfirm = () => saveEdits(new Set([row.key]));
              const holdRow = () => holdRows([row.key]);
              const isHeld = heldRows.has(row.key);
              const ignored = t?.status === "ignored";
              // On a phone a saved row folds to one line until it is opened, so
              // a page of fifty doesn't scroll forever. Anything that needs
              // attention stays open.
              const folded =
                Boolean(row.id) &&
                !row.removed &&
                // Waiting for review is attention too: folded, its Confirm and
                // Ignore buttons would be hidden.
                !reviewing &&
                !expanded.has(row.key) &&
                !edited &&
                !message &&
                !result;
              // The spare blank rows are for typing and pasting at a desk; on a
              // phone they would be a screen of empty fields before the first
              // transaction, so they wait behind "Add row" until asked for.
              const dormant =
                !row.id && !expanded.has(row.key) && isBlankRow(row.cells);
              const sheetRow = (
                <div
                  key={row.key}
                  aria-busy={isHeld || undefined}
                  className={cn(
                    GRID_ROW,
                    GRID_MIN_WIDTH,
                    dormant && "hidden lg:block",
                    !row.id && ROW_ACCENT.new,
                    edited && ROW_ACCENT.edited,
                    row.removed && ROW_ACCENT.removed,
                    ignored && !edited && "text-muted-foreground",
                    serverErrors[row.key] && ROW_ACCENT.error,
                    duplicates[row.key] && ROW_ACCENT.warning,
                  )}
                >
                  {t && folded ? (
                    <div className="flex items-center gap-1 lg:hidden">
                      <RowCheck
                        className="-ml-2"
                        checked={selected.has(t.id)}
                        onChange={(on) => toggleSelected(t.id, on)}
                        label={`Select ${name}`}
                      />
                      <button
                        type="button"
                        aria-expanded={false}
                        onClick={() => toggleExpanded(row.key)}
                        className="flex min-h-16 min-w-0 flex-1 items-center gap-3 text-left"
                      >
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-1.5">
                            <span
                              className={cn(
                                "truncate text-sm font-medium",
                                (row.removed || ignored) && "line-through",
                              )}
                            >
                              {row.cells.description || "No description"}
                            </span>
                            <RowMarks
                              gmail={t.source === "gmail" && !stamp}
                              statement={t.source === "statement"}
                              bills={rowBills.length}
                              converted={conversionLabel(t)}
                            />
                          </span>
                          <span className="block truncate text-xs text-muted-foreground">
                            {[
                              row.cells.date,
                              row.cells.account,
                              row.cells.category,
                            ]
                              .filter(Boolean)
                              .join(" · ")}
                          </span>
                        </span>
                        <span className="shrink-0 text-right">
                          <span
                            className={cn(
                              "block text-[15px] font-semibold tabular-nums",
                              row.cells.kind === "in" &&
                                !ignored &&
                                SUCCESS_INK,
                            )}
                          >
                            {isTwoLeg(row.cells.kind)
                              ? ""
                              : row.cells.kind === "in"
                                ? "+"
                                : "−"}
                            {formatMoney(t.amount, t.currency)}
                          </span>
                          {row.removed ? (
                            <span className="text-xs font-medium text-destructive">
                              To delete
                            </span>
                          ) : reviewing ? (
                            <span className={cn(REVIEW_CHIP, "mt-0.5")}>
                              Needs review
                            </span>
                          ) : (
                            <span className="flex items-center justify-end gap-1 text-xs text-muted-foreground">
                              {t.scope === "family" ? <ScopeBadge /> : null}
                              {
                                BATCH_KIND_LABEL[
                                  parseKind(row.cells.kind) ?? "out"
                                ]
                              }
                            </span>
                          )}
                        </span>
                        <ChevronDown className="size-4 shrink-0 text-muted-foreground" />
                      </button>
                      {stamp ? <RowStamp email={stamp} size={32} /> : null}
                    </div>
                  ) : null}
                  <div
                    className={cn(
                      GRID_CELLS,
                      "lg:min-h-[3.25rem] lg:grid-cols-(--batch-cols)",
                      t && folded && "hidden lg:grid",
                    )}
                  >
                    <span
                      className={cn(
                        "col-span-2 flex items-center justify-between gap-2 text-xs font-semibold text-muted-foreground sm:col-span-4 lg:col-span-1 lg:flex-col lg:items-start lg:justify-center lg:gap-0.5 lg:px-3 lg:py-1 lg:text-xs lg:font-medium lg:tabular-nums",
                        GRID_CELL,
                      )}
                    >
                      {row.id ? (
                        <span className="flex items-center gap-1 lg:-ml-1.5">
                          {row.removed ? (
                            <span
                              aria-hidden="true"
                              className="size-11 lg:size-6"
                            />
                          ) : (
                            <RowCheck
                              className="-ml-2 lg:ml-0"
                              checked={selected.has(row.id)}
                              onChange={(on) =>
                                toggleSelected(row.id as string, on)
                              }
                              label={`Select ${name}`}
                            />
                          )}
                          <button
                            type="button"
                            aria-expanded={!folded}
                            onClick={() => toggleExpanded(row.key)}
                            className="flex min-h-11 items-center gap-1.5 lg:pointer-events-none lg:min-h-0"
                          >
                            <span className="lg:hidden">Row </span>
                            {number}
                            {edited ? (
                              <span className="font-medium text-info lg:sr-only">
                                · Edited
                              </span>
                            ) : null}
                            <ChevronDown className="size-4 rotate-180 lg:hidden" />
                          </button>
                        </span>
                      ) : (
                        <span className="flex items-center gap-1.5">
                          <span className="lg:hidden">Row </span>
                          {number}
                          <span
                            className={cn("font-medium lg:hidden", SUCCESS_INK)}
                          >
                            · New
                          </span>
                        </span>
                      )}
                      {t ? (
                        <span className="flex items-center gap-1">
                          <RowMarks
                            gmail={t.source === "gmail" && !stamp}
                            statement={t.source === "statement"}
                            bills={rowBills.length}
                            converted={conversionLabel(t)}
                          />
                          {reviewing ? (
                            <span className={cn(REVIEW_CHIP, "lg:hidden")}>
                              Needs review
                            </span>
                          ) : null}
                          {stamp ? (
                            <RowStamp
                              email={stamp}
                              size={32}
                              className="lg:hidden"
                            />
                          ) : null}
                        </span>
                      ) : null}
                      <RowActions
                        className="flex lg:hidden"
                        index={index}
                        name={name}
                        row={row}
                        edited={edited}
                        source={source}
                        bills={rowBills}
                        lookups={lookups}
                        held={isHeld}
                        onRemove={removeRow}
                        onRevert={revertRow}
                      />
                    </span>
                    {/* Where it came from, and whether it still waits: the stamp
                    and, beside it, the source's name over the chip. */}
                    <span
                      className={cn(
                        "hidden min-w-0 items-center gap-1.5 px-2.5 text-xs text-muted-foreground lg:flex",
                        GRID_CELL,
                      )}
                    >
                      {stamp ? (
                        <RowStamp
                          email={stamp}
                          size={28}
                          className="min-h-9 min-w-9 -ml-1"
                        />
                      ) : null}
                      {t ? (
                        <span className="flex min-w-0 flex-col items-start gap-0.5">
                          {stamp ? (
                            <span
                              aria-hidden="true"
                              className="max-w-full truncate font-medium capitalize"
                            >
                              {stamp.name}
                            </span>
                          ) : t.source === "gmail" ? (
                            <span className="inline-flex items-center gap-1 font-medium">
                              <Mail aria-hidden="true" className="size-3.5" />
                              Gmail
                            </span>
                          ) : t.source === "statement" ? (
                            <span className="inline-flex items-center gap-1 font-medium">
                              <FileText
                                aria-hidden="true"
                                className="size-3.5"
                              />
                              Statement
                            </span>
                          ) : (
                            <span>Manual</span>
                          )}
                          {reviewing ? (
                            <span className={cn(REVIEW_CHIP, "h-5 px-1.5")}>
                              Needs review
                            </span>
                          ) : ignored ? (
                            <span>Ignored</span>
                          ) : t.scope === "family" ? (
                            <ScopeBadge />
                          ) : null}
                        </span>
                      ) : null}
                    </span>
                    {BATCH_COLUMNS.map((column) => (
                      <Cell
                        key={column}
                        row={index}
                        column={column}
                        value={row.cells[column]}
                        error={errors[column]}
                        changed={
                          row.base
                            ? row.base[column] !== row.cells[column]
                            : false
                        }
                        accounts={
                          column === "account"
                            ? accounts
                            : column === "to"
                              ? row.cells.kind === "bill"
                                ? cards
                                : held
                              : undefined
                        }
                        categories={
                          column === "category"
                            ? { list: categories, ids: categoryIds }
                            : undefined
                        }
                        // "To" only means something for a transfer or a bill, so
                        // it is out of the way (and the tab order) otherwise. A
                        // row marked for removal can't be edited until restored.
                        disabled={
                          row.removed ||
                          isHeld ||
                          (column === "to" && !isTwoLeg(row.cells.kind))
                        }
                        struck={row.removed}
                        muted={ignored && !edited}
                        rupees={
                          column === "amount" && t && row.base
                            ? savedRupees(row.cells, row.base, t)
                            : null
                        }
                        kind={parseKind(row.cells.kind) ?? "out"}
                        onChange={(value) => setCell(index, column, value)}
                        onKeyDown={(event) => onKeyDown(event, index, column)}
                        onPaste={(event) => onPaste(event, index, column)}
                        onBlur={
                          column === "date"
                            ? () => normalizeDate(index)
                            : undefined
                        }
                      />
                    ))}
                    <RowActions
                      className={cn(
                        "hidden lg:flex lg:justify-end lg:px-1",
                        PIN_ACTIONS,
                        PIN_FILL,
                      )}
                      index={index}
                      name={name}
                      row={row}
                      edited={edited}
                      source={source}
                      bills={rowBills}
                      lookups={lookups}
                      held={isHeld}
                      onRemove={removeRow}
                      onRevert={revertRow}
                    >
                      {t && state ? (
                        <RowReview
                          id={t.id}
                          name={name}
                          state={state}
                          edited={edited}
                          before={beforeConfirm}
                          onStart={holdRow}
                          held={isHeld}
                        />
                      ) : null}
                    </RowActions>
                  </div>
                  {message ? (
                    <p
                      role={serverErrors[row.key] ? "alert" : "status"}
                      className={cn(
                        "mt-2 flex items-center gap-1.5 px-1 text-xs font-medium lg:sticky lg:left-0 lg:mt-0 lg:w-fit lg:px-3 lg:pb-2 lg:pl-15",
                        serverErrors[row.key]
                          ? "text-destructive"
                          : WARNING_INK,
                      )}
                    >
                      <CircleAlert className="size-3.5 shrink-0" />
                      {message}
                    </p>
                  ) : null}
                  {!row.removed &&
                  // A row still in its email's currency converts in its review
                  // strip below, unless it is being edited here.
                  !(t && t.currency !== BASE_CURRENCY && !edited) &&
                  (parseCurrency(row.cells.currency) ?? BASE_CURRENCY) !==
                    BASE_CURRENCY ? (
                    <CurrencyNote
                      currency={row.cells.currency}
                      amount={row.cells.amount}
                      day={parseDateInput(row.cells.date, defaultYear)}
                      saved={t}
                      onApply={(amount) => applyInr(index, amount)}
                      className={cn(
                        "mt-2 px-1 lg:sticky lg:left-0 lg:mt-0 lg:w-fit lg:px-3 lg:pb-2 lg:pl-15",
                        folded && "hidden lg:flex",
                      )}
                    />
                  ) : null}
                  {/* From `lg` up a row's review buttons sit at its end; only one
                  still in another currency says more, under its cells. */}
                  {t && state && (reviewing || ignored) && !folded ? (
                    <div
                      className={cn(
                        "mt-2 flex flex-wrap items-center gap-2 px-1 lg:sticky lg:left-0 lg:mt-0 lg:w-fit lg:px-3 lg:pb-2 lg:pl-15",
                        !(reviewing && state.foreign) && "lg:hidden",
                      )}
                    >
                      {reviewing && state.foreign ? (
                        <>
                          <span className="text-xs text-muted-foreground">
                            Imported in{" "}
                            <span className="font-semibold text-foreground">
                              {formatMoney(t.amount, t.currency)}
                            </span>
                            . Convert it to INR at the rate for its date to
                            confirm it.
                          </span>
                          <ConvertButton ids={[t.id]} />
                        </>
                      ) : (
                        <span className="text-xs text-muted-foreground">
                          {reviewing
                            ? "Imported, not counted yet."
                            : "Ignored, not counted."}
                        </span>
                      )}
                      <span className="contents lg:hidden">
                        <RowReview
                          id={t.id}
                          name={name}
                          state={state}
                          edited={edited}
                          before={beforeConfirm}
                          onStart={holdRow}
                          held={isHeld}
                          labelled
                        />
                      </span>
                    </div>
                  ) : null}
                </div>
              );
              // The new rows end where the saved ones begin: say so, or that
              // nothing saved matches.
              if (index !== newRows - 1) return sheetRow;
              return (
                <Fragment key={row.key}>
                  {sheetRow}
                  <button
                    type="button"
                    onClick={() => addRow("description")}
                    className={cn(GRID_ADD, GRID_MIN_WIDTH)}
                  >
                    <span className="inline-flex items-center gap-1.5 lg:sticky lg:left-3">
                      <Plus className="size-3.5" />
                      Add row
                    </span>
                  </button>
                  <SectionBand
                    tone="saved"
                    title="Saved"
                    count={pagination.total}
                    note={
                      waiting.length > 0 ? (
                        <>
                          <span className={cn("font-semibold", WARNING_INK)}>
                            {waiting.length} to review on this page
                          </span>
                          <span className="text-muted-foreground">
                            Imported, not counted yet.
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              setSelected(
                                new Set(waiting.map((row) => row.id as string)),
                              )
                            }
                            className="inline-flex min-h-11 items-center rounded-md px-1.5 font-medium text-foreground underline underline-offset-4 hover:bg-card focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none lg:min-h-6"
                          >
                            Select {waiting.length === 1 ? "it" : "them"}
                          </button>
                        </>
                      ) : null
                    }
                    action={
                      // From `lg` up the box sits in the "#" heading.
                      <span className="lg:hidden">
                        <SelectAll
                          selected={picked.length}
                          total={selectable.length}
                          onChange={selectAll}
                          label="Select all"
                        />
                      </span>
                    }
                    hint={
                      saved.size === 0
                        ? onlyReview(filters)
                          ? "Nothing left to review."
                          : Object.values(filters).some(Boolean)
                            ? "No saved transactions match these filters."
                            : "No saved transactions yet."
                        : undefined
                    }
                  />
                </Fragment>
              );
            })}
          </SheetHeader>
          <SheetPagination
            basePath={basePath}
            filters={filters}
            order={order}
            {...pagination}
            locked={locked}
            onLocked={onLocked}
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <ClipboardPaste className="size-3.5 shrink-0" />
            New rows go at the top. Copy cells in Excel and paste into any cell.
            Enter moves down, Ctrl+D copies the cell above, Alt+Enter confirms a
            row, Ctrl+Enter saves.
          </p>
        </div>

        {/* Unsaved edits keep their Save and Discard in view while rows are
          ticked; the selection bar stacks above. */}
        <div className={STICKY_FOOTER}>
          {picked.length > 0 ? (
            <SelectionBar
              count={picked.length}
              noun={["transaction", "transactions"]}
              total={selectable.length}
              onSelectAll={() => selectAll(true)}
              onClear={() => setSelected(new Set())}
              error={changeCount === 0 ? formError : null}
            >
              {canConvert.length > 0 ? (
                <BulkButton
                  icon={ArrowRightLeft}
                  label="Convert to INR"
                  count={canConvert.length}
                  pending={bulkPending}
                  disabled={busy}
                  title="Convert to rupees at the rate for each one's date"
                  onClick={bulkConvert}
                />
              ) : null}
              <BulkButton
                icon={Check}
                label="Confirm"
                count={canConfirm.length}
                pending={bulkPending}
                disabled={busy || (askingToConfirm > 0 && !confirmAs)}
                title={
                  askingToConfirm > 0 && !confirmAs
                    ? "Choose Personal or Family above first"
                    : "Count them in balances and spending"
                }
                onClick={() => bulkStatus(canConfirm, "confirmed")}
              />
              <ScopeBulkButton
                ids={pickedSaved.map((t) => t.id)}
                target="family"
                family={family}
                disabled={busy || bulkPending}
              />
              <ScopeBulkButton
                ids={pickedSaved.map((t) => t.id)}
                target="personal"
                family={family}
                disabled={busy || bulkPending}
              />
              <BulkButton
                icon={EyeOff}
                label="Ignore"
                count={canIgnore.length}
                pending={bulkPending}
                disabled={busy}
                title="Leave them out of balances and spending"
                onClick={() => bulkStatus(canIgnore, "ignored")}
              />
              {canReview.length > 0 ? (
                <BulkButton
                  icon={RotateCcw}
                  label="Back to review"
                  count={canReview.length}
                  pending={bulkPending}
                  disabled={busy}
                  onClick={() => bulkStatus(canReview, "needs_review")}
                />
              ) : null}
              <CategorySelect
                unstyled
                value=""
                onValueChange={(id) => {
                  if (id) bulkCategory(id);
                }}
                categories={categories}
                extra={[{ value: NO_CATEGORY, label: "Uncategorised" }]}
                placeholder="Category…"
                disabled={bulkPending || busy || canFile.length === 0}
                aria-label={`Set the category of ${canFile.length} selected`}
                className="inline-flex h-11 flex-1 items-center justify-center gap-1.5 rounded-lg border border-input bg-card px-3 text-xs font-medium shadow-xs hover:bg-muted disabled:opacity-50 sm:h-8 sm:flex-none dark:bg-input/20"
              />
              <BulkButton
                icon={Trash2}
                label="Delete"
                tone="destructive"
                pending={bulkPending}
                disabled={busy}
                onClick={bulkRemove}
              />
            </SelectionBar>
          ) : null}
          <p role="status" className="sr-only">
            {changeCount > 0
              ? `${changeCount} unsaved ${changeCount === 1 ? "change" : "changes"}`
              : ""}
          </p>
          {/* Nothing to save, nothing in the way of the rows. */}
          {changeCount > 0 || (picked.length === 0 && formError) ? (
            <div
              className={cn(
                "surface flex flex-col gap-3 rounded-2xl p-3 transition-shadow sm:flex-row sm:items-center sm:justify-between",
                // Unsaved work lifts the bar off the sheet scrolling under it.
                changeCount > 0 && "border-primary/40 bg-card shadow-lift",
              )}
            >
              <div className="space-y-0.5 text-xs">
                <p className="font-semibold">
                  {changeCount === 0 ? "No changes" : null}
                  {[
                    newCount > 0 ? `${newCount} new` : null,
                    editCount > 0 ? `${editCount} edited` : null,
                    removeCount > 0 ? `${removeCount} to delete` : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                  {invalidCount > 0 ? (
                    <span className="text-destructive">
                      {" "}
                      · {invalidCount} to fix
                    </span>
                  ) : null}
                </p>
                {formError ? (
                  <p
                    role="alert"
                    className="flex items-center gap-1.5 font-medium text-destructive"
                  >
                    <CircleAlert className="size-3.5 shrink-0" />
                    {formError}
                  </p>
                ) : (
                  <p className="text-pretty text-muted-foreground">
                    Changes are kept on this page until you save.
                  </p>
                )}
              </div>
              <div className="flex flex-wrap gap-2">
                {changeCount > 0 ? (
                  <ConfirmDialog
                    title="Discard your changes?"
                    description="Rows you typed, edits to saved rows and rows marked for deletion all go back to how they were."
                    confirmLabel="Discard"
                    tone="destructive"
                    action={async () => {
                      discardChanges();
                      return { ok: true };
                    }}
                    trigger={
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={pending || busy}
                        className="flex-1 text-xs sm:flex-none"
                      >
                        Discard
                      </Button>
                    }
                  />
                ) : null}
                {hasDuplicates ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={pending || busy}
                    className="flex-1 text-xs sm:flex-none"
                    onClick={() => save(true)}
                  >
                    Save anyway
                  </Button>
                ) : null}
                <Button
                  type="button"
                  size="sm"
                  disabled={pending || busy || changeCount === 0}
                  className="flex-1 gap-1.5 text-xs sm:flex-none"
                  onClick={() => save(false)}
                >
                  {pending ? (
                    <LoaderCircle className="size-3.5 animate-spin" />
                  ) : (
                    <Save className="size-3.5" />
                  )}
                  {pending ? "Saving…" : `Save (${changeCount})`}
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </ConfirmScope.Provider>
  );
}

/** The bulk category picker's "Uncategorised", apart from "nothing picked". */
const NO_CATEGORY = "__none";

const BULK_STATUS_TOAST: Record<FinanceTransactionStatus, string> = {
  confirmed: "Confirmed",
  ignored: "Ignored",
  needs_review: "Back in review:",
  awaiting_approval: "Awaiting approval",
};

/** Where a cell sits in the phone layout: the wide ones take a full row. */
const CELL_SPAN: Partial<Record<BatchColumn, string>> = {
  description: "col-span-2 lg:col-span-1",
  category: "col-span-2 sm:col-span-1",
  notes: "col-span-2 sm:col-span-1",
  counterparty: "col-span-2 sm:col-span-1",
};

const PLACEHOLDER: Partial<Record<BatchColumn, string>> = {
  date: "DD/MM/YYYY",
  description: "Groceries…",
  account: "Account",
  to: "Account or card",
  amount: "0",
  currency: "INR",
  category: "Category",
};

function Cell({
  row,
  column,
  value,
  error,
  changed,
  accounts,
  categories,
  disabled,
  struck,
  muted,
  rupees,
  kind,
  onChange,
  onKeyDown,
  onPaste,
  onBlur,
}: {
  row: number;
  column: BatchColumn;
  value: string;
  error?: string;
  /** Differs from the saved value. */
  changed: boolean;
  /** For an account cell: the accounts it can name. */
  accounts?: readonly AccountChoice[];
  /** For the category cell: the tree to pick from, and ids by label. */
  categories?: {
    list: readonly BatchCategory[];
    ids: Map<string, string>;
  };
  disabled?: boolean;
  struck?: boolean;
  /** Not counted: an ignored row's figures step back. */
  muted?: boolean;
  /** For the amount of a converted row: what it is recorded as, in rupees. */
  rupees?: number | null;
  kind: BatchKind;
  onChange: (value: string) => void;
  onKeyDown: (event: React.KeyboardEvent<HTMLElement>) => void;
  onPaste: (event: React.ClipboardEvent<HTMLElement>) => void;
  onBlur?: () => void;
}) {
  const id = `batch-${row}-${column}`;
  const shared = {
    id,
    "data-row": row,
    "data-col": column,
    "aria-invalid": error ? true : undefined,
    "aria-describedby": rupees != null ? `${id}-rupees` : undefined,
    // A cell too narrow for its text says it in full on hover.
    title:
      error ??
      (disabled || column === "kind" || column === "currency"
        ? undefined
        : value || undefined),
    disabled,
    onKeyDown,
    onPaste,
  };
  const moneyText = muted ? undefined : MONEY_TEXT[kind];
  const className = cn(
    CELL_INPUT,
    // The whole cell is the control, and its text sits at the row's middle.
    "lg:h-full lg:min-h-10",
    // A menu's arrow steps back until its row is in use.
    "lg:[&>svg]:opacity-40 lg:hover:[&>svg]:opacity-100 lg:focus-visible:[&>svg]:opacity-100",
    changed && CELL_CHANGED,
    struck && "line-through opacity-60",
  );
  return (
    <div
      className={cn(
        "min-w-0 space-y-1 lg:space-y-0",
        GRID_CELL,
        CELL_SPAN[column],
        column === "amount" && cn(PIN_AMOUNT, PIN_FILL),
      )}
    >
      <label
        htmlFor={id}
        className="block text-xs font-semibold text-muted-foreground lg:sr-only"
      >
        {COLUMN_LABEL[column]}
        {error ? (
          <span className="font-medium text-destructive"> · {error}</span>
        ) : null}
      </label>
      {column === "kind" ? (
        <SearchSelect
          unstyled
          {...shared}
          value={parseKind(value) ?? "out"}
          onValueChange={onChange}
          className={cn(className, "pr-1", moneyText)}
        >
          {(Object.keys(BATCH_KIND_LABEL) as BatchKind[]).map((kind) => (
            <option key={kind} value={kind}>
              {BATCH_KIND_LABEL[kind]}
            </option>
          ))}
        </SearchSelect>
      ) : column === "currency" ? (
        <SearchSelect
          unstyled
          {...shared}
          value={parseCurrency(value) ?? value}
          // A pasted code the list doesn't have still shows as typed.
          text={
            CURRENCY_OPTIONS.some((o) => o.value === parseCurrency(value))
              ? undefined
              : value
          }
          onValueChange={onChange}
          options={CURRENCY_OPTIONS}
          searchPlaceholder="Search currencies…"
          placeholder={PLACEHOLDER.currency}
          className={cn(
            className,
            "pr-1",
            // Rupees are the rule; another currency is what to notice.
            parseCurrency(value) === BASE_CURRENCY
              ? "text-muted-foreground"
              : "font-medium",
          )}
        />
      ) : categories ? (
        <CategorySelect
          unstyled
          {...shared}
          value={categories.ids.get(value.trim().toLowerCase()) ?? ""}
          text={value}
          onValueChange={(id) =>
            onChange(id ? categoryLabel(categories.list, id) : "")
          }
          categories={categories.list}
          extra={[{ value: "", label: "Uncategorised" }]}
          placeholder={PLACEHOLDER[column]}
          className={cn(className, "pr-1")}
        />
      ) : accounts ? (
        <AccountCell
          shared={shared}
          value={column === "to" && disabled && !struck ? "" : value}
          accounts={accounts}
          placeholder={
            column === "to" && disabled && !struck ? "—" : PLACEHOLDER[column]
          }
          onChange={onChange}
          className={cn(
            className,
            "pr-1",
            column === "to" && disabled && "[&>svg]:hidden",
          )}
        />
      ) : (
        <input
          {...shared}
          name={column}
          value={value}
          inputMode={column === "amount" ? "decimal" : undefined}
          placeholder={PLACEHOLDER[column]}
          autoComplete="off"
          onChange={(e) => onChange(e.target.value)}
          onBlur={onBlur}
          className={cn(
            className,
            column === "date" && "tabular-nums",
            column === "description" && "font-medium",
            column === "amount" &&
              cn("text-right font-semibold tabular-nums", moneyText),
            // Under the rupees it is recorded as, the charge steps back.
            rupees != null &&
              "lg:pt-6 lg:pb-1 lg:text-xs lg:font-normal lg:text-muted-foreground",
          )}
        />
      )}
      {/* The figure that counts, over the charge as it was made. A phone's
          card says it in the note under its cells. */}
      {rupees != null ? (
        <span
          id={`${id}-rupees`}
          className={cn(
            "pointer-events-none absolute top-2 right-2.5 left-1 hidden truncate text-right text-sm font-semibold tabular-nums lg:block",
            moneyText,
            struck && "line-through opacity-60",
          )}
        >
          {formatMoney(rupees)}
        </span>
      ) : null}
    </div>
  );
}

/**
 * A heading across the sheet between its parts: the rows being typed, then
 * the saved ones.
 */
function SectionBand({
  tone,
  title,
  count,
  hint,
  note,
  action,
}: {
  tone: "new" | "saved";
  title: string;
  count?: number;
  hint?: string;
  /** What the part's rows are waiting for, and a way to act on it. */
  note?: React.ReactNode;
  action?: React.ReactNode;
}) {
  return (
    <div className={cn(GRID_BAND, GRID_MIN_WIDTH)}>
      {/* Stays at the left edge while the sheet scrolls sideways. */}
      <span className="contents lg:sticky lg:left-3 lg:flex lg:items-center lg:gap-x-2">
        <span
          aria-hidden="true"
          className={cn(
            "size-1.5 rounded-full",
            tone === "new" ? "bg-success" : "bg-muted-foreground/50",
          )}
        />
        <span className="font-semibold text-foreground">{title}</span>
        {count !== undefined ? (
          <span className="text-muted-foreground tabular-nums">{count}</span>
        ) : null}
        {hint ? (
          <span className="text-muted-foreground before:mr-2 before:content-['·']">
            {hint}
          </span>
        ) : null}
        {note}
      </span>
      {action ? <span className="ml-auto">{action}</span> : null}
    </div>
  );
}

/** Where a saved row came from: Gmail or a statement, and how many bills it carries. */
function RowMarks({
  gmail,
  statement,
  bills,
  converted,
}: {
  gmail: boolean;
  statement: boolean;
  bills: number;
  /** What a charge in another currency was, when it was converted. */
  converted: string | null;
}) {
  if (!gmail && !statement && bills === 0 && !converted) return null;
  return (
    <span className="inline-flex shrink-0 items-center gap-1 text-muted-foreground">
      {converted ? (
        <span
          role="img"
          aria-label={`Charged ${converted}`}
          title={`Charged ${converted}`}
        >
          <Globe aria-hidden="true" className="size-3.5" />
        </span>
      ) : null}
      {gmail ? (
        <Mail aria-label="Imported from Gmail" className="size-3.5" />
      ) : null}
      {statement ? (
        <FileText aria-label="Added from a statement" className="size-3.5" />
      ) : null}
      {bills > 0 ? (
        <span
          role="img"
          aria-label={`${bills} ${bills === 1 ? "bill" : "bills"} attached`}
          className="inline-flex items-center gap-0.5 text-xs tabular-nums"
        >
          <Paperclip aria-hidden="true" className="size-3.5" />
          {bills > 1 ? bills : null}
        </span>
      ) : null}
    </span>
  );
}

/** Whether the sheet is narrowed to what waits for review, and only that. */
function onlyReview(filters: SheetFilterValues): boolean {
  const { status, ...rest } = filters;
  return status === "needs_review" && !Object.values(rest).some(Boolean);
}

/** A row's Confirm and Ignore while it waits for review, or its Restore. */
function RowReview({
  id,
  name,
  state,
  edited,
  before,
  onStart,
  held,
  labelled = false,
}: {
  id: string;
  name: string;
  state: ReviewState;
  /** The row has edits, which confirming it saves. */
  edited: boolean;
  /** Runs before a confirm; what it returns, if anything, stops it. */
  before: () => Promise<string | null>;
  /** Called as a change starts, inside its transition. */
  onStart: () => void;
  /** One of the row’s buttons is at work: the others wait. */
  held: boolean;
  /** With words on every button, where there is room (a phone's card). */
  labelled?: boolean;
}) {
  if (state.status === "ignored") {
    return (
      <StatusButton
        id={id}
        status="needs_review"
        icon={RotateCcw}
        label="Restore"
        name={name}
        title="Put it back in review"
        iconOnly={!labelled}
        onStart={onStart}
        held={held}
      />
    );
  }
  if (state.status !== "needs_review") return null;
  return (
    <>
      {state.foreign ? null : (
        <StatusButton
          id={id}
          status="confirmed"
          icon={Check}
          label={labelled && edited ? "Save and confirm" : "Confirm"}
          says={edited ? "Save and confirm" : "Confirm"}
          name={name}
          title={
            edited
              ? "Save this row’s changes and count it"
              : "Count it in balances and spending"
          }
          before={async () =>
            state.homeless ? "Choose its account first." : before()
          }
          onStart={onStart}
          held={held}
        />
      )}
      <StatusButton
        id={id}
        status="ignored"
        icon={EyeOff}
        label="Ignore"
        name={name}
        title="Ignore: leave it out of balances and spending"
        iconOnly={!labelled}
        onStart={onStart}
        held={held}
      />
    </>
  );
}

function RowActions({
  index,
  name,
  row,
  edited,
  source,
  bills,
  lookups,
  onRemove,
  onRevert,
  held,
  className,
  children,
}: {
  index: number;
  /** What the row is called to a screen reader. */
  name: string;
  row: Row;
  edited: boolean;
  source?: TransactionRow;
  bills: BillFile[];
  lookups: TransactionLookups;
  onRemove: (index: number) => void;
  onRevert: (index: number) => void;
  /** Its status is being changed: nothing else on it can be. */
  held: boolean;
  className?: string;
  /** Buttons ahead of the row's own. */
  children?: React.ReactNode;
}) {
  return (
    <span className={cn("items-center gap-0.5", className)}>
      {children}
      {edited ? (
        <button
          type="button"
          aria-label={`Undo changes to ${name}`}
          title="Undo changes"
          disabled={held}
          onClick={() => onRevert(index)}
          className={ROW_ACTION}
        >
          <Undo2 className="size-4" />
        </button>
      ) : source ? (
        // The full form, for the time, payment method, reference and bills.
        // It saves straight away, so it waits while the row has sheet edits.
        <TransactionDialog
          {...lookups}
          transaction={source.transaction}
          bills={bills}
          emailSubject={source.email?.subject}
          trigger={
            <button
              type="button"
              aria-label={`Open ${name} in full`}
              title="Open in full"
              disabled={row.removed || held}
              className={ROW_ACTION}
            >
              <PencilLine className="size-4" />
            </button>
          }
        />
      ) : (
        // An empty slot, so every row's trash lines up in the column.
        <span aria-hidden="true" className="hidden size-9 lg:block" />
      )}
      <button
        type="button"
        aria-label={
          row.removed
            ? `Keep ${name}`
            : row.id
              ? `Delete ${name}`
              : `Remove ${name}`
        }
        title={row.removed ? "Keep this row" : "Delete row"}
        disabled={held}
        onClick={() => onRemove(index)}
        className={cn(
          ROW_ACTION,
          row.removed
            ? "text-destructive"
            : "hover:bg-destructive/10 hover:text-destructive",
        )}
      >
        {row.removed ? (
          <RotateCcw className="size-4" />
        ) : (
          <Trash2 className="size-4" />
        )}
      </button>
    </span>
  );
}

const STATUS_TOAST: Record<FinanceTransactionStatus, string> = {
  confirmed: "Transaction confirmed",
  ignored: "Transaction ignored",
  needs_review: "Transaction back in review",
  awaiting_approval: "Transaction awaiting approval",
};

/** Converts rows still in another currency to rupees, at each one's day. */
function ConvertButton({
  ids,
  label = "Convert to INR",
}: {
  ids: string[];
  label?: string;
}) {
  const [pending, startTransition] = useTransition();
  return (
    <Button
      size="sm"
      variant="outline"
      className="gap-1.5 text-xs"
      disabled={pending || ids.length === 0}
      onClick={() =>
        startTransition(async () => {
          const result = await convertTransactions(ids);
          toast.add(
            result.ok
              ? {
                  type: "success",
                  title: `Converted ${result.data.converted} to INR`,
                  description: "Check the rupee amount, then confirm.",
                }
              : { type: "error", title: result.error },
          );
        })
      }
    >
      {pending ? (
        <LoaderCircle className="size-3.5 animate-spin" />
      ) : (
        <ArrowRightLeft className="size-3.5" />
      )}
      {pending ? "Fetching rates…" : label}
    </Button>
  );
}

function StatusButton({
  id,
  status,
  icon: Icon,
  label,
  says = label,
  name,
  title,
  iconOnly = false,
  before,
  onStart,
  held,
}: {
  id: string;
  status: FinanceTransactionStatus;
  icon: typeof Check;
  label: string;
  /** What it does, for a screen reader, where the label is cut short. */
  says?: string;
  /** The row it acts on, for a screen reader. */
  name: string;
  title: string;
  iconOnly?: boolean;
  /** Runs first; what it returns, if anything, stops the change. */
  before?: () => Promise<string | null>;
  onStart: () => void;
  held: boolean;
}) {
  const [pending, startTransition] = useTransition();
  const confirmScope = useConfirmScope();
  const asking = status === "confirmed" && confirmScope.asks(id);
  const icon = pending ? (
    <LoaderCircle
      className={cn("animate-spin", iconOnly ? "size-4" : "size-3.5")}
    />
  ) : (
    <Icon className={iconOnly ? "size-4" : "size-3.5"} />
  );
  const run = () =>
    startTransition(async () => {
      onStart();
      const error = before ? await before() : null;
      const result = error
        ? { ok: false as const, error }
        : await setTransactionStatus(
            id,
            status,
            asking ? confirmScope.answer : null,
          );
      toast.add(
        result.ok
          ? { type: "success", title: STATUS_TOAST[status] }
          : { type: "error", title: result.error },
      );
    });
  const shared = {
    type: "button" as const,
    "aria-label": `${says} ${name}`,
    title:
      asking && !confirmScope.answer
        ? "Choose Personal or Family above first"
        : title,
    disabled: pending || held || (asking && !confirmScope.answer),
    onClick: run,
  };
  if (iconOnly) {
    return (
      <button {...shared} className={ROW_ACTION}>
        {icon}
      </button>
    );
  }
  return (
    <Button {...shared} size="sm" variant="outline" className="gap-1.5 text-xs">
      {icon}
      {label}
    </Button>
  );
}

/**
 * An account cell holds the account's name as typed or pasted; the picker
 * works in ids. Text that names no account stays on show until replaced.
 */
function AccountCell({
  shared,
  value,
  accounts,
  placeholder,
  onChange,
  className,
}: {
  shared: Omit<
    React.ComponentProps<typeof AccountSelect>,
    "accounts" | "value" | "onValueChange"
  >;
  value: string;
  accounts: readonly AccountChoice[];
  placeholder?: string;
  onChange: (value: string) => void;
  className: string;
}) {
  const needle = value.trim().toLowerCase();
  const match = needle
    ? accounts.find((a) =>
        accountNames(a).some((n) => n?.toLowerCase() === needle),
      )
    : undefined;
  return (
    <div className="relative isolate lg:h-full">
      {match ? (
        <span
          aria-hidden="true"
          style={ribbonStyle(match.id)}
          className="pointer-events-none absolute top-1/2 left-2.5 z-10 size-2.5 -translate-y-1/2 rounded-full bg-(--ribbon)"
        />
      ) : null}
      <AccountSelect
        unstyled
        {...shared}
        value={match?.id ?? ""}
        text={match ? undefined : value}
        onValueChange={(id) => {
          const account = accounts.find((a) => a.id === id);
          onChange(account ? accountLabel(account) : "");
        }}
        accounts={accounts}
        placeholder={placeholder}
        className={cn(className, match && "pl-7")}
      />
    </div>
  );
}
