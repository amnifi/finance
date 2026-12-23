"use client";

import {
  CalendarClock,
  CalendarPlus,
  Pencil,
  PiggyBank,
  Sparkles,
} from "lucide-react";
import { useId, useState, useTransition } from "react";
import { AnimatedButton } from "@/components/motiq/animated-button";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import { amountInputValue, isLiability } from "@/lib/finance/model";
import { summarizeCycle } from "../insight-actions";
import {
  startSettlement,
  sweepUnspent,
  updateCycle,
} from "../settlement-actions";
import type { AccountChoice } from "./account-select";
import {
  AccountField,
  FormDialog,
  SelectField,
  TextField,
} from "./form-dialog";
import { IconButton } from "./icon-button";

/**
 * What a cycle is defined by: when it starts and, optionally, ends (both
 * date and time, in India's time), and the month it is named for.
 */
function CycleFields({
  month,
  periodStart,
  periodEnd,
  hint,
}: {
  month: string;
  /** `YYYY-MM-DDTHH:mm`. */
  periodStart: string;
  periodEnd?: string | null;
  hint?: string;
}) {
  const id = useId();
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2">
        <TextField
          id={`${id}-start`}
          name="periodStart"
          type="datetime-local"
          label="Starts"
          defaultValue={periodStart}
          required
          hint={hint}
        />
        <TextField
          id={`${id}-end`}
          name="periodEnd"
          type="datetime-local"
          label="Ends (optional)"
          defaultValue={periodEnd ?? ""}
          hint="Leave blank to run until the next cycle starts."
        />
      </div>
      <TextField
        id={`${id}-month`}
        name="month"
        type="month"
        label="Named for"
        defaultValue={month}
        required
        hint="The month the salary arrived in."
      />
    </>
  );
}

const read = (formData: FormData, key: string) =>
  String(formData.get(key) ?? "");

/**
 * Starts a cycle on the day the salary arrived. The day defaults to the
 * salary credit when one was found, else to today or the expected payday.
 */
export function StartCycleButton({
  month,
  periodStart,
  salaryTransactionId,
  label,
  templates = [],
  size = "sm",
  emphasis = "default",
}: {
  month: string;
  periodStart: string;
  salaryTransactionId?: string | null;
  label: string;
  templates?: { id: string; name: string }[];
  size?: "sm" | "default";
  /** "postbox" paints it the page's single red call to action. */
  emphasis?: "default" | "postbox" | "launch" | "link";
}) {
  const id = useId();
  return (
    <FormDialog
      icon={CalendarPlus}
      title="Start a cycle"
      description="A cycle runs from the moment you settle on salary day until the next one starts. Your recurring bills and last cycle’s budget are copied in, unless you start from a template."
      submitLabel="Start cycle"
      successMessage="Cycle started"
      action={(formData) =>
        startSettlement({
          month: read(formData, "month"),
          periodStart: read(formData, "periodStart"),
          periodEnd: read(formData, "periodEnd"),
          salaryTransactionId,
          templateId: read(formData, "templateId") || null,
        })
      }
      trigger={
        emphasis === "link" ? (
          <button
            type="button"
            className="min-h-11 text-[12.5px] font-semibold text-muted-foreground underline underline-offset-4 outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/40"
          >
            {label}
          </button>
        ) : emphasis === "launch" ? (
          <button
            type="button"
            className="h-11 w-full rounded-[11px] bg-postbox px-6 text-sm font-bold text-postbox-foreground shadow-[0_6px_16px_-6px_rgb(99_91_255/0.55)] outline-none hover:bg-postbox/90 focus-visible:ring-3 focus-visible:ring-ring/40 sm:w-auto"
          >
            {label}
          </button>
        ) : (
          <Button
            size={size}
            variant={emphasis === "postbox" ? "accent" : "default"}
            className="h-11 gap-1.5 text-xs sm:h-9"
          >
            <CalendarPlus className="size-3.5" />
            {label}
          </Button>
        )
      }
    >
      <CycleFields
        month={month}
        periodStart={periodStart}
        hint={
          salaryTransactionId
            ? "When your salary was credited. Set it to when you settled."
            : "When you settled on salary day. Spending before this stays in the last cycle."
        }
      />
      {templates.length > 0 ? (
        <SelectField
          id={`${id}-template`}
          name="templateId"
          label="Start from"
          defaultValue=""
        >
          <option value="">Recurring bills and last budget</option>
          {templates.map((template) => (
            <option key={template.id} value={template.id}>
              {template.name}
            </option>
          ))}
        </SelectField>
      ) : null}
    </FormDialog>
  );
}

