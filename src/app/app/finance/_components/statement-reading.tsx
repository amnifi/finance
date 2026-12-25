"use client";

import { CircleCheck, TriangleAlert } from "lucide-react";
import { useId, useState } from "react";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { formatDayWithYear, formatMoney } from "@/lib/finance/model";
import type {
  StatementReading,
  StatementReadingBalance,
  StatementReadingLine,
} from "@/lib/finance/statement-types";
import { readAmount, readingShown, runningText } from "./statement-view";

/**
 * What a refused statement read: the balances it prints, then its lines, each
 * with what is wrong with it. For looking at only; none of it is proven.
 */
export function StatementReadingView({
  reading,
}: {
  reading: StatementReading;
}) {
  const id = useId();
  const [onlyProblems, setOnlyProblems] = useState(false);
  const { balances, lines, problems } = readingShown(reading, onlyProblems);
  const nothing = balances.length + lines.length === 0;
  return (
    <section aria-labelledby={id} className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-x-3">
        <div className="min-w-48 flex-1">
          <h2 id={id} className="text-base font-semibold">
            Lines read
          </h2>
          <p className="text-xs text-muted-foreground text-pretty">
            What the last try read. Nothing here was added to your books.
          </p>
        </div>
        <div className="flex min-h-11 items-center gap-3 pr-1">
          <Label
            htmlFor={`${id}-only`}
            className="flex min-h-11 items-center text-sm"
          >
            Only problems ({problems})
          </Label>
          <Switch
            id={`${id}-only`}
            checked={onlyProblems}
            onCheckedChange={setOnlyProblems}
          />
        </div>
      </div>
      {nothing ? (
        <p role="status" className="text-sm text-muted-foreground text-pretty">
          {onlyProblems
            ? "No single line or balance stands out. The reason is above."
            : "No lines or balances were read."}
        </p>
      ) : null}
      {balances.length > 0 ? (
        <Group title="Balances printed">
          {balances.map((balance, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: never reordered, and two may be alike.
            <Balance key={i} balance={balance} />
          ))}
        </Group>
      ) : null}
      {lines.length > 0 ? (
        <Group title="Lines">
          {lines.map((line, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: never reordered, and two may be alike.
            <Line key={i} line={line} />
          ))}
        </Group>
      ) : null}
    </section>
  );
}

function Group({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  const id = useId();
  return (
    <div className="space-y-2">
      <h3 id={id} className="text-sm font-medium text-muted-foreground">
        {title}
      </h3>
      <ul
        aria-labelledby={id}
        className="surface divide-y divide-border/70 overflow-hidden rounded-2xl"
      >
        {children}
      </ul>
    </div>
  );
}

function Balance({ balance }: { balance: StatementReadingBalance }) {
  const { label, side, amount, problem } = balance;
  return (
    <li className="space-y-1 px-4 py-3">
      <Row
        text={label || "No words beside it"}
        detail={side === "opening" ? "Read as opening" : "Read as closing"}
        amount={formatMoney(amount)}
      />
      {problem ? (
        <Problem>{problem}</Problem>
      ) : (
        <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
          <CircleCheck aria-hidden="true" className="mt-px size-3.5 shrink-0" />
          Fits the lines
        </p>
      )}
    </li>
  );
}

function Line({ line }: { line: StatementReadingLine }) {
  return (
    <li className="space-y-1 px-4 py-3">
      <Row
        text={line.description || "No description"}
        detail={[
          line.day ? formatDayWithYear(line.day) : "No date",
          runningText(line),
        ]
          .filter(Boolean)
          .join(" · ")}
        amount={readAmount(line)}
      />
      {line.problem ? <Problem>{line.problem}</Problem> : null}
    </li>
  );
}

function Row({
  text,
  detail,
  amount,
}: {
  text: string;
  detail: string;
  amount: string;
}) {
  return (
    <div className="flex items-start justify-between gap-3">
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium wrap-anywhere">{text}</p>
        <p className="text-xs text-muted-foreground wrap-anywhere">{detail}</p>
      </div>
      <p className="shrink-0 text-sm font-semibold tabular-nums">{amount}</p>
    </div>
  );
}

function Problem({ children }: { children: string }) {
  return (
    <p className="flex items-start gap-1.5 text-sm text-destructive text-pretty">
      <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
      <span className="min-w-0 wrap-anywhere">
        <span className="sr-only">Problem: </span>
        {children}
      </span>
    </p>
  );
}
