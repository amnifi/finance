"use client";

import {
  ChevronDown,
  LoaderCircle,
  Search,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import { useId, useState, useTransition } from "react";
import { IconTile, StatusPill } from "@/components/brand/primitives";
import { Button, buttonVariants } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import { formatMoment } from "@/lib/finance/cycle";
import { formatMoney } from "@/lib/finance/model";
import type {
  DuplicateGroup,
  Flag,
  ReviewRow,
  TransactionReview,
} from "@/lib/finance/review";
import { cn } from "@/lib/utils";
import { setTransactionStatus } from "../actions";
import { dismissReviewFinding, reviewTransactions } from "../review-actions";

const plural = (n: number, one: string, many: string) =>
  `${n} ${n === 1 ? one : many}`;

/**
 * A second look at the sheet: the same payment recorded twice, and payments
 * worth checking. The rules' findings arrive with the page; the AI model,
 * when one is set up, is asked only on a tap. Ignoring a copy uses the
 * row's own "ignored" status, so it can be reopened from the sheet.
 */
export function TransactionReviewPanel({
  initial,
  aiReady,
  basePath,
}: {
  initial: TransactionReview;
  aiReady: boolean;
  basePath: string;
}) {
  const id = useId();
  const [review, setReview] = useState(initial);
  const [open, setOpen] = useState(false);
  const [checking, startChecking] = useTransition();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const found = review.duplicates.length + review.flags.length;

  function check() {
    setError(null);
    startChecking(async () => {
      const result = await reviewTransactions(true);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setReview(result.data);
      setOpen(true);
      if (result.data.ai.error) {
        toast.add({
          type: "warning",
          title: "Showed what the rules found",
          description: result.data.ai.error,
        });
      }
    });
  }

  async function dismiss(key: string) {
    setError(null);
    setBusy(key);
    const result = await dismissReviewFinding(key);
    setBusy(null);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setReview((r) => ({
      ...r,
      duplicates: r.duplicates.filter((g) => g.key !== key),
      flags: r.flags.filter((f) => f.key !== key),
    }));
  }

  async function ignore(row: ReviewRow) {
    setError(null);
    setBusy(row.id);
    const result = await setTransactionStatus(row.id, "ignored");
    setBusy(null);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    toast.add({
      type: "success",
      title: "Copy ignored",
      description:
        "Left out of balances and spending. Filter by Ignored to undo.",
    });
    setReview((r) => ({
      ...r,
      duplicates: r.duplicates
        .map((g) => ({ ...g, rows: g.rows.filter((x) => x.id !== row.id) }))
        .filter((g) => g.rows.length > 1),
      flags: r.flags.filter((f) => f.row.id !== row.id),
    }));
  }

  const summary =
    found > 0
      ? [
          review.duplicates.length > 0
            ? plural(review.duplicates.length, "duplicate", "duplicates")
            : null,
          review.flags.length > 0
            ? plural(review.flags.length, "to check", "to check")
            : null,
        ]
          .filter(Boolean)
          .join(" · ")
      : "Nothing looks off";

  return (
    <section aria-labelledby={`${id}-title`} className="surface rounded-2xl">
      <div className="flex items-center gap-3 p-4 sm:px-5">
        <IconTile
          icon={found > 0 ? ShieldAlert : ShieldCheck}
          tone={found > 0 ? "rose" : "emerald"}
          size="sm"
        />
        <h2
          id={`${id}-title`}
          className="min-w-0 flex-1 truncate text-sm text-foreground"
          title={
            review.ai.asked && !review.ai.error
              ? "Checked by the rules and the AI model, last 90 days"
              : "Checked by the rules, last 90 days"
          }
        >
          <span className="font-semibold">{summary}</span>
          <span className="hidden text-xs text-muted-foreground sm:inline">
            {" "}
            · last 90 days{review.ai.asked && !review.ai.error ? ", AI" : ""}
          </span>
        </h2>
        {aiReady ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={checking}
            onClick={check}
          >
            {checking ? (
              <LoaderCircle className="size-3.5 animate-spin" />
            ) : (
              <Sparkles className="size-3.5" />
            )}
            {checking ? "Checking…" : "AI check"}
          </Button>
        ) : null}
        {found > 0 ? (
          <Button
            type="button"
            size="icon"
            variant="ghost"
            className="size-11 shrink-0 sm:size-8"
            aria-expanded={open}
            aria-controls={`${id}-list`}
            aria-label={open ? "Hide findings" : "Show findings"}
            onClick={() => setOpen((o) => !o)}
          >
            <ChevronDown
              className={cn(
                "size-4 transition-transform",
                open && "rotate-180",
              )}
            />
          </Button>
        ) : null}
      </div>

      {error ? (
        <p
          role="alert"
          className="border-t border-border px-4 py-2 text-xs font-medium text-destructive sm:px-5"
        >
          {error}
        </p>
      ) : null}

      {open && found > 0 ? (
        <ul
          id={`${id}-list`}
          className={cn(
            "divide-y divide-border/60 border-t border-border",
            checking && "opacity-60",
          )}
        >
          {review.duplicates.map((group) => (
            <DuplicateItem
              key={group.key}
              group={group}
              busy={busy}
              onIgnore={ignore}
              onDismiss={dismiss}
            />
          ))}
          {review.flags.map((flag) => (
            <FlagItem
              key={flag.key}
              flag={flag}
              busy={busy}
              basePath={basePath}
              onDismiss={dismiss}
            />
          ))}
          {review.ai.asked && !review.ai.error ? (
            <li className="px-3 py-1.5 text-xs text-muted-foreground sm:px-4">
              AI saw wording, amounts and times only, accounts as A1, A2. Check
              before acting.
            </li>
          ) : null}
        </ul>
      ) : null}
    </section>
  );
}

