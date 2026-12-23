"use client";

import { LoaderCircle, Users } from "lucide-react";
import { createContext, useContext, useState, useTransition } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { toast } from "@/components/ui/toast";
import type { FamilyScope } from "@/lib/finance/family-scope";
import {
  effectiveScope,
  type isOrdinarySpending,
  NOT_IN_FAMILY_MESSAGE,
  type ScopeChoice,
} from "@/lib/finance/scope";
import { cn } from "@/lib/utils";
import {
  applyTransactionScope,
  previewTransactionScope,
  type ScopePreview,
} from "../scope-actions";
import { BulkButton } from "./selection-bar";

type Kind = Parameters<typeof isOrdinarySpending>[0];

/** Whether confirming this row would have to ask Personal or Family. */
export function needsScopeChoice(
  family: FamilyScope | null,
  row: Kind & { accountId: string | null },
): boolean {
  return (
    effectiveScope({
      accountDefault: row.accountId
        ? (family?.accountDefaults[row.accountId] ?? null)
        : null,
      familyDefault: family?.familyDefault ?? "ask",
      familyId: family?.familyId ?? null,
      row,
    }).kind === "needs_choice"
  );
}

/** The small "Family" mark on a shared row. */
export function ScopeBadge({ className }: { className?: string }) {
  return (
    <Badge
      variant="secondary"
      className={cn("h-5 gap-1 px-1.5 text-[11px]", className)}
    >
      <Users aria-hidden="true" />
      Family
    </Badge>
  );
}

/**
 * Personal or Family, as a segmented control. `value` is what shows selected
 * (null when the person has to choose); it is disabled with `reason` when
 * the row can only be Personal. It sends nothing itself: the form carries
 * the choice.
 */
export function ScopeToggle({
  value,
  onChange,
  family,
  reason,
  label = "Who can see it",
}: {
  value: ScopeChoice | null;
  onChange: (value: ScopeChoice) => void;
  family: FamilyScope | null;
  /** Why the choice is locked to Personal, when it is. */
  reason?: string | null;
  label?: string;
}) {
  const locked = Boolean(reason) || !family;
  const shown = locked ? "personal" : value;
  return (
    <fieldset className="min-w-0 space-y-1.5" disabled={locked}>
      <legend className="mb-1.5 text-xs font-semibold">{label}</legend>
      <div className="grid auto-cols-fr grid-flow-col gap-1 rounded-xl bg-muted p-1">
        {(["personal", "family"] as const).map((option) => (
          <label
            key={option}
            className={cn(
              "flex h-11 cursor-pointer items-center justify-center truncate rounded-lg px-2 text-xs font-medium text-muted-foreground transition-colors has-checked:bg-background has-checked:text-foreground has-checked:shadow-soft has-focus-visible:ring-2 has-focus-visible:ring-ring sm:h-9",
              locked && "cursor-not-allowed opacity-60",
            )}
          >
            <input
              type="radio"
              value={option}
              checked={shown === option}
              onChange={() => onChange(option)}
              className="sr-only"
            />
            {option === "personal" ? "Personal" : "Family"}
          </label>
        ))}
      </div>
      <p
        className={cn(
          "text-xs text-muted-foreground",
          !locked && value === null && "font-medium text-warning",
        )}
      >
        {!family
          ? NOT_IN_FAMILY_MESSAGE
          : reason
            ? reason
            : value === null
              ? "Choose one to continue."
              : value === "family"
                ? `Shared with ${family.familyName} (${family.memberCount} people).`
                : "Only you can see it."}
      </p>
    </fieldset>
  );
}

/**
 * "Mark Family" / "Mark Personal" for the ticked rows: shows what would
 * change and who would see it, and only applies after that is confirmed.
 */
