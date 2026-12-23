"use client";

import {
  Check,
  CircleAlert,
  Clock,
  CreditCard,
  Link2,
  Pencil,
  Plus,
  Send,
  TriangleAlert,
} from "lucide-react";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { toast } from "@/components/ui/toast";
import type { BudgetPace } from "@/lib/finance/budget";
import { formatMoney } from "@/lib/finance/model";
import { nothingDue, varianceNote } from "@/lib/finance/settlement-sheet";
import { cn } from "@/lib/utils";
import {
  dismissSettlementMatch,
  type PayChoice,
  type PayResult,
  paySettlementItem,
  paySettlementItems,
  unmarkSettlementItemSent,
} from "../settlement-actions";
import { FlowStepCard, SubHead } from "./settlement-flow";
import {
  FindAlertButton,
  LineSheet,
  MatchPicker,
  SendSheet,
  type SheetTarget,
} from "./settlement-sheets";
import type { BudgetView, CardPrompt, LineView } from "./settlement-types";
import type { SettlementLookups } from "./settlement-view";

type Pending = {
  line: LineView;
  candidates: Extract<PayResult, { candidates: unknown }>["candidates"];
};

const RIBBON = [
  "#ec4899",
  "#8b5cf6",
  "#06b6d4",
  "#f59e0b",
  "#10b981",
  "#6366f1",
];
const ribbon = (name: string) => {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return RIBBON[h % RIBBON.length];
};

const PILL =
  "inline-flex h-[22px] items-center gap-1 rounded-full border px-2 text-[11.5px] font-semibold whitespace-nowrap [&_svg]:size-3";
const PILL_TONE = {
  rose: "border-destructive/25 bg-destructive/10 text-destructive",
  amber: "border-warning/30 bg-warning/10 text-warning",
  emerald: "border-success/25 bg-success/10 text-success",
  sky: "border-info/25 bg-info/10 text-info",
  slate:
    "border-muted-foreground/25 bg-muted-foreground/10 text-muted-foreground",
} as const;

function Pill({
  tone,
  children,
}: {
  tone: keyof typeof PILL_TONE;
  children: React.ReactNode;
}) {
  return <span className={cn(PILL, PILL_TONE[tone])}>{children}</span>;
}

const Sep = () => (
  <span aria-hidden="true" className="opacity-45">
    ·
  </span>
);
const Ref = ({ children }: { children: React.ReactNode }) => (
  <code className="rounded-[5px] bg-muted px-1.5 py-px font-mono text-[11px] text-foreground">
    {children}
  </code>
);

/** The round control at the left of a row, drawn for the state the line is in. */
function Tick({
  line,
  busy,
  onPress,
}: {
  line: LineView;
  busy: boolean;
  onPress: () => void;
}) {
  const base =
    "grid size-[26px] place-items-center rounded-full [&_svg]:size-3.5";
  const clickable =
    (line.state === "planned" || line.state === "suggested") &&
    !nothingDue(line);
  const circle =
    line.state === "matched" ? (
      <span className={cn(base, "bg-success text-success-foreground")}>
        <Check strokeWidth={2.5} />
      </span>
    ) : line.state === "waiting" ? (
      <span
        className={cn(
          base,
          "border-2 border-dashed border-success bg-success/10 text-success",
        )}
      >
        <Clock />
      </span>
    ) : line.state === "done" || line.state === "noalert" ? (
      <span
        className={cn(
          base,
          "border-[1.5px] border-input bg-muted text-muted-foreground",
        )}
      >
        <Check />
      </span>
    ) : line.state === "suggested" ? (
      <span
        className={cn(
          base,
          "border-2 border-warning bg-warning/10 text-warning",
        )}
      >
        <Link2 />
      </span>
    ) : (
      <span
        className={cn(
          base,
          "border-2 border-input bg-card text-transparent group-hover/tick:border-success group-hover/tick:text-success",
        )}
      >
        <Check strokeWidth={2.5} />
      </span>
    );
  if (!clickable) {
    return (
      <span className="grid size-11 shrink-0 place-items-center sm:size-9">
        {circle}
      </span>
    );
  }
  return (
    <button
      type="button"
      onClick={onPress}
      disabled={busy}
      aria-label={
        line.state === "suggested"
          ? `Confirm match for ${line.name}, ${formatMoney(line.amount ?? 0)}`
          : `${line.kind === "send" ? "Set aside" : "Mark"} ${line.name} ${formatMoney(line.amount ?? 0)}${line.kind === "send" ? "" : " paid"}`
      }
      className="group/tick grid size-11 shrink-0 place-items-center rounded-full outline-none focus-visible:ring-3 focus-visible:ring-ring/40 disabled:opacity-50 sm:size-9"
    >
      {circle}
    </button>
  );
}