const small = "h-11 px-2 text-xs sm:h-7";

function meta(row: ReviewRow) {
  return [
    formatMoment(new Date(row.occurredAt)),
    row.accountName,
    row.source === "gmail"
      ? "email"
      : row.source === "statement"
        ? "statement"
        : "typed",
  ]
    .filter(Boolean)
    .join(" · ");
}

function DuplicateItem({
  group,
  busy,
  onIgnore,
  onDismiss,
}: {
  group: DuplicateGroup;
  busy: string | null;
  onIgnore: (row: ReviewRow) => void;
  onDismiss: (key: string) => void;
}) {
  return (
    <li className="px-3 py-2 sm:px-4">
      <div className="flex items-center gap-2">
        <p className="min-w-0 flex-1 truncate text-sm">
          <span className="font-semibold tabular-nums">
            {formatMoney(group.rows[0].amount)} × {group.rows.length}
          </span>
          <span className="text-muted-foreground">
            {" "}
            · {group.ai?.reason || "same amount, account and days"}
          </span>
        </p>
        <StatusPill tone={group.ai?.duplicate === false ? "slate" : "amber"}>
          {group.ai?.duplicate === false ? "Likely separate" : "Duplicate?"}
        </StatusPill>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className={small}
          aria-label={`Not a duplicate: ${formatMoney(group.rows[0].amount)} × ${group.rows.length}`}
          disabled={busy !== null}
          onClick={() => onDismiss(group.key)}
        >
          Not dup
        </Button>
      </div>
      <ul className="mt-0.5 space-y-0.5 pl-2.5">
        {group.rows.map((row) => (
          <li key={row.id} className="flex items-center gap-2">
            <p className="min-w-0 flex-1 truncate text-xs">
              <span className="font-medium">
                {row.counterparty || row.description}
              </span>
              <span className="text-muted-foreground"> · {meta(row)}</span>
            </p>
            {row.id === group.keepId ? (
              <span className="px-2 text-xs text-muted-foreground">keep</span>
            ) : (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className={small}
                aria-label={`Ignore ${row.counterparty || row.description}, ${meta(row)}`}
                disabled={busy !== null}
                onClick={() => onIgnore(row)}
              >
                {busy === row.id ? (
                  <LoaderCircle className="size-3 animate-spin" />
                ) : null}
                Ignore
              </Button>
            )}
          </li>
        ))}
      </ul>
    </li>
  );
}

function FlagItem({
  flag,
  busy,
  basePath,
  onDismiss,
}: {
  flag: Flag;
  busy: string | null;
  basePath: string;
  onDismiss: (key: string) => void;
}) {
  const { row } = flag;
  const find = `${basePath}?${new URLSearchParams({
    q: row.description,
    amount: String(row.amount / 100),
  })}` as Route;
  const why = [...flag.signals.map((s) => s.text), flag.aiReason]
    .filter(Boolean)
    .join(" ");
  return (
    <li className="flex items-center gap-2 px-3 py-2 sm:px-4">
      <span
        aria-hidden="true"
        className={cn(
          "size-2 shrink-0 rounded-full",
          flag.level === "high" ? "bg-destructive" : "bg-warning",
        )}
      />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm">
          <span className="font-medium">
            {row.counterparty || row.description}
          </span>{" "}
          <span className="font-semibold tabular-nums">
            {formatMoney(row.amount)}
          </span>
          <span className="sr-only">
            {flag.level === "high" ? ", check now" : ", worth a check"}
          </span>
        </p>
        <p className="line-clamp-2 text-xs text-muted-foreground" title={why}>
          {flag.aiReason ? (
            <Sparkles
              aria-label="AI"
              className="mr-1 inline size-3 text-info"
            />
          ) : null}
          {why} <span className="opacity-70">· {meta(row)}</span>
        </p>
      </div>
      <Link
        href={find}
        aria-label="Find in sheet"
        className={cn(
          buttonVariants({ size: "icon", variant: "ghost" }),
          "size-11 shrink-0 sm:size-7",
        )}
      >
        <Search className="size-3.5" />
      </Link>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        className={small}
        aria-label={`Mark ${row.counterparty || row.description} as fine`}
        disabled={busy !== null}
        onClick={() => onDismiss(flag.key)}
      >
        {busy === flag.key ? (
          <LoaderCircle className="size-3 animate-spin" />
        ) : null}
        Fine
      </Button>
    </li>
  );
}
