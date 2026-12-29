"use client";

import Link from "next/link";
import { useId, useState } from "react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { formatDayWithYear, formatMoney } from "@/lib/finance/model";
import {
  asFixLine,
  type FixAction,
  isFixLine,
  planFix,
} from "@/lib/finance/statement-fix";
import { copiesOf, type Option } from "@/lib/finance/statement-leftovers";
import type {
  BooksOnlyEntry,
  StatementDetail,
  StatementLineView,
  StatementTransaction,
} from "@/lib/finance/statement-queries";
import { fixStatementEntry } from "../automation/statement-actions";
import { AiReason, Entry, Fold, Refusal, useAction } from "./statement-parts";
import {
  changeText,
  compareText,
  correctMove,
  deleteMove,
  effectText,
  entryHref,
  sidedAmount,
} from "./statement-view";

const DONE: Record<FixAction, string> = {
  link: "Matched to the bank’s lines",
  split: "Entry split",
  correct: "Entry corrected",
};

const named = (tx: StatementTransaction) =>
  `${tx.description}, ${sidedAmount(tx.amount, tx.direction, tx.currency)}`;

/** An entry the statement lacks, and every way to put it right. */
export function BooksOnlyRow({
  entry,
  statement,
  pick,
  onSettled,
}: {
  entry: BooksOnlyEntry;
  statement: StatementDetail;
  /** What the AI thinks it is, where no rule could say. */
  pick: { option: Option; reason: string } | undefined;
  /** Runs once the entry has left the list, so focus can be placed. */
  onSettled: () => void;
}) {
  const { id: statementId, lines } = statement;
  const { pending, error, run } = useAction();
  const [choosing, setChoosing] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const listId = useId();
  const usable = lines.filter((line) => isFixLine(asFixLine(line)));
  const { suggestion, fuelPair } = entry;
  const fuelLine =
    fuelPair && lines.find((line) => line.id === fuelPair.lineId);
  const [duplicate] = copiesOf(entry, lines);
  const fitting = suggestion
    ? lines.filter((line) => suggestion.lineIds.includes(line.id))
    : pick?.option.kind === "lines"
      ? pick.option.lines
      : [];

  const fix = (action: FixAction, lineIds: string[]) =>
    run(
      () =>
        fixStatementEntry({
          statementId,
          transactionId: entry.id,
          action,
          lineIds,
        }),
      DONE[action],
      (ok) => ok && onSettled(),
    );
  const buttons = (chosen: StatementLineView[]) => (
    <FixButtons
      entry={entry}
      statement={statement}
      chosen={chosen}
      disabled={pending}
      onFix={(action) =>
        fix(
          action,
          chosen.map((line) => line.id),
        )
      }
    />
  );
  // Lines may have been taken since they were ticked.
  const chosen = usable.filter((line) => picked.includes(line.id));

  return (
    <li
      id={fuelPair ? `fuel-${fuelPair.lineId}` : undefined}
      className="scroll-mt-24 space-y-3 px-4 py-3"
    >
      <Entry
        text={entry.description}
        day={entry.day}
        amount={sidedAmount(entry.amount, entry.direction, entry.currency)}
        detail={[
          entry.accountName,
          entry.mayBeNext && "May be on the next statement",
        ]}
      />

      {fuelPair && fuelLine && !choosing ? (
        <div className="space-y-3 rounded-xl bg-muted/50 p-3">
          <p className="text-sm font-semibold">
            Possible fuel surcharge duplicate
          </p>
          <LineEntry line={fuelLine} />
          <p className="text-sm">
            The statement charge is {formatMoney(fuelPair.difference)} higher
            than the bank alert.
            {fuelPair.waiver &&
              ` A same-day waiver of ${formatMoney(fuelPair.waiver.amount)} appears separately on the statement.`}
          </p>
          <ConfirmDialog
            trigger={
              <Button className="min-h-11" disabled={pending}>
                Merge transactions
              </Button>
            }
            title="Merge these fuel transactions?"
            description={`For ${formatDayWithYear(entry.day)}, keep the bank alert at ${formatMoney(fuelPair.amount)} instead of ${formatMoney(entry.amount)} and remove the separate statement entry. ${fuelPair.posted ? `Both are posted, so the card balance will decrease by ${formatMoney(entry.amount)}.` : `The statement entry is awaiting review, so the card balance will increase by ${formatMoney(fuelPair.difference)}.`} Any waiver stays separate. This cannot be undone.`}
            confirmLabel="Merge transactions"
            successMessage="Fuel transactions merged"
            action={() =>
              fixStatementEntry({
                statementId,
                transactionId: entry.id,
                action: "merge_fuel",
                lineIds: [fuelPair.lineId],
                version: fuelPair.version,
              })
            }
          />
        </div>
      ) : null}
      {fitting.length > 0 && !choosing ? (
        <div className="space-y-3 rounded-xl bg-muted/50 p-3">
          {suggestion || !pick ? (
            <p className="text-xs font-semibold text-muted-foreground">
              {fitting.length > 1
                ? "These bank lines add up to it"
                : "This bank line looks like it"}
            </p>
          ) : (
            <AiReason reason={pick.reason} />
          )}
          <ul className="space-y-2">
            {fitting.map((line) => (
              <li key={line.id}>
                <LineEntry line={line} />
                {fitting.length === 1 ? (
                  <p className="text-xs font-medium">
                    {compareText(line, entry)}
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
          {buttons(fitting)}
        </div>
      ) : null}

      {duplicate && pick?.option.kind !== "copy" ? (
        <div className="space-y-2 rounded-xl bg-muted/50 p-3">
          <p className="text-xs font-semibold">
            Possible duplicate: a bank line already has an entry like this. Two
            real payments can look the same, so check before deleting.
          </p>
          <Entry
            text={duplicate.description}
            day={duplicate.day}
            amount={sidedAmount(
              duplicate.amount,
              duplicate.direction,
              duplicate.currency,
            )}
          />
        </div>
      ) : null}

      {pick?.option.kind === "copy" ? (
        <div className="space-y-3 rounded-xl bg-muted/50 p-3">
          <AiReason reason={pick.reason} />
          <p className="text-xs font-semibold text-muted-foreground">
            May be a second copy of this one, which the bank has. If so, delete
            the entry above.
          </p>
          <Entry
            text={pick.option.transaction.description}
            day={pick.option.transaction.day}
            amount={sidedAmount(
              pick.option.transaction.amount,
              pick.option.transaction.direction,
              pick.option.transaction.currency,
            )}
          />
        </div>
      ) : null}

      {choosing ? (
        <fieldset
          id={listId}
          className="space-y-3 rounded-xl bg-muted/50 p-3"
          disabled={pending}
        >
          <legend className="sr-only">Bank lines for {named(entry)}</legend>
          <ul className="space-y-1">
            {usable.map((line) => (
              <li key={line.id}>
                {/* biome-ignore lint/a11y/noLabelWithoutControl: the checkbox inside is the control. */}
                <label className="flex min-h-11 cursor-pointer items-start gap-3 py-1.5">
                  <Checkbox
                    className="mt-0.5 size-5"
                    checked={picked.includes(line.id)}
                    onCheckedChange={(on) =>
                      setPicked((ids) =>
                        on
                          ? [...ids, line.id]
                          : ids.filter((id) => id !== line.id),
                      )
                    }
                  />
                  <div className="min-w-0 flex-1">
                    <LineEntry line={line} />
                  </div>
                </label>
              </li>
            ))}
          </ul>
          <p aria-live="polite" className="text-xs text-muted-foreground">
            {formatMoney(chosen.reduce((sum, line) => sum + line.amount, 0))}{" "}
            chosen of {formatMoney(entry.amount, entry.currency)}
          </p>
          {chosen.length > 0 ? buttons(chosen) : null}
        </fieldset>
      ) : null}

      <div className="flex flex-wrap gap-2">
        {usable.length > 0 ? (
          <Button
            variant="outline"
            size="sm"
            className="min-h-11"
            disabled={pending}
            aria-expanded={choosing}
            aria-controls={choosing ? listId : undefined}
            aria-label={
              choosing
                ? "Close the bank lines"
                : `Choose bank lines: ${named(entry)}`
            }
            onClick={() => setChoosing((open) => !open)}
          >
            {choosing ? "Close" : "Choose bank lines"}
          </Button>
        ) : null}
        <Link
          href={entryHref(entry)}
          aria-label={`Open in Transactions: ${named(entry)}`}
          className={buttonVariants({
            variant: "ghost",
            size: "sm",
            className: "min-h-11",
          })}
        >
          Open in Transactions
        </Link>
        <Button
          variant="ghost"
          size="sm"
          className="min-h-11"
          disabled={pending}
          aria-label={`${fuelPair ? "Keep both" : "Keep as it is"}: ${named(entry)}`}
          onClick={() =>
            run(
              () =>
                fixStatementEntry({
                  statementId,
                  transactionId: entry.id,
                  action: "keep",
                }),
              "Entry kept",
              (ok) => ok && onSettled(),
            )
          }
        >
          {fuelPair ? "Keep both" : "Keep as it is"}
        </Button>
        <ConfirmDialog
          trigger={
            <Button
              variant="ghost"
              size="sm"
              className="min-h-11"
              disabled={pending}
              aria-label={`Delete: ${named(entry)}`}
            >
              Delete
            </Button>
          }
          tone="destructive"
          title="Delete this entry?"
          description={`${named(entry)}, ${formatDayWithYear(entry.day)}. It leaves your books. ${effectText(statement.balance, statement, deleteMove(entry)) ?? "The account’s balance is put back."}${entry.mayBeNext ? " It may still be on the next statement." : ""}`}
          confirmLabel="Delete entry"
          successMessage="Entry deleted"
          action={() =>
            fixStatementEntry({
              statementId,
              transactionId: entry.id,
              action: "delete",
            })
          }
        />
      </div>
      <p aria-live="polite" className="sr-only">
        {pending ? "Saving…" : ""}
      </p>
      <Refusal error={error} />
    </li>
  );
}

function LineEntry({ line }: { line: StatementLineView }) {
  return (
    <Entry
      text={line.description}
      day={line.day}
      amount={sidedAmount(line.amount, line.direction)}
    />
  );
}

/** What the chosen lines allow, each saying what it does to the books. */
function FixButtons({
  entry,
  statement,
  chosen,
  disabled,
  onFix,
}: {
  entry: BooksOnlyEntry;
  statement: StatementDetail;
  chosen: StatementLineView[];
  disabled: boolean;
  onFix: (action: FixAction) => void;
}) {
  const lines = chosen.map(asFixLine);
  const link = planFix("link", entry, lines);
  if (link.ok) {
    const split = planFix("split", entry, lines);
    return (
      <div className="space-y-2">
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            className="min-h-11"
            disabled={disabled}
            onClick={() => onFix("link")}
          >
            {lines.length > 1 ? "Match as one entry" : "Match"}
          </Button>
          {split.ok ? (
            <Button
              variant="outline"
              size="sm"
              className="min-h-11"
              disabled={disabled}
              onClick={() => onFix("split")}
            >
              Split into {lines.length}
            </Button>
          ) : null}
        </div>
        <p className="text-xs text-muted-foreground text-pretty">
          {split.ok
            ? "Your balance stays the same. Splitting makes one entry per line, with the same category and payee."
            : "Your balance stays the same."}
        </p>
      </div>
    );
  }
  const correct = planFix("correct", entry, lines);
  if (!correct.ok) {
    return (
      <p className="text-xs text-muted-foreground text-pretty">
        {lines.length === 1 ? correct.error : link.error}
      </p>
    );
  }
  return (
    <div className="space-y-2">
      <Button
        size="sm"
        className="min-h-11"
        disabled={disabled}
        onClick={() => onFix("correct")}
      >
        Correct to match
      </Button>
      <p className="text-xs text-muted-foreground text-pretty">
        {changeText(entry, correct.change)}{" "}
        {effectText(
          statement.balance,
          statement,
          correctMove(entry, correct.change),
        )}
      </p>
    </div>
  );
}

/** Entries the owner keeps though the statement lacks them. */
export function KeptEntries({
  statementId,
  entries,
}: {
  statementId: string;
  entries: StatementTransaction[];
}) {
  return (
    <Fold title="Kept, not on the statement" count={entries.length}>
      {entries.map((entry) => (
        <KeptEntry key={entry.id} statementId={statementId} entry={entry} />
      ))}
    </Fold>
  );
}

function KeptEntry({
  statementId,
  entry,
}: {
  statementId: string;
  entry: StatementTransaction;
}) {
  const { pending, error, run } = useAction();
  return (
    <li className="space-y-2 px-4 py-3">
      <Entry
        text={entry.description}
        day={entry.day}
        amount={sidedAmount(entry.amount, entry.direction, entry.currency)}
        detail={[entry.accountName]}
      />
      <Button
        variant="outline"
        size="sm"
        className="min-h-11"
        loading={pending}
        aria-label={`Look at again: ${named(entry)}`}
        onClick={() =>
          run(
            () =>
              fixStatementEntry({
                statementId,
                transactionId: entry.id,
                action: "unkeep",
              }),
            "Back in the list",
          )
        }
      >
        Look at again
      </Button>
      <Refusal error={error} />
    </li>
  );
}