export function ScopeBulkButton({
  ids,
  target,
  family,
  disabled,
}: {
  ids: string[];
  target: ScopeChoice;
  family: FamilyScope | null;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<ScopePreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [looking, startLook] = useTransition();
  const [applying, startApply] = useTransition();

  function look() {
    setError(null);
    setPreview(null);
    setOpen(true);
    startLook(async () => {
      const result = await previewTransactionScope(ids, target);
      if (result.ok) setPreview(result.data);
      else setError(result.error);
    });
  }

  function apply() {
    startApply(async () => {
      const result = await applyTransactionScope(
        ids,
        target,
        preview?.familyId ?? null,
      );
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setOpen(false);
      const changed = preview?.willChange ?? 0;
      toast.add({
        type: "success",
        title: `${changed} ${changed === 1 ? "transaction" : "transactions"} marked ${target === "family" ? "Family" : "Personal"}`,
      });
    });
  }

  if (!family) return null;
  const word = target === "family" ? "Family" : "Personal";
  const skipped = preview
    ? [
        preview.notSpending > 0 && `${preview.notSpending} not spending`,
        preview.notConfirmed > 0 && `${preview.notConfirmed} not confirmed`,
        preview.already > 0 && `${preview.already} already ${word}`,
        preview.missing > 0 && `${preview.missing} no longer here`,
      ].filter(Boolean)
    : [];

  return (
    <>
      <BulkButton
        icon={Users}
        label={`Mark ${word}`}
        pending={looking}
        disabled={disabled}
        title={
          target === "family"
            ? `Share confirmed spending with ${family.familyName}`
            : "Make confirmed spending private again"
        }
        onClick={look}
      />
      <Dialog open={open} onOpenChange={(next) => !applying && setOpen(next)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Mark as {word}?</DialogTitle>
            <DialogDescription>
              Only who can see these changes. No balance moves.
            </DialogDescription>
          </DialogHeader>
          {looking ? (
            <p className="flex items-center gap-2 text-xs text-muted-foreground">
              <LoaderCircle className="size-3.5 animate-spin" />
              Checking…
            </p>
          ) : null}
          {preview ? (
            <div className="space-y-2 text-xs">
              <p className="text-sm font-semibold">
                {preview.willChange}{" "}
                {preview.willChange === 1 ? "transaction" : "transactions"} will
                change
              </p>
              {skipped.length > 0 ? (
                <p className="text-muted-foreground">
                  Left as they are: {skipped.join(", ")}.
                </p>
              ) : null}
              <p className="text-muted-foreground">
                {preview.audience
                  ? `They will be visible to everyone in ${preview.audience.familyName} (${preview.audience.memberCount} people), while you stay a member.`
                  : "They will be visible only to you."}
              </p>
            </div>
          ) : null}
          {error ? (
            <p role="alert" className="text-xs font-medium text-destructive">
              {error}
            </p>
          ) : null}
          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={applying}
              onClick={() => setOpen(false)}
              className="text-xs"
            >
              Cancel
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={
                applying || looking || !preview || preview.willChange === 0
              }
              onClick={apply}
              className="gap-1.5 text-xs"
            >
              {applying ? (
                <LoaderCircle className="size-3.5 animate-spin" />
              ) : null}
              Mark {word}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/**
 * The sheet's answer to "Personal or Family?" for spending it has to ask
 * about, shared with the Confirm buttons deep in its rows.
 */
export const ConfirmScope = createContext<{
  answer: ScopeChoice | null;
  setAnswer: (answer: ScopeChoice) => void;
  /** Whether confirming this saved transaction would have to ask. */
  asks: (transactionId: string) => boolean;
}>({ answer: null, setAnswer: () => {}, asks: () => false });

export function useConfirmScope() {
  return useContext(ConfirmScope);
}

/** The one place the sheet asks, above the grid, while something needs it. */
export function ConfirmScopeBar({
  family,
  answer,
  onChange,
  waiting,
}: {
  family: FamilyScope;
  answer: ScopeChoice | null;
  onChange: (value: ScopeChoice) => void;
  /** How many rows are waiting on the answer. */
  waiting: number;
}) {
  return (
    <div className="surface space-y-1 rounded-2xl p-3">
      <ScopeToggle
        value={answer}
        onChange={onChange}
        family={family}
        label="Confirm or save new spending as"
      />
      <p className="text-xs text-muted-foreground">
        {waiting > 0
          ? `${waiting} ${waiting === 1 ? "row needs" : "rows need"} an answer before confirming. `
          : ""}
        Accounts with their own default keep it. Change what happens by default
        in each account&apos;s Family sharing.
      </p>
    </div>
  );
}
