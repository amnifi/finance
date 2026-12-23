"use client";

import {
  ArrowLeftRight,
  CreditCard,
  Pencil,
  Plus,
  Repeat,
  Trash2,
  Wallet,
} from "lucide-react";
import { useId, useState } from "react";
import { StatusPill } from "@/components/brand/primitives";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import type {
  FinanceCategory,
  FinanceRecurringBill,
  FinanceSettlementItem,
  FinanceTransactionType,
} from "@/lib/db/schema/finance";
import type { AccountChoice } from "@/lib/finance/batch";
import {
  amountInputValue,
  formatMoney,
  isLiability,
} from "@/lib/finance/model";
import { deleteRecurringBill, saveRecurringBill } from "../settlement-actions";
import {
  AccountField,
  CategoryField,
  FormDialog,
  SegmentedField,
  TextField,
} from "./form-dialog";
import { IconButton } from "./icon-button";
import { SwitchField } from "./settlement-sheets";

export type SettlementLookups = {
  accounts: AccountChoice[];
  categories: Pick<FinanceCategory, "id" | "parentId" | "kind" | "name">[];
};

/** What each type is called on this page, where every line is a payment. */
const PLAN_TYPE_LABEL: Record<FinanceTransactionType, string> = {
  transaction: "Payment",
  bill_settlement: "Card bill",
  transfer: "Transfer",
};
const PLAN_TYPES = Object.keys(PLAN_TYPE_LABEL) as FinanceTransactionType[];

type PlanLike = Pick<
  FinanceSettlementItem,
  "type" | "accountId" | "targetAccountId" | "categoryId"
>;

/** "HDFC → ICICI card" or "HDFC · Rent", the line under an item's name. */
function planDetail(plan: PlanLike, lookups: SettlementLookups): string {
  const name = (id: string | null) =>
    lookups.accounts.find((a) => a.id === id)?.name;
  const from = name(plan.accountId) ?? "No account";
  if (plan.type !== "transaction") {
    return `${from} → ${name(plan.targetAccountId) ?? "?"}`;
  }
  const category = lookups.categories.find((c) => c.id === plan.categoryId);
  return category ? `${from} · ${category.name}` : from;
}

function PlanIcon({ type }: { type: FinanceTransactionType }) {
  const Icon =
    type === "bill_settlement"
      ? CreditCard
      : type === "transfer"
        ? ArrowLeftRight
        : Wallet;
  return <Icon aria-hidden="true" className="size-3.5 shrink-0" />;
}

/**
 * The recurring bills' columns: mark, name, kind, route, amount, status,
 * actions.
 * Below `lg` a row collapses to mark, name, amount and actions.
 */
const SHEET_GRID = {
  "--sheet-cols":
    "2.75rem minmax(9rem,2fr) 6.5rem minmax(9rem,2fr) 8rem 7rem 4.5rem",
} as React.CSSProperties;

const SHEET_ROW =
  "grid grid-cols-[auto_minmax(0,1fr)_auto_auto] items-center gap-x-2 px-2 py-2 sm:gap-x-3 sm:px-3 lg:grid-cols-(--sheet-cols) lg:py-1.5";

function SheetHeader() {
  return (
    <div
      aria-hidden="true"
      style={SHEET_GRID}
      className="hidden gap-x-3 border-b border-border bg-muted/40 px-3 py-2 text-xs font-semibold text-muted-foreground lg:grid lg:grid-cols-(--sheet-cols)"
    >
      <span />
      <span>Name</span>
      <span>Kind</span>
      <span>From → to</span>
      <span className="text-right">Amount</span>
      <span>Status</span>
      <span />
    </div>
  );
}

function KindCell({ type }: { type: FinanceTransactionType }) {
  return (
    <span className="hidden items-center gap-1.5 text-xs text-muted-foreground lg:flex">
      <PlanIcon type={type} />
      {PLAN_TYPE_LABEL[type]}
    </span>
  );
}

function SheetEmpty({ children }: { children: React.ReactNode }) {
  return (
    <p className="text-pretty px-4 py-8 text-center text-sm text-muted-foreground">
      {children}
    </p>
  );
}