function StatePill({ line }: { line: LineView }) {
  if (line.state === "matched") {
    return (
      <Pill tone="emerald">
        <Link2 />
        Matched
      </Pill>
    );
  }
  if (line.state === "waiting") {
    return (
      <Pill tone="sky">
        <Clock />
        Waiting for alert
      </Pill>
    );
  }
  if (line.state === "noalert") {
    return (
      <Pill tone="slate">
        <Check />
        Paid · no bank alert
      </Pill>
    );
  }
  if (line.state === "done") {
    return (
      <Pill tone="slate">
        <Check />
        Done · no payment
      </Pill>
    );
  }
  if (line.state === "suggested") {
    return (
      <Pill tone="amber">
        <Link2 />
        Alert found
      </Pill>
    );
  }
  if (line.card?.overdue) {
    const days = Math.abs(line.card.daysLeft);
    return (
      <Pill tone="rose">
        <TriangleAlert />
        {days === 1 ? "1 day overdue" : `${days} days overdue`}
      </Pill>
    );
  }
  return null;
}

/**
 * The interactive steps of the salary-day flow: settle card bills and fixed
 * bills, send family money later, plan next month. They share one set of
 * sheets and the "Pay remaining" bar, so they live in one client tree.
 */
export function SettlementBoard({
  settlementId,
  lookups,
  lines,
  budgets,
  prompts,
  monthName,
  nextName,
  unbudgeted,
}: {
  settlementId: string;
  lookups: SettlementLookups;
  lines: LineView[];
  budgets: BudgetView[];
  prompts: CardPrompt[];
  /** "November" and "December": the month being settled and the one it opens. */
  monthName: string;
  nextName: string;
  unbudgeted: number;
}) {
  const [target, setTarget] = useState<SheetTarget | null>(null);
  const [sending, setSending] = useState<LineView | null>(null);
  const [picking, setPicking] = useState<Pending | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [, startTransition] = useTransition();

  const settle = lines.filter((l) => l.kind !== "send");
  const send = lines.filter((l) => l.kind === "send");
  const isOpen = (l: LineView) =>
    l.state === "planned" || l.state === "suggested";
  // A card with nothing owed is grey: not tickable, not in Pay remaining.
  const payable = (l: LineView) => isOpen(l) && !nothingDue(l);
  const open = lines.filter(payable);
  const openTotal = open.reduce((t, l) => t + (l.amount ?? 0), 0);
  const settleOpen = settle.filter(payable);
  const settleLeft = settleOpen.reduce((t, l) => t + (l.amount ?? 0), 0);
  const settleDone = settle.filter((l) => !isOpen(l)).length;
  const settleTotal =
    settle.length - settle.filter((l) => isOpen(l) && nothingDue(l)).length;
  const sendOpen = send.filter((l) => !isOpen(l) && !(l.send?.sent ?? false));
  const sendOpenTotal = sendOpen.reduce((t, l) => t + (l.amount ?? 0), 0);
  const suggested = open.filter((l) => l.state === "suggested").length;

  async function pay(line: LineView, choice?: PayChoice) {
    setBusy(line.id);
    const result = await paySettlementItem(
      line.id,
      undefined,
      undefined,
      choice,
    );
    setBusy(null);
    if (result.ok) {
      const { outcome } = result.data;
      toast.add({
        type: "success",
        title:
          line.kind === "send"
            ? `${line.name} set aside`
            : outcome === "matched"
              ? `${line.name} matched to the bank alert`
              : outcome === "recorded"
                ? `${line.name} paid, waiting for the bank alert`
                : `${line.name} done`,
      });
      setPicking(null);
      return;
    }
    if ("candidates" in result && result.candidates.length > 0) {
      setPicking({ line, candidates: result.candidates });
      return;
    }
    // Usually a missing amount or account: the edit sheet is where it is fixed.
    setTarget({ mode: "edit", line, note: result.error });
  }

  function dismiss(line: LineView) {
    const id = line.suggestion?.transactionId;
    if (!id) return;
    startTransition(async () => {
      const result = await dismissSettlementMatch(line.id, id);
      toast.add(
        result.ok
          ? { type: "success", title: "Got it, that alert is not this payment" }
          : { type: "error", title: result.error },
      );
    });
  }

  function onTick(line: LineView) {
    if (line.state === "suggested" && line.suggestion) {
      return pay(line, { transactionId: line.suggestion.transactionId });
    }
    return pay(line);
  }

  const edit = (line: LineView) => setTarget({ mode: "edit", line });

  function Row({ line }: { line: LineView }) {
    const settled = !isOpen(line);
    const sug = line.suggestion;
    const variance =
      line.card && settled && line.amount != null
        ? varianceNote(line.card.billed, line.amount, formatMoney)
        : null;
    const dueSoon =
      line.card && !settled && !line.card.overdue && line.card.daysLeft <= 3;
    return (
      <li
        key={line.id}
        className={cn(
          "border-b border-border px-3.5 py-3 last:border-b-0 sm:py-3.5 sm:pr-5 sm:pl-3.5",
          line.state === "matched" && "bg-success/[0.04]",
          isOpen(line) && nothingDue(line) && "bg-muted/40 opacity-70",
          (line.state === "waiting" ||
            line.state === "noalert" ||
            line.state === "done") &&
            "bg-muted/40",
        )}
      >
        <div className="flex items-start gap-2.5">
          <Tick
            line={line}
            busy={busy === line.id}
            onPress={() => onTick(line)}
          />
          <button
            type="button"
            onClick={() => edit(line)}
            aria-label={`Edit ${line.name}`}
            className="flex min-w-0 flex-1 items-start justify-between gap-3 rounded-lg pt-0.5 text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/40 sm:gap-4"
          >
            <span className="min-w-0 flex-1">
              <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-semibold sm:text-[14.5px]">
                <span
                  aria-hidden="true"
                  className="size-2 shrink-0 rounded-full"
                  style={{ background: ribbon(line.name) }}
                />
                <span className="min-w-0">{line.name}</span>
                {line.card && line.card.alsoCovers.length > 0 ? (
                  <span className="text-[11px] font-medium text-muted-foreground">
                    incl. {line.card.alsoCovers.join(", ")}
                  </span>
                ) : null}
                <StatePill line={line} />
              </span>
              <span className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                {line.accountName ? <span>{line.accountName}</span> : null}
                {line.card && !settled ? (
                  <>
                    <Sep />
                    <span
                      className={cn(dueSoon && "font-semibold text-warning")}
                    >
                      Due {line.card.dueLabel}
                    </span>
                  </>
                ) : null}
                {line.kind === "fixed" &&
                line.type === "transaction" &&
                line.categoryName ? (
                  <>
                    <Sep />
                    <span>{line.categoryName}</span>
                  </>
                ) : null}
                {line.type === "transfer" && line.targetName ? (
                  <>
                    <span aria-hidden="true">→</span>
                    <span>{line.targetName}</span>
                  </>
                ) : null}
                {line.card ? (
                  <>
                    <Sep />
                    <span className="rounded-md bg-muted px-1.5 py-px text-[11px] font-semibold">
                      {line.card.settlesLabel}
                    </span>
                  </>
                ) : null}
              </span>
              {line.state === "matched" ? (
                <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                  {line.matchedAtLabel ? (
                    <span>{line.matchedAtLabel}</span>
                  ) : null}
                  {line.matchedPayee ? (
                    <>
                      <Sep />
                      <span className="min-w-0 truncate">
                        {line.matchedPayee}
                      </span>
                    </>
                  ) : null}
                  {line.matchedReference ? (
                    <Ref>{line.matchedReference}</Ref>
                  ) : null}
                  {line.card ? (
                    <>
                      <Sep />
                      <span>Card credit paired</span>
                    </>
                  ) : null}
                </span>
              ) : null}
              {variance ? (
                <span className="mt-1 block text-[11.5px] text-muted-foreground sm:hidden">
                  {variance}
                </span>
              ) : null}
              {line.state === "waiting" ? (
                <span className="mt-1 block text-xs text-muted-foreground">
                  Ticked {line.settledLabel} · Links automatically when the bank
                  alert arrives
                </span>
              ) : null}
              {line.state === "noalert" ? (
                <span className="mt-1 block text-xs text-muted-foreground">
                  Ticked {line.settledLabel} · No bank alert came. A later one
                  still matches
                </span>
              ) : null}
              {line.state === "done" ? (
                <span className="mt-1 block text-xs text-muted-foreground">
                  Already recorded outside this sheet
                </span>
              ) : null}
            </span>
            <span className="shrink-0 text-right">
              <span
                className={cn(
                  "block text-sm font-bold tabular-nums sm:text-[15px]",
                  line.state === "done" && "text-muted-foreground",
                )}
              >
                {line.amount != null ? formatMoney(line.amount) : "Set amount"}
              </span>
              {variance ? (
                <span className="mt-0.5 hidden text-[11.5px] text-muted-foreground sm:block">
                  {variance}
                </span>
              ) : null}
            </span>
          </button>
        </div>
        {(line.state === "waiting" || line.state === "noalert") &&
        line.kind !== "send" ? (
          <div className="mt-1 sm:ml-[46px]">
            <FindAlertButton line={line} />
          </div>
        ) : null}
        {line.state === "suggested" && sug ? (
          <div className="mt-2.5 grid gap-2.5 rounded-[13px] border border-warning/30 bg-warning/[0.08] p-3 sm:ml-[46px] sm:flex sm:items-center sm:justify-between sm:gap-3.5 sm:px-3.5 sm:py-2.5">
            <div className="min-w-0 flex-1">
              <p className="flex items-baseline justify-between gap-2 text-[11px] font-bold text-warning">
                <span>
                  Possible bank match ·{" "}
                  {sug.near ? "close amount" : "exact amount"}
                </span>
                <span className="sm:hidden">{formatMoney(sug.amount)}</span>
              </p>
              <p className="mt-0.5 text-[12.5px] text-pretty">
                {sug.payee} · {sug.atLabel}
                {sug.near || sug.difference !== 0 ? (
                  <span className="text-warning">
                    {" "}
                    · {formatMoney(sug.amount)} (
                    {sug.difference > 0 ? "+" : "-"}
                    {formatMoney(Math.abs(sug.difference))}{" "}
                    {sug.difference > 0 ? "over" : "under"} billed)
                  </span>
                ) : (
                  hiddenAmount(sug.amount)
                )}{" "}
                {sug.reference ? <Ref>UPI {sug.reference}</Ref> : null}
              </p>
            </div>
            <div className="grid grid-cols-2 gap-2 sm:flex sm:shrink-0">
              <Button
                type="button"
                className="h-11 gap-1.5 rounded-[10px] text-xs font-semibold sm:h-[34px]"
                disabled={busy === line.id}
                onClick={() => onTick(line)}
              >
                <Check className="size-3.5" />
                Confirm
              </Button>
              <Button
                type="button"
                variant="outline"
                className="h-11 rounded-[10px] text-xs font-semibold sm:h-[34px]"
                onClick={() => dismiss(line)}
              >
                Not this
              </Button>
            </div>
          </div>
        ) : null}
      </li>
    );
  }

  function SendRow({ line }: { line: LineView }) {
    if (isOpen(line)) return Row({ line });
    const sent = line.send?.sent ?? false;
    return (
      <li
        key={line.id}
        className="border-b border-border px-3.5 py-3 last:border-b-0 sm:py-3.5 sm:pr-5 sm:pl-3.5"
      >
        <div className="flex items-start gap-2.5">
          <span className="grid size-11 shrink-0 place-items-center sm:size-9">
            <span className="grid size-[26px] place-items-center rounded-[9px] border-[1.5px] border-info/40 bg-info/10 text-info [&_svg]:size-3.5">
              {sent ? <Check strokeWidth={2.5} /> : <Send />}
            </span>
          </span>
          <button
            type="button"
            onClick={() => edit(line)}
            aria-label={`Edit ${line.name}`}
            className="flex min-w-0 flex-1 items-start justify-between gap-3 rounded-lg pt-0.5 text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/40"
          >
            <span className="min-w-0 flex-1">
              <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-semibold sm:text-[14.5px]">
                {line.name}
                <Pill tone="sky">{sent ? "Sent" : "Set aside"}</Pill>
              </span>
              <span className="mt-1 block text-xs text-muted-foreground">
                Parked in {line.targetName}
                {sent ? "" : " · Stays open until sent"}
              </span>
            </span>
            <span className="shrink-0 text-sm font-bold tabular-nums sm:text-[15px]">
              {formatMoney(line.amount ?? 0)}
            </span>
          </button>
        </div>
        <div className="mt-2.5 grid gap-3 rounded-[13px] border border-info/25 bg-info/[0.07] p-3 sm:ml-[46px] sm:flex sm:items-center sm:justify-between sm:px-3.5">
          <ul className="grid gap-1.5 text-xs">
            <li className="flex items-center gap-2">
              <Check className="size-3.5 shrink-0 text-success" />
              <span>
                <b className="font-semibold">
                  Set aside {line.settledLabel?.split(",")[0]}
                </b>{" "}
                · {line.send?.route}
              </span>
            </li>
            <li
              className={cn(
                "flex items-center gap-2",
                !sent && "text-muted-foreground",
              )}
            >
              {sent ? (
                <Check className="size-3.5 shrink-0 text-success" />
              ) : (
                <span className="size-3.5 shrink-0 rounded-full border-[1.5px] border-current" />
              )}
              <span>
                {sent
                  ? `Sent${line.send?.sentLabel ? ` ${line.send.sentLabel}` : ""}`
                  : `Send from ${line.targetName} (cash / UPI to family) · not sent yet`}
              </span>
            </li>
          </ul>
          <div className="grid grid-cols-[1fr_auto] gap-2 sm:flex">
            {sent ? (
              <Button
                type="button"
                variant="outline"
                className="h-11 rounded-[10px] text-xs font-semibold sm:h-[34px]"
                onClick={() =>
                  startTransition(async () => {
                    const r = await unmarkSettlementItemSent(line.id);
                    toast.add(
                      r.ok
                        ? {
                            type: "success",
                            title: `${line.name} back to set aside`,
                          }
                        : { type: "error", title: r.error },
                    );
                  })
                }
              >
                Not sent
              </Button>
            ) : (
              <Button
                type="button"
                className="h-11 rounded-[10px] text-xs font-semibold sm:h-[34px]"
                onClick={() => setSending(line)}
              >
                Mark sent
              </Button>
            )}
            <Button
              type="button"
              variant="outline"
              className="h-11 rounded-[10px] text-xs font-semibold sm:hidden"
              onClick={() => edit(line)}
            >
              Edit
            </Button>
          </div>
        </div>
      </li>
    );
  }

  const cardLines = settle.filter((l) => l.kind === "card");
  const fixedLines = settle.filter((l) => l.kind === "fixed");
  const owing = prompts.filter((p) => p.remaining > 0);
  const nothing = prompts.filter((p) => p.remaining <= 0);
  const cardTotal = cardLines.reduce((t, l) => t + (l.amount ?? 0), 0);
  const cardLeft = cardLines
    .filter(isOpen)
    .reduce((t, l) => t + (l.amount ?? 0), 0);
  const overdue = cardLines.filter((l) => isOpen(l) && l.card?.overdue).length;
  const fixedTotal = fixedLines.reduce((t, l) => t + (l.amount ?? 0), 0);
  const fixedLeft = fixedLines
    .filter(isOpen)
    .reduce((t, l) => t + (l.amount ?? 0), 0);
  const budgetTotal = budgets.reduce((t, b) => t + b.planned, 0);
  const add = (label: string, short: string) => (
    <>
      <Plus className="size-3.5" />
      <span className="sm:hidden">{short}</span>
      <span className="hidden sm:inline">{label}</span>
    </>
  );
  const addButton =
    "h-11 gap-1.5 rounded-[10px] text-xs font-semibold sm:h-[34px]";

  return (
    <>
      <FlowStepCard
        step={1}
        title="Settle"
        subtitle={
          <>
            <span className="sm:hidden">
              {monthName}’s bills · {settleDone} of {settleTotal} done
            </span>
            <span className="hidden sm:inline">
              {monthName}’s cards &amp; fixed bills · {settleDone} of{" "}
              {settleTotal} done · Tick as you pay, or confirm bank alerts
            </span>
          </>
        }
        action={
          <Button
            type="button"
            variant="outline"
            className={addButton}
            onClick={() => setTarget({ mode: "add", kind: "fixed" })}
          >
            {add("Add bill", "Add")}
          </Button>
        }
      >
        {cardLines.length + owing.length + nothing.length > 0 ? (
          <>
            <SubHead
              left={
                <>
                  Card bills ({cardLines.length + owing.length + nothing.length}
                  )
                  {cardTotal > 0 ? (
                    <span className="hidden sm:inline">
                      {" "}
                      · {formatMoney(cardTotal)} total
                    </span>
                  ) : null}
                </>
              }
              right={
                <>
                  {overdue > 0 ? (
                    <Pill tone="rose">{overdue} overdue</Pill>
                  ) : null}
                  {cardLeft > 0 ? (
                    <span className="text-foreground">
                      {formatMoney(cardLeft)} left
                    </span>
                  ) : cardLines.length > 0 ? (
                    <span className="text-success">All paid</span>
                  ) : null}
                </>
              }
            />
            <ul>
              {cardLines.map((l) => Row({ line: l }))}
              {owing.map((p) => (
                <li
                  key={p.cardId}
                  className="border-b border-border last:border-b-0"
                >
                  <button
                    type="button"
                    onClick={() =>
                      setTarget({
                        mode: "add",
                        kind: "card",
                        seed: {
                          name: p.name,
                          targetAccountId: p.cardId,
                          amount: (p.remaining / 100).toFixed(2),
                        },
                      })
                    }
                    className="flex min-h-11 w-full items-center gap-3 px-4 py-2 text-left text-sm font-medium text-accent-foreground outline-none hover:bg-accent/50 focus-visible:ring-3 focus-visible:ring-ring/40 sm:px-5"
                  >
                    <Plus aria-hidden="true" className="size-4 shrink-0" />
                    <span className="min-w-0 flex-1">
                      Add {p.name} statement ({formatMoney(p.remaining)} due{" "}
                      {p.dueLabel})
                      {p.alsoCovers.length > 0
                        ? ` incl. ${p.alsoCovers.join(", ")}`
                        : ""}
                    </span>
                  </button>
                </li>
              ))}
              {nothing.map((p) => (
                <li
                  key={p.cardId}
                  className="flex min-h-11 items-center gap-3 border-b border-border bg-muted/30 px-4 py-2 text-sm text-muted-foreground last:border-b-0 sm:px-5"
                >
                  <CreditCard aria-hidden="true" className="size-4 shrink-0" />
                  <span className="min-w-0 flex-1 truncate">
                    {p.name}
                    {p.alsoCovers.length > 0
                      ? ` incl. ${p.alsoCovers.join(", ")}`
                      : ""}
                  </span>
                  <span className="text-xs">Nothing due</span>
                </li>
              ))}
            </ul>
          </>
        ) : null}
        <SubHead
          left={
            <>
              Fixed bills ({fixedLines.length})
              {fixedTotal > 0 ? (
                <span className="hidden sm:inline">
                  {" "}
                  · {formatMoney(fixedTotal)} total
                </span>
              ) : null}
            </>
          }
          right={
            fixedLines.length > 0 ? (
              fixedLeft > 0 ? (
                <span className="text-foreground">
                  {formatMoney(fixedLeft)} left
                </span>
              ) : (
                <span className="text-success">All paid</span>
              )
            ) : null
          }
        />
        {fixedLines.length > 0 ? (
          <ul>{fixedLines.map((l) => Row({ line: l }))}</ul>
        ) : (
          <p className="px-4 py-4 text-sm text-muted-foreground sm:px-5">
            No fixed bills on this cycle. Add one, or keep them in Cycle setup
            so every month starts with them.
          </p>
        )}
      </FlowStepCard>

      <FlowStepCard
        step={2}
        title="Send later"
        subtitle={
          <>
            <span className="sm:hidden">
              Set aside on salary day, sent a day or two later
            </span>
            <span className="hidden sm:inline">
              Money set aside on salary day that leaves a day or two later
            </span>
          </>
        }
        badge={
          sendOpen.length > 0 ? (
            <span className="hidden sm:inline-flex">
              <Pill tone="sky">
                {sendOpen.length} open · {formatMoney(sendOpenTotal)}
              </Pill>
            </span>
          ) : null
        }
        action={
          <Button
            type="button"
            variant="outline"
            className={addButton}
            onClick={() => setTarget({ mode: "add", kind: "send" })}
          >
            {add("Add", "Add")}
          </Button>
        }
      >
        {send.length > 0 ? (
          <ul>{send.map((l) => SendRow({ line: l }))}</ul>
        ) : (
          <p className="px-4 py-4 text-sm text-pretty text-muted-foreground sm:px-5">
            Nothing to send later. Add family money you move to an account first
            and send out over the month.
          </p>
        )}
      </FlowStepCard>

      <FlowStepCard
        step={3}
        title={`Plan ${nextName}`}
        subtitle={
          <>
            <span className="sm:hidden">
              Pre-filled from {monthName.slice(0, 3)} ·{" "}
              {formatMoney(budgetTotal)} planned
            </span>
            <span className="hidden sm:inline">
              Pre-filled from {monthName} · {formatMoney(budgetTotal)} planned
              across {budgets.length} categories · Click any category to change
            </span>
          </>
        }
        action={
          <Button
            type="button"
            variant="outline"
            className={addButton}
            onClick={() => setTarget({ mode: "add", kind: "budget" })}
          >
            {add("Add category", "Add")}
          </Button>
        }
      >
        {budgets.length > 0 ? (
          <ul className="grid sm:grid-cols-2">
            {budgets.map((b, index) => {
              const pace = (b.pace ?? "unplanned") as BudgetPace;
              const left = b.planned - b.spent;
              return (
                <li
                  key={b.id}
                  className={cn(
                    "border-b border-border",
                    index % 2 === 0 && "sm:border-r",
                    index >=
                      budgets.length - (budgets.length % 2 === 0 ? 2 : 1) &&
                      "sm:border-b-0",
                    index === budgets.length - 1 && "max-sm:border-b-0",
                  )}
                >
                  <button
                    type="button"
                    onClick={() => setTarget({ mode: "budget", budget: b })}
                    aria-label={`Edit ${b.name} budget`}
                    className="flex min-h-11 w-full flex-col gap-1.5 px-4 py-3 text-left outline-none hover:bg-muted/45 focus-visible:ring-3 focus-visible:ring-ring/40 sm:px-5"
                  >
                    <span className="flex items-center justify-between gap-2">
                      <span className="truncate text-[13.5px] font-semibold">
                        {b.name}
                      </span>
                      <span className="inline-flex items-center gap-1.5 text-sm font-bold tabular-nums">
                        {formatMoney(b.planned)}
                        <Pencil
                          aria-hidden="true"
                          className="size-3 text-muted-foreground"
                        />
                      </span>
                    </span>
                    <span className="h-1.5 overflow-hidden rounded-full bg-muted">
                      <span
                        className={cn(
                          "block h-full rounded-full",
                          pace === "ok" && "bg-success",
                          pace === "ahead" && "bg-warning",
                          pace === "over" && "bg-destructive",
                          pace === "unplanned" && "bg-muted-foreground/50",
                        )}
                        style={{
                          width: `${b.planned > 0 ? Math.min(100, (b.spent / b.planned) * 100) : 0}%`,
                        }}
                      />
                    </span>
                    <span className="flex justify-between gap-2 text-[11.5px] text-muted-foreground tabular-nums">
                      <span>
                        {formatMoney(Math.max(0, b.spent))} spent of{" "}
                        {formatMoney(b.planned)}
                      </span>
                      <span className={cn(left < 0 && "text-destructive")}>
                        {left < 0
                          ? `${formatMoney(-left)} over`
                          : `${formatMoney(left)} left`}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="px-4 py-4 text-sm text-muted-foreground sm:px-5">
            No budget yet. Add a category to plan its spend.
          </p>
        )}
        <div className="flex items-center justify-between gap-3 border-t border-border bg-muted/50 px-4 py-2.5 text-xs text-muted-foreground sm:px-5">
          <span className="text-pretty">
            Budget lines are estimates and are never ticked. Spend updates
            automatically from your transactions.
          </span>
          <span className="shrink-0 font-semibold text-foreground tabular-nums">
            Total {formatMoney(budgetTotal)}
          </span>
        </div>
        {unbudgeted > 0 ? (
          <p className="flex items-center gap-2 border-t border-border px-4 py-3 text-xs text-warning sm:px-5">
            <CircleAlert className="size-4 shrink-0" />
            {formatMoney(unbudgeted)} spent in categories with no plan.
          </p>
        ) : null}
      </FlowStepCard>

      {open.length > 0 ? (
        <div className="sticky bottom-[calc(4.75rem+env(safe-area-inset-bottom))] z-20 md:bottom-4">
          <div className="grid gap-2.5 rounded-2xl border border-border bg-card p-3.5 shadow-lift sm:flex sm:items-center sm:justify-between sm:gap-4 sm:px-[18px]">
            <div className="min-w-0 text-xs text-muted-foreground">
              <p className="flex items-baseline justify-between gap-2 text-[13px] font-bold text-foreground sm:block">
                <span>
                  {settleDone} of {settleTotal}{" "}
                  <span className="sm:hidden">settled</span>
                  <span className="hidden sm:inline">
                    {monthName} bills settled · {formatMoney(settleLeft)} left
                  </span>
                </span>
                {sendOpenTotal > 0 ? (
                  <span className="text-xs font-medium text-muted-foreground sm:hidden">
                    {formatMoney(sendOpenTotal)} set aside
                  </span>
                ) : null}
              </p>
              <p className="mt-0.5 hidden text-pretty sm:block">
                {suggested > 0
                  ? `Confirms ${suggested} suggested ${suggested === 1 ? "alert" : "alerts"} and marks the rest waiting for the alert`
                  : "Marks each unpaid line paid and waits for the bank alert"}
                {open.some((l) => l.kind === "send")
                  ? " · family money is only set aside, never marked sent"
                  : ""}
              </p>
            </div>
            <ConfirmDialog
              title={`Pay ${open.length} ${open.length === 1 ? "line" : "lines"}?`}
              description={`Records ${formatMoney(openTotal)}. Lines with one suggested bank alert take it. Family money is set aside only; you mark it sent yourself. It stops at the first line that needs you.`}
              confirmLabel="Pay remaining"
              action={async () => {
                const result = await paySettlementItems(
                  open.map((l) => l.id),
                  { confirmSuggestions: true },
                );
                if (!result.ok) return result;
                const t = result.data;
                toast.add({
                  type: "success",
                  title: `${t.paid} paid (${t.matched} matched, ${t.waiting} waiting for the alert)${t.done > 0 ? `, ${t.done} done` : ""}`,
                });
                return { ok: true };
              }}
              trigger={
                <button
                  type="button"
                  className="h-11 rounded-[11px] bg-postbox px-[18px] text-[13px] font-bold whitespace-nowrap text-postbox-foreground shadow-[0_6px_16px_-6px_rgb(99_91_255/0.55)] outline-none hover:bg-postbox/90 focus-visible:ring-3 focus-visible:ring-ring/40 sm:h-10"
                >
                  Pay remaining ({open.length}) · {formatMoney(openTotal)}
                </button>
              }
            />
          </div>
        </div>
      ) : null}

      <LineSheet
        target={target}
        settlementId={settlementId}
        lookups={lookups}
        onClose={() => setTarget(null)}
      />
      <SendSheet line={sending} onClose={() => setSending(null)} />
      <MatchPicker
        open={picking !== null}
        name={picking?.line.name ?? ""}
        candidates={picking?.candidates ?? []}
        onClose={() => setPicking(null)}
        onChoose={async (choice) => {
          if (picking) await pay(picking.line, choice);
        }}
      />
    </>
  );
}

/** An exact match needs no figure beside the payee on a phone, where it shows in the kicker. */
function hiddenAmount(amount: number) {
  return <span className="hidden sm:inline"> · {formatMoney(amount)}</span>;
}