export function EditCycleButton({
  id,
  month,
  periodStart,
  periodEnd,
  trigger,
}: {
  id: string;
  month: string;
  periodStart: string;
  periodEnd: string | null;
  /** Replaces the pencil, such as a menu item. */
  trigger?: React.ReactElement;
}) {
  return (
    <FormDialog
      icon={CalendarClock}
      title="Edit this cycle"
      description="The cycles either side move with it: the one before ends where this starts, and the one after starts where this ends."
      submitLabel="Save cycle"
      successMessage="Cycle saved"
      action={(formData) =>
        updateCycle({
          id,
          month: read(formData, "month"),
          periodStart: read(formData, "periodStart"),
          periodEnd: read(formData, "periodEnd"),
        })
      }
      trigger={
        trigger ?? (
          <IconButton label="Edit the cycle’s start and end">
            <Pencil />
          </IconButton>
        )
      }
    >
      <CycleFields
        month={month}
        periodStart={periodStart}
        periodEnd={periodEnd}
      />
    </FormDialog>
  );
}

/**
 * Moves what the budget left unspent into savings as a transfer, so it is
 * kept instead of quietly becoming next month's spending.
 */
export function SweepUnspentButton({
  settlementId,
  amount,
  accounts,
}: {
  settlementId: string;
  amount: number;
  accounts: AccountChoice[];
}) {
  const id = useId();
  const held = accounts.filter((a) => !isLiability(a.type));
  const [from, setFrom] = useState(held[0]?.id ?? "");
  return (
    <FormDialog
      icon={PiggyBank}
      tone="emerald"
      title="Move the unspent budget to savings"
      description="Records a transfer between your accounts. Nothing is spent."
      submitLabel="Move to savings"
      successMessage="Moved to savings"
      action={(formData) =>
        sweepUnspent({
          settlementId,
          fromAccountId: String(formData.get("fromAccountId") ?? ""),
          toAccountId: String(formData.get("toAccountId") ?? ""),
          amount: String(formData.get("amount") ?? ""),
        })
      }
      trigger={
        <Button
          size="sm"
          variant="outline"
          className="gap-1.5 text-xs"
          disabled={held.length < 2}
        >
          <PiggyBank />
          Move to savings
        </Button>
      }
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <AccountField
          id={`${id}-from`}
          name="fromAccountId"
          label="From"
          value={from}
          onValueChange={setFrom}
          required
          accounts={held}
        />
        <AccountField
          id={`${id}-to`}
          name="toAccountId"
          label="To savings"
          defaultValue=""
          required
          accounts={held.filter((a) => a.id !== from)}
          extra={[{ value: "", label: "Choose" }]}
        />
      </div>
      <TextField
        id={`${id}-amount`}
        name="amount"
        label="Amount (₹)"
        inputMode="decimal"
        defaultValue={amountInputValue(amount)}
        required
      />
    </FormDialog>
  );
}

/** Asks the configured AI model for a short read of the cycle. */
export function AiSummary({ settlementId }: { settlementId: string }) {
  const [pending, startTransition] = useTransition();
  const [text, setText] = useState<string | null>(null);
  return (
    <div aria-live="polite" className="space-y-2">
      <AnimatedButton
        variant="outline"
        loading={pending}
        className="h-11 gap-1.5 rounded-md px-3 text-xs sm:h-9"
        onClick={() =>
          startTransition(async () => {
            const result = await summarizeCycle(settlementId);
            if (result.ok) setText(result.data.summary);
            else toast.add({ type: "error", title: result.error });
          })
        }
      >
        {pending ? null : <Sparkles className="size-3.5" />}
        {pending
          ? "Reading the cycle…"
          : text
            ? "Summarise again"
            : "Summarise with AI"}
      </AnimatedButton>
      {text ? (
        <div className="rounded-xl border border-primary/20 bg-primary/[0.04] p-3 text-sm whitespace-pre-line">
          {text}
        </div>
      ) : null}
    </div>
  );
}