/**
 * The fields a settlement item and a recurring bill share: what kind of
 * payment it is, where it comes from and goes to, and the usual amount.
 */
function PlanFields({
  plan,
  lookups,
  disabled,
  amountHint,
  familyMoney,
}: {
  plan?: PlanLike & { name: string; amount: number | null };
  lookups: SettlementLookups;
  /** Offer the family-money switch, with its current value. */
  familyMoney?: { on: boolean };
  /** A paid item keeps its money fields; they are its transaction's now. */
  disabled?: boolean;
  amountHint?: string;
}) {
  const id = useId();
  const [type, setType] = useState<FinanceTransactionType>(
    plan?.type ?? "transaction",
  );
  const [account, setAccount] = useState(plan?.accountId ?? "");
  const [family, setFamily] = useState(familyMoney?.on ?? false);
  const held = lookups.accounts.filter((a) => !isLiability(a.type));
  const cards = lookups.accounts.filter((a) => a.type === "credit_card");
  const sources = type === "transaction" ? lookups.accounts : held;
  // A transfer can also pay a loan down.
  const targets =
    type === "bill_settlement"
      ? cards
      : lookups.accounts.filter(
          (a) => a.type !== "credit_card" && a.id !== account,
        );

  return (
    <>
      <TextField
        id={`${id}-name`}
        name="name"
        label="Name"
        placeholder={
          type === "bill_settlement"
            ? "HDFC card…"
            : type === "transfer"
              ? "Move to SBI…"
              : "House rent…"
        }
        defaultValue={plan?.name}
        maxLength={80}
        required
      />
      {disabled ? (
        // A disabled fieldset's fields don't submit; these carry the values
        // unchanged, so the server sees nothing about the payment move.
        <>
          <input type="hidden" name="type" value={type} />
          <input type="hidden" name="accountId" value={account} />
          <input
            type="hidden"
            name="targetAccountId"
            value={plan?.targetAccountId ?? ""}
          />
          <input
            type="hidden"
            name="categoryId"
            value={plan?.categoryId ?? ""}
          />
          <input
            type="hidden"
            name="amount"
            value={amountInputValue(plan?.amount)}
          />
        </>
      ) : null}
      <fieldset disabled={disabled} className="grid gap-4 disabled:opacity-60">
        <SegmentedField
          name="type"
          label="Kind"
          value={type}
          onChange={setType}
          options={PLAN_TYPES.map((value) => ({
            value,
            label: PLAN_TYPE_LABEL[value],
          }))}
        />
        <div className="grid grid-cols-2 gap-3">
          <AccountField
            id={`${id}-account`}
            name="accountId"
            label="Paid from"
            value={account}
            onValueChange={setAccount}
            required
            accounts={sources}
            extra={[{ value: "", label: "Choose" }]}
          />
          {type === "transaction" ? (
            <CategoryField
              key="category"
              id={`${id}-category`}
              name="categoryId"
              label="Category"
              defaultValue={plan?.categoryId ?? ""}
              categories={lookups.categories}
              kinds={["expense", "income"]}
              extra={[{ value: "", label: "Uncategorised" }]}
            />
          ) : (
            <AccountField
              key={type}
              id={`${id}-target`}
              name="targetAccountId"
              label={type === "bill_settlement" ? "Card" : "To"}
              defaultValue={
                plan?.type === type ? (plan?.targetAccountId ?? "") : ""
              }
              hint={
                type === "bill_settlement" && cards.length === 0
                  ? "Add a credit card first."
                  : undefined
              }
              required
              accounts={targets}
              extra={[{ value: "", label: "Choose" }]}
            />
          )}
        </div>
        <TextField
          id={`${id}-amount`}
          name="amount"
          label="Amount (₹)"
          placeholder="Leave blank if it varies…"
          inputMode="decimal"
          defaultValue={amountInputValue(plan?.amount)}
          hint={amountHint}
        />
        {familyMoney && type === "transfer" ? (
          <SwitchField
            name="sendLaterSwitch"
            label="Family money"
            hint="Each month it is set aside, then marked sent when it goes out."
            checked={family}
            onChange={setFamily}
          />
        ) : null}
        {familyMoney ? (
          <input
            type="hidden"
            name="sendLater"
            value={family && type === "transfer" ? "on" : "off"}
          />
        ) : null}
      </fieldset>
    </>
  );
}

