"use client";

import { CircleAlert, LoaderCircle } from "lucide-react";
import { useEffect, useId, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { toast } from "@/components/ui/toast";
import { BASE_CURRENCY, CURRENCY_OPTIONS } from "@/lib/finance/currencies";
import { formatMoney, isLiability } from "@/lib/finance/model";
import {
  amountUnit,
  transferTargets,
  varianceNote,
} from "@/lib/finance/settlement-sheet";
import { cn } from "@/lib/utils";
import {
  type AlertChoice,
  deleteSettlementItem,
  findBankAlerts,
  linkBankAlert,
  markSettlementItemSent,
  paySettlementItem,
  saveSettlementItem,
  undoSettlementItem,
  unmarkSettlementItemSent,
} from "../settlement-actions";
import { CurrencyNote } from "./currency-note";
import {
  AccountField,
  CategoryField,
  SegmentedField,
  SelectField,
  TextField,
} from "./form-dialog";
import { SettlementBrowser } from "./settlement-browser";
import type { BudgetView, LineView } from "./settlement-types";
import type { SettlementLookups } from "./settlement-view";

/** A labelled on/off switch whose whole row is the 44px target. */
export function SwitchField({
  name,
  label,
  hint,
  checked,
  onChange,
  disabled,
}: {
  name: string;
  label: string;
  hint?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <label
      htmlFor={id}
      className="flex min-h-11 cursor-pointer items-center justify-between gap-3 has-disabled:cursor-not-allowed has-disabled:opacity-60"
    >
      <span className="min-w-0">
        <span className="block text-sm font-medium">{label}</span>
        {hint ? (
          <span className="block text-xs text-pretty text-muted-foreground">
            {hint}
          </span>
        ) : null}
      </span>
      <input
        id={id}
        name={name}
        type="checkbox"
        role="switch"
        aria-checked={checked}
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        className="h-6 w-11 shrink-0 cursor-pointer appearance-none rounded-full bg-input transition-colors outline-none checked:bg-primary focus-visible:ring-3 focus-visible:ring-ring/40 disabled:cursor-not-allowed relative after:absolute after:top-0.5 after:left-0.5 after:size-5 after:rounded-full after:bg-background after:shadow-xs after:transition-transform after:content-[''] checked:after:translate-x-5"
      />
    </label>
  );
}

export type SheetTarget =
  | { mode: "edit"; line: LineView; note?: string }
  | { mode: "budget"; budget: BudgetView }
  | {
      mode: "add";
      kind: "card" | "fixed" | "send" | "budget";
      /** Pre-fills a new line, such as a card's statement. */
      seed?: { name?: string; targetAccountId?: string; amount?: string };
    };

type Kind = "card" | "fixed" | "transfer" | "send";

const KIND_LABEL: { value: Kind; label: string }[] = [
  { value: "card", label: "Card bill" },
  { value: "fixed", label: "Fixed bill" },
  { value: "transfer", label: "Transfer" },
  { value: "send", label: "Send later" },
];

function initialKind(target: SheetTarget): Kind {
  if (target.mode === "budget") return "fixed";
  if (target.mode === "add") {
    return target.kind === "budget" ? "fixed" : (target.kind as Kind);
  }
  const { line } = target;
  if (line.kind === "send") return "send";
  if (line.type === "bill_settlement") return "card";
  return line.type === "transfer" ? "transfer" : "fixed";
}

/**
 * Adds or edits one line: a bottom sheet on a phone, a dialog from `sm`.
 * Bills, card bills, transfers and family money share it; a budget line
 * takes the short form. A paid line keeps its kind and shows how it was
 * settled, with its undo.
 */
export function LineSheet({
  target,
  settlementId,
  lookups,
  onClose,
}: {
  target: SheetTarget | null;
  settlementId: string;
  lookups: SettlementLookups;
  onClose: () => void;
}) {
  return (
    <Dialog open={target !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto rounded-2xl shadow-lift sm:max-w-lg">
        {target ? (
          <LineForm
            key={
              target.mode === "edit"
                ? target.line.id
                : target.mode === "budget"
                  ? target.budget.id
                  : `add-${target.kind}`
            }
            target={target}
            settlementId={settlementId}
            lookups={lookups}
            onClose={onClose}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function LineForm({
  target,
  settlementId,
  lookups,
  onClose,
}: {
  target: SheetTarget;
  settlementId: string;
  lookups: SettlementLookups;
  onClose: () => void;
}) {
  const id = useId();
  const line = target.mode === "edit" ? target.line : null;
  const budget = target.mode === "budget" ? target.budget : null;
  const budgetAdd =
    budget !== null || (target.mode === "add" && target.kind === "budget");
  const settled = line
    ? line.state !== "planned" && line.state !== "suggested"
    : false;
  const [kind, setKind] = useState<Kind>(initialKind(target));
  const [repeats, setRepeats] = useState(line?.repeats ?? true);
  const [counts, setCounts] = useState(line?.countInTotal ?? true);
  // A line may be priced in another currency: it is converted to rupees when
  // saved, and never saved as foreign money under a rupee label.
  const seed = target.mode === "add" ? target.seed : undefined;
  const [currency, setCurrency] = useState(line?.currency ?? BASE_CURRENCY);
  const [amountText, setAmountText] = useState(
    line?.amountInput ?? budget?.amountInput ?? seed?.amount ?? "",
  );
  const [paidOn, setPaidOn] = useState(line?.paidAtInput ?? "");
  const unit = amountUnit(currency);
  const [error, setError] = useState<string | null>(
    target.mode === "edit" ? (target.note ?? null) : null,
  );
  const [pending, startTransition] = useTransition();
  const held = lookups.accounts.filter((a) => !isLiability(a.type));
  // A transfer may go to any account but a card, a loan included (an EMI);
  // a card is paid as a bill.
  const targets = transferTargets(lookups.accounts);
  const cards = lookups.accounts.filter((a) => a.type === "credit_card");
  const expense = lookups.categories.filter((c) => c.kind === "expense");

  function build(form: HTMLFormElement, extra: Record<string, string> = {}) {
    const data = new FormData(form);
    if (line) data.set("id", line.id);
    else if (budget) data.set("id", budget.id);
    if (!line && !budget) data.set("settlementId", settlementId);
    data.set("section", budgetAdd ? "budget" : "bills");
    const type =
      kind === "card"
        ? "bill_settlement"
        : kind === "fixed"
          ? "transaction"
          : "transfer";
    data.set("type", type);
    const two = type !== "transaction";
    const chosen = String(data.get("target") ?? "");
    data.set("targetAccountId", two ? chosen : "");
    data.set("categoryId", two ? "" : String(data.get("category") ?? ""));
    if (budgetAdd) data.set("type", "transaction");
    data.set("currency", budgetAdd ? BASE_CURRENCY : currency);
    data.set("paidAt", budgetAdd ? "" : paidOn);
    data.set("repeats", repeats ? "on" : "off");
    data.set("countInTotal", counts ? "on" : "off");
    data.set("sendLater", kind === "send" ? "on" : "off");
    data.set(
      "recordTransaction",
      line && settled && !line.recordTransaction ? "off" : "on",
    );
    if (budgetAdd) data.set("categoryId", String(data.get("category") ?? ""));
    for (const [key, value] of Object.entries(extra)) data.set(key, value);
    return data;
  }

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    setError(null);
    startTransition(async () => {
      const result = await saveSettlementItem(build(form));
      if (!result.ok) return setError(result.error);
      toast.add({
        type: "success",
        title: line || budget ? "Changes saved" : "Added",
      });
      onClose();
    });
  }

  /** For an auto-debit already in the balances: ticked done, nothing recorded. */
  function markDone(form: HTMLFormElement) {
    setError(null);
    startTransition(async () => {
      const saved = await saveSettlementItem(
        build(form, { recordTransaction: "off" }),
      );
      if (!saved.ok) return setError(saved.error);
      const result = await paySettlementItem(saved.data.id);
      if (!result.ok) return setError(result.error);
      toast.add({ type: "success", title: `${line?.name ?? "Line"} done` });
      onClose();
    });
  }

  const title = line
    ? line.name || "Edit line"
    : budget
      ? "Edit budget"
      : budgetAdd
        ? "Add a category"
        : kind === "send"
          ? "Add family money"
          : "Add a bill";

  return (
    <form onSubmit={submit} className="grid gap-4">
      <DialogHeader className="pr-8">
        <DialogTitle className="text-lg">{title}</DialogTitle>
        <DialogDescription>
          {line
            ? settled
              ? `${kindName(line)}${line.card ? ` · ${line.card.settlesLabel}` : ""}`
              : "Change what this line plans."
            : budgetAdd
              ? "Budget lines are estimates. Spend is tracked from your transactions."
              : "Planned for this cycle. Tick it when it is paid."}
        </DialogDescription>
      </DialogHeader>

      {line && settled ? <Recon line={line} /> : null}

      <fieldset disabled={pending} className="grid min-w-0 gap-4">
        {line && settled ? (
          <>
            <TextField
              id={`${id}-name`}
              name="name"
              label="Name"
              defaultValue={line.name}
              required
              maxLength={80}
            />
            <div className="grid grid-cols-2 gap-3">
              <AccountField
                id={`${id}-account`}
                name="accountId"
                label="Paid from"
                defaultValue={line.accountId}
                accounts={held}
                extra={[{ value: "", label: "Choose" }]}
                required
              />
              <TextField
                id={`${id}-amount`}
                name="amount"
                label={`Paid amount (${unit})`}
                inputMode="decimal"
                value={amountText}
                onChange={(e) => setAmountText(e.target.value)}
                className="h-11 font-semibold sm:h-10"
              />
            </div>
            <input type="hidden" name="target" value={line.targetAccountId} />
            <input type="hidden" name="category" value={line.categoryId} />
          </>
        ) : null}
        {budgetAdd || (line && settled) ? null : (
          <>
            <TextField
              id={`${id}-name`}
              name="name"
              label="Name"
              defaultValue={line?.name ?? seed?.name ?? ""}
              required
              maxLength={80}
            />
            {settled ? null : (
              <SegmentedField
                name="kindChoice"
                label="Kind"
                value={kind}
                options={KIND_LABEL}
                onChange={setKind}
              />
            )}
            <AccountField
              id={`${id}-account`}
              name="accountId"
              label="Paid from"
              defaultValue={line?.accountId ?? ""}
              accounts={held}
              extra={[{ value: "", label: "Choose" }]}
              required
            />
            {kind === "fixed" ? (
              <CategoryField
                id={`${id}-category`}
                name="category"
                label="Category"
                defaultValue={line?.categoryId ?? ""}
                categories={expense}
                kinds={["expense"]}
                extra={[{ value: "", label: "Choose" }]}
              />
            ) : (
              <AccountField
                id={`${id}-target`}
                name="target"
                label={
                  kind === "card"
                    ? "Card"
                    : kind === "send"
                      ? "Set aside in"
                      : "To account"
                }
                defaultValue={
                  line?.targetAccountId ?? seed?.targetAccountId ?? ""
                }
                accounts={kind === "card" ? cards : targets}
                extra={[{ value: "", label: "Choose" }]}
                required
                hint={
                  kind === "card"
                    ? "Cards on one shared limit are one bill: paying any of them settles it."
                    : undefined
                }
              />
            )}
          </>
        )}
        {budgetAdd ? (
          <>
            <CategoryField
              id={`${id}-category`}
              name="category"
              label="Category"
              defaultValue={budget?.categoryId ?? ""}
              categories={expense}
              kinds={["expense"]}
              extra={[{ value: "", label: "Choose" }]}
              required
            />
            <AccountField
              id={`${id}-account`}
              name="accountId"
              label="Paid from (forecast)"
              defaultValue={budget?.accountId ?? ""}
              accounts={held}
              extra={[{ value: "", label: "Any" }]}
            />
          </>
        ) : null}
        {line && settled ? null : (
          <TextField
            id={`${id}-amount`}
            name="amount"
            label={`Amount (${budgetAdd ? "₹" : unit})`}
            inputMode="decimal"
            value={amountText}
            onChange={(e) => setAmountText(e.target.value)}
            hint={
              kind === "card" && !budgetAdd
                ? "Leave blank to start at what the card owes."
                : undefined
            }
          />
        )}
        {budgetAdd || (line && settled) ? null : (
          <>
            <SelectField
              id={`${id}-currency`}
              label="Currency"
              value={currency}
              onValueChange={setCurrency}
              options={CURRENCY_OPTIONS}
              searchPlaceholder="Search currencies…"
              placeholder={BASE_CURRENCY}
            />
            {currency !== BASE_CURRENCY ? (
              <CurrencyNote
                currency={currency}
                amount={amountText}
                day={paidOn ? paidOn.slice(0, 10) : null}
                onApply={(rupees) => {
                  setAmountText(rupees);
                  setCurrency(BASE_CURRENCY);
                }}
              />
            ) : null}
          </>
        )}
        {budgetAdd ? null : (
          <TextField
            id={`${id}-paid-on`}
            name="paidOnField"
            label={settled ? "Paid on" : "Pay date"}
            type="datetime-local"
            value={paidOn}
            onChange={(e) => setPaidOn(e.target.value)}
            hint={
              settled
                ? "Moves the payment's date."
                : "When it is, or will be, paid. Ticking records the payment at this time."
            }
          />
        )}
        <TextField
          id={`${id}-notes`}
          name="notes"
          label="Notes"
          defaultValue={line?.notes ?? budget?.notes ?? ""}
          maxLength={500}
        />
        {budgetAdd ? null : (
          <div className="grid gap-1 rounded-xl border border-border px-3">
            <SwitchField
              name="repeatsSwitch"
              label="Repeat every month"
              hint="Starts next cycle's sheet too."
              checked={repeats}
              onChange={setRepeats}
            />
            <SwitchField
              name="countSwitch"
              label="Count in total"
              hint="Off to leave it out of the sheet's totals."
              checked={counts}
              onChange={setCounts}
            />
          </div>
        )}
      </fieldset>

      {error ? (
        <p
          role="alert"
          className="flex items-center gap-1.5 text-xs font-medium text-destructive"
        >
          <CircleAlert className="size-3.5 shrink-0" />
          {error}
        </p>
      ) : null}

      <DialogFooter className="sm:items-center">
        {budget ? (
          <div className="flex flex-col gap-2 sm:mr-auto sm:flex-row">
            <ConfirmDialog
              tone="destructive"
              title={`Remove ${budget.name}?`}
              description="It leaves this cycle's budget. Nothing was spent from it, so no balance changes."
              confirmLabel="Remove"
              successMessage="Removed"
              action={async () => {
                const result = await deleteSettlementItem(budget.id);
                if (result.ok) onClose();
                return result;
              }}
              trigger={
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-11 text-xs text-destructive sm:h-8"
                >
                  Remove from this cycle
                </Button>
              }
            />
          </div>
        ) : null}
        {line && !settled ? (
          <div className="flex flex-col gap-2 sm:mr-auto sm:flex-row">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-11 text-xs sm:h-8"
              disabled={pending}
              onClick={(e) => markDone(e.currentTarget.form as HTMLFormElement)}
            >
              Mark done without a payment
            </Button>
            <ConfirmDialog
              tone="destructive"
              title={`Remove ${line.name}?`}
              description="It leaves this cycle's list. Nothing was paid, so no balance changes."
              confirmLabel="Remove"
              successMessage="Removed"
              action={async () => {
                const result = await deleteSettlementItem(line.id);
                if (result.ok) onClose();
                return result;
              }}
              trigger={
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-11 text-xs text-destructive sm:h-8"
                >
                  Remove from this cycle
                </Button>
              }
            />
          </div>
        ) : null}
        <Button
          type="submit"
          size="sm"
          disabled={pending}
          className="h-11 w-full gap-1.5 text-xs sm:h-8 sm:w-auto"
        >
          {pending ? <LoaderCircle className="size-3.5 animate-spin" /> : null}
          {line || budget ? "Save changes" : "Add"}
        </Button>
      </DialogFooter>
      {line && settled ? <UndoPanel line={line} onDone={onClose} /> : null}
    </form>
  );
}

/** What undoing a settled line does, in the words each state needs. */
function UndoPanel({ line, onDone }: { line: LineView; onDone: () => void }) {
  const copy = {
    matched: {
      title: `Unlink ${line.name}?`,
      body: "The transaction returns to Needs review without a category. This bill goes back to unpaid.",
      confirm: "Unlink & mark unpaid",
      done: `${line.name} unlinked and marked unpaid`,
    },
    waiting: {
      title: `Undo paying ${line.name}?`,
      body: "Removes the temporary payment and restores the account's balance. The bill stays on this cycle's list.",
      confirm: "Undo payment",
      done: `${line.name} payment undone`,
    },
    done: {
      title: `Mark ${line.name} unpaid?`,
      body: "No transaction was recorded, so no balance changes.",
      confirm: "Mark unpaid",
      done: `${line.name} marked unpaid`,
    },
  } as const;
  const state =
    line.state === "matched"
      ? "matched"
      : line.state === "waiting" || line.state === "noalert"
        ? "waiting"
        : "done";
  const text = copy[state];
  return (
    <ConfirmDialog
      title={text.title}
      description={text.body}
      confirmLabel={text.confirm}
      successMessage={text.done}
      action={async () => {
        const result = await undoSettlementItem(line.id);
        if (result.ok) onDone();
        return result;
      }}
      trigger={
        <button
          type="button"
          className="h-11 w-full rounded-xl bg-destructive/10 text-sm font-semibold text-destructive outline-none hover:bg-destructive/15 focus-visible:ring-3 focus-visible:ring-ring/40"
        >
          {state === "matched"
            ? "Unlink alert & mark unpaid"
            : state === "waiting"
              ? "Undo payment"
              : "Mark unpaid"}
        </button>
      }
    />
  );
}

const kindName = (line: LineView) =>
  line.kind === "send"
    ? "Family money"
    : line.type === "bill_settlement"
      ? "Card bill"
      : line.type === "transfer"
        ? "Transfer"
        : "Fixed bill";

/** How a settled line was settled, in the tint of its state. */
function Recon({ line }: { line: LineView }) {
  const note =
    line.card && line.amount != null
      ? varianceNote(line.card.billed, line.amount, formatMoney)
      : null;
  const tone =
    line.state === "matched"
      ? "border-success/25 bg-success/[0.08]"
      : line.state === "waiting"
        ? "border-info/25 bg-info/[0.07]"
        : "border-border bg-muted/50";
  return (
    <div
      className={cn(
        "grid gap-1.5 rounded-[14px] border p-3 text-[12.5px]",
        tone,
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <span
          className={cn(
            "inline-flex h-[22px] items-center rounded-full border px-2.5 text-[11.5px] font-semibold",
            line.state === "matched" &&
              "border-success/25 bg-success/10 text-success",
            line.state === "waiting" && "border-info/25 bg-info/10 text-info",
            (line.state === "done" || line.state === "noalert") &&
              "border-border bg-muted text-muted-foreground",
          )}
        >
          {line.state === "matched"
            ? "Matched transaction"
            : line.state === "waiting"
              ? "Waiting for the bank alert"
              : line.state === "noalert"
                ? "Paid · no bank alert"
                : "Done without a payment"}
        </span>
        <b className="tabular-nums">{formatMoney(line.amount ?? 0)}</b>
      </div>
      <p className="text-pretty">{stateLine(line)}</p>
      {note ? <p className="text-muted-foreground">{note}</p> : null}
      {line.state === "waiting" || line.state === "noalert" ? (
        <FindAlertButton line={line} className="w-full justify-center" />
      ) : null}
    </div>
  );
}

function stateLine(line: LineView): string {
  if (line.state === "matched") {
    return [line.matchedPayee, line.matchedAtLabel, line.matchedReference]
      .filter(Boolean)
      .join(" · ");
  }
  if (line.state === "waiting") {
    return `Ticked ${line.settledLabel ?? ""}. It links automatically when the alert arrives.`;
  }
  if (line.state === "noalert") {
    return `Ticked ${line.settledLabel ?? ""}. No bank alert came, so it stays recorded as paid. An alert that arrives later still matches.`;
  }
  return "Already recorded outside this sheet, so no balance moved.";
}

/**
 * "Find bank alert": for a ticked line no alert has matched, lists the
 * imported payments from the same account within a week, ignored ones
 * included, nearest amount first, and links the one the person picks.
 */
export function FindAlertButton({
  line,
  className,
}: {
  line: LineView;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<"alerts" | "browse" | "create">("alerts");
  const [found, setFound] = useState<AlertChoice[] | null>(null);
  const [picked, setPicked] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  useEffect(() => {
    if (!open) return;
    let live = true;
    setFound(null);
    setPicked("");
    setError(null);
    findBankAlerts(line.id).then((result) => {
      if (!live) return;
      if (result.ok) setFound(result.data.candidates);
      else setError(result.error);
    });
    return () => {
      live = false;
    };
  }, [open, line.id]);
  return (
    <>
      <button
        type="button"
        onClick={() => {
          setMode("alerts");
          setOpen(true);
        }}
        className={cn(
          "inline-flex h-11 items-center rounded-xl border border-border bg-card px-3.5 text-[13px] font-semibold outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/40",
          className,
        )}
      >
        Find bank alert
      </button>
      <Dialog
        open={open}
        onOpenChange={(next) => !next && !pending && setOpen(false)}
      >
        <DialogContent
          className={cn("shadow-lift", mode !== "alerts" && "md:max-w-2xl")}
        >
          {mode === "alerts" ? (
            <>
              <DialogHeader className="pr-8">
                <DialogTitle className="text-lg">
                  Find the bank alert
                </DialogTitle>
                <DialogDescription>
                  Imported payments from{" "}
                  {line.accountName || "the same account"} within a week of{" "}
                  {line.settledLabel ?? "the tick"}, nearest to{" "}
                  {formatMoney(line.amount ?? 0)} first. Pick the one that is{" "}
                  {line.name}.
                </DialogDescription>
              </DialogHeader>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant="outline"
                  className="h-11 flex-1"
                  disabled={pending}
                  onClick={() => setMode("browse")}
                >
                  Browse transactions
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  className="h-11 flex-1"
                  disabled={pending}
                  onClick={() => setMode("create")}
                >
                  Create transaction
                </Button>
              </div>
              <fieldset
                className="grid max-h-[50dvh] gap-2 overflow-y-auto"
                disabled={pending}
              >
                <legend className="sr-only">
                  Bank alerts that could be {line.name}
                </legend>
                {error ? (
                  <p className="text-sm text-destructive">{error}</p>
                ) : found === null ? (
                  <p className="text-sm text-muted-foreground">Looking...</p>
                ) : found.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    No imported payment from that account fits. If the alert
                    never arrives the line stays paid, and a later one still
                    matches.
                  </p>
                ) : (
                  found.map((c) => (
                    <label
                      key={c.id}
                      className="flex min-h-11 cursor-pointer items-start gap-3 rounded-xl border border-border p-3 has-checked:border-primary has-checked:bg-primary/5"
                    >
                      <input
                        type="radio"
                        name={`alert-${line.id}`}
                        value={c.id}
                        checked={picked === c.id}
                        onChange={() => setPicked(c.id)}
                        className="mt-1 size-4 accent-current"
                      />
                      <span className="min-w-0 flex-1 text-sm">
                        <span className="flex items-baseline justify-between gap-2">
                          <span className="min-w-0 truncate font-medium">
                            {c.counterparty ?? c.description}
                          </span>
                          <b className="shrink-0 tabular-nums">
                            {formatMoney(c.amount)}
                          </b>
                        </span>
                        <span className="block text-xs text-muted-foreground">
                          {c.occurredAt.replace("T", " ")}
                          {c.reference ? ` · Ref ${c.reference}` : ""}
                          {c.difference !== 0
                            ? ` · ${c.difference > 0 ? "+" : "-"}${formatMoney(Math.abs(c.difference))}`
                            : " · exact"}
                          {c.ignored ? " · ignored import" : ""}
                        </span>
                      </span>
                    </label>
                  ))
                )}
              </fieldset>
              <DialogFooter>
                <Button
                  type="button"
                  size="sm"
                  disabled={!picked || pending}
                  className="h-11 w-full gap-1.5 text-xs sm:w-auto"
                  onClick={() =>
                    startTransition(async () => {
                      const result = await linkBankAlert(line.id, picked);
                      if (result.ok) {
                        toast.add({
                          type: "success",
                          title: `${line.name} matched to the bank alert`,
                        });
                        setOpen(false);
                      } else {
                        setError(result.error);
                      }
                    })
                  }
                >
                  {pending ? (
                    <LoaderCircle className="size-3.5 animate-spin" />
                  ) : null}
                  Link this alert
                </Button>
              </DialogFooter>
            </>
          ) : (
            <SettlementBrowser
              mode={mode}
              setMode={setMode}
              line={line}
              pending={pending}
              startTransition={startTransition}
              close={() => setOpen(false)}
            />
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

/** Picks which imported alert a tick means, or records a new payment. */
export function MatchPicker({
  open,
  name,
  candidates,
  onChoose,
  onClose,
}: {
  open: boolean;
  name: string;
  candidates: {
    id: string;
    description: string;
    reference: string | null;
    occurredAt: string;
  }[];
  onChoose: (choice: {
    transactionId?: string;
    recordNew?: boolean;
  }) => Promise<void>;
  onClose: () => void;
}) {
  const [picked, setPicked] = useState<string>("");
  const [pending, startTransition] = useTransition();
  return (
    <Dialog open={open} onOpenChange={(next) => !next && !pending && onClose()}>
      <DialogContent className="rounded-2xl shadow-lift sm:max-w-md">
        <DialogHeader className="pr-8">
          <DialogTitle className="text-lg">Choose the bank alert</DialogTitle>
          <DialogDescription>
            More than one imported payment could be {name}. Pick the one that is
            it.
          </DialogDescription>
        </DialogHeader>
        <fieldset className="grid gap-2" disabled={pending}>
          <legend className="sr-only">Bank alerts that fit {name}</legend>
          {candidates.map((c) => (
            <label
              key={c.id}
              className="flex min-h-11 cursor-pointer items-start gap-3 rounded-xl border border-border p-3 has-checked:border-primary has-checked:bg-primary/5"
            >
              <input
                type="radio"
                name="alert"
                value={c.id}
                checked={picked === c.id}
                onChange={() => setPicked(c.id)}
                className="mt-1 size-4 accent-current"
              />
              <span className="min-w-0 text-sm">
                <span className="block font-medium">{c.description}</span>
                <span className="block text-xs text-muted-foreground">
                  {c.occurredAt.replace("T", " ")}
                  {c.reference ? ` · Ref ${c.reference}` : ""}
                </span>
              </span>
            </label>
          ))}
          <label className="flex min-h-11 cursor-pointer items-center gap-3 rounded-xl border border-dashed border-border p-3 has-checked:border-primary has-checked:bg-primary/5">
            <input
              type="radio"
              name="alert"
              value="new"
              checked={picked === "new"}
              onChange={() => setPicked("new")}
              className="size-4 accent-current"
            />
            <span className="text-sm">None of these: record a new payment</span>
          </label>
        </fieldset>
        <DialogFooter>
          <Button
            type="button"
            size="sm"
            disabled={!picked || pending}
            className="h-11 w-full gap-1.5 text-xs sm:h-8 sm:w-auto"
            onClick={() =>
              startTransition(async () => {
                await onChoose(
                  picked === "new"
                    ? { recordNew: true }
                    : { transactionId: picked },
                );
              })
            }
          >
            {pending ? (
              <LoaderCircle className="size-3.5 animate-spin" />
            ) : null}
            Use this
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * "Mark sent" for family money: link the later debits from the account the
 * money waited in (one or several: ATM cash, UPI to family), or none.
 */
export function SendSheet({
  line,
  onClose,
}: {
  line: LineView | null;
  onClose: () => void;
}) {
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const send = line?.send ?? null;
  const linked = line
    ? [...chosen].reduce(
        (sum, id) =>
          sum + (send?.candidates.find((c) => c.id === id)?.amount ?? 0),
        0,
      )
    : 0;
  return (
    <Dialog
      open={line !== null}
      onOpenChange={(open) => {
        if (open || pending) return;
        setChosen(new Set());
        setError(null);
        onClose();
      }}
    >
      <DialogContent className="max-h-[92dvh] overflow-y-auto rounded-2xl shadow-lift sm:max-w-md">
        {line && send ? (
          <div className="grid gap-4">
            <DialogHeader className="pr-8">
              <DialogTitle className="text-lg">
                Mark {line.name} sent
              </DialogTitle>
              <DialogDescription>
                {formatMoney(line.amount ?? 0)} was set aside ({send.route}).
                Link the debits that sent it, or mark it sent without.
              </DialogDescription>
            </DialogHeader>
            {send.candidates.length > 0 ? (
              <fieldset className="grid gap-2" disabled={pending}>
                <legend className="mb-1 text-xs font-semibold">
                  Debits from the account it waited in
                </legend>
                {send.candidates.map((c) => (
                  <label
                    key={c.id}
                    className="flex min-h-11 cursor-pointer items-center gap-3 rounded-xl border border-border p-3 has-checked:border-primary has-checked:bg-primary/5"
                  >
                    <input
                      type="checkbox"
                      checked={chosen.has(c.id)}
                      onChange={(e) =>
                        setChosen((now) => {
                          const next = new Set(now);
                          if (e.target.checked) next.add(c.id);
                          else next.delete(c.id);
                          return next;
                        })
                      }
                      className="size-4 accent-current"
                    />
                    <span className="min-w-0 flex-1 text-sm">
                      <span className="block truncate font-medium">
                        {c.label}
                      </span>
                      <span className="block text-xs text-muted-foreground">
                        {c.atLabel}
                      </span>
                    </span>
                    <span className="text-sm font-semibold tabular-nums">
                      {formatMoney(c.amount)}
                    </span>
                  </label>
                ))}
                {chosen.size > 0 ? (
                  <p className="text-xs text-muted-foreground tabular-nums">
                    {formatMoney(linked)} of {formatMoney(line.amount ?? 0)}{" "}
                    linked
                  </p>
                ) : null}
              </fieldset>
            ) : (
              <p className="text-sm text-pretty text-muted-foreground">
                No debits from that account since it was set aside. Mark it sent
                now; nothing is recorded or moved.
              </p>
            )}
            {error ? (
              <p role="alert" className="text-xs font-medium text-destructive">
                {error}
              </p>
            ) : null}
            <DialogFooter>
              <Button
                type="button"
                size="sm"
                disabled={pending}
                className={cn("h-11 w-full gap-1.5 text-xs sm:h-8 sm:w-auto")}
                onClick={() =>
                  startTransition(async () => {
                    const result = await markSettlementItemSent(line.id, [
                      ...chosen,
                    ]);
                    if (!result.ok) return setError(result.error);
                    toast.add({
                      type: "success",
                      title: `${line.name} marked sent`,
                    });
                    setChosen(new Set());
                    onClose();
                  })
                }
              >
                {pending ? (
                  <LoaderCircle className="size-3.5 animate-spin" />
                ) : null}
                {chosen.size > 0
                  ? `Mark sent (${chosen.size} linked)`
                  : "Mark sent"}
              </Button>
            </DialogFooter>
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

/** Takes a sent line back to set aside. */
export function unmarkSent(line: LineView) {
  return unmarkSettlementItemSent(line.id);
}