export function RecurringBillDialog({
  trigger,
  bill,
  lookups,
}: {
  trigger: React.ReactElement;
  bill?: FinanceRecurringBill;
  lookups: SettlementLookups;
}) {
  return (
    <FormDialog
      trigger={trigger}
      icon={Repeat}
      title={bill ? `Edit ${bill.name}` : "Add a recurring bill"}
      description="Added to each new month. Changing it here leaves months already started as they are."
      submitLabel={bill ? "Save" : "Add"}
      successMessage={bill ? "Recurring bill saved" : "Recurring bill added"}
      action={saveRecurringBill}
    >
      {bill ? <input type="hidden" name="id" value={bill.id} /> : null}
      <PlanFields
        plan={bill}
        lookups={lookups}
        familyMoney={{ on: bill?.sendLater ?? false }}
        amountHint="Blank means it changes. A card bill then starts at what the card owes."
      />
    </FormDialog>
  );
}

/** The recurring bills on the same columns as the month's sheets. */
export function RecurringBillsList({
  bills,
  lookups,
}: {
  bills: FinanceRecurringBill[];
  lookups: SettlementLookups;
}) {
  if (bills.length === 0) {
    return (
      <SheetEmpty>
        None yet. Rent, EMIs and card bills go here, so each month starts with
        them.
      </SheetEmpty>
    );
  }
  return (
    <div>
      <SheetHeader />
      <ul className="divide-y divide-border">
        {bills.map((bill) => {
          const detail = planDetail(bill, lookups);
          return (
            <li key={bill.id} style={SHEET_GRID} className={SHEET_ROW}>
              <span className="inline-flex size-11 items-center justify-center text-muted-foreground lg:size-9">
                <Repeat aria-hidden="true" className="size-4" />
              </span>
              <div className="min-w-0">
                <p className="truncate text-sm font-medium">{bill.name}</p>
                <p className="flex items-center gap-1 truncate text-xs text-muted-foreground lg:hidden">
                  <PlanIcon type={bill.type} />
                  <span className="truncate">{detail}</span>
                </p>
              </div>
              <KindCell type={bill.type} />
              <span
                title={detail}
                className="hidden truncate text-xs text-muted-foreground lg:block"
              >
                {detail}
              </span>
              <span className="text-right text-sm tabular-nums lg:pr-2.5">
                {bill.amount ? (
                  formatMoney(bill.amount)
                ) : (
                  <StatusPill tone="slate">Varies</StatusPill>
                )}
              </span>
              <span className="hidden text-xs text-muted-foreground lg:block">
                Every month
              </span>
              <div className="flex items-center justify-end">
                <RecurringBillDialog
                  bill={bill}
                  lookups={lookups}
                  trigger={
                    <IconButton label={`Edit ${bill.name}`}>
                      <Pencil />
                    </IconButton>
                  }
                />
                <ConfirmDialog
                  tone="destructive"
                  title={`Stop repeating ${bill.name}?`}
                  description="Months already started keep it. New months won't include it."
                  confirmLabel="Delete"
                  successMessage="Recurring bill deleted"
                  action={() => deleteRecurringBill(bill.id)}
                  trigger={
                    <IconButton label={`Delete ${bill.name}`} destructive>
                      <Trash2 />
                    </IconButton>
                  }
                />
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function RecurringBillAddButton({
  lookups,
}: {
  lookups: SettlementLookups;
}) {
  return (
    <RecurringBillDialog
      lookups={lookups}
      trigger={
        <Button variant="outline" size="sm" className="gap-1.5 text-xs">
          <Plus className="size-3.5" />
          Add recurring
        </Button>
      }
    />
  );
}
