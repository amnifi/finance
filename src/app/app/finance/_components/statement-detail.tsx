"use client";

import { ChevronDown, RotateCw } from "lucide-react";
import Link from "next/link";
import { useId, useRef, useState, useTransition } from "react";
import { StatusPill } from "@/components/brand/primitives";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { InlineAlert } from "@/components/ui/inline-alert";
import { toast } from "@/components/ui/toast";
import type { ActionResult } from "@/lib/actions";
import { formatDayWithYear, formatMoney } from "@/lib/finance/model";
import type {
  StatementDetail,
  StatementLineView,
  StatementSourceView,
  StatementTransaction,
} from "@/lib/finance/statement-queries";
import { cn } from "@/lib/utils";
import {
  recheckStatementAction,
  resolveStatementLine,
  retryStatement,
} from "../mail/statement-actions";
import type { AccountChoice } from "./account-select";
import { AccountField } from "./form-dialog";
import { STATEMENTS_HREF } from "./mail-tabs";
import { NEW_SECRET, type SecretOption, SecretPicker } from "./secret-form";
import { StatementStatusPill } from "./statement-list";
import {
  fixFor,
  groupLines,
  periodText,
  reviewHref,
  statementTitle,
} from "./statement-view";

/** Runs one action: a pending flag, the refusal to show, a toast when done. */
function useAction() {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  function run(
    action: () => Promise<ActionResult>,
    success: string,
    onDone?: () => void,
  ) {
    setError(null);
    startTransition(async () => {
      const result = await action();
      if (!result.ok) {
        setError(result.error);
        return;
      }
      toast.add({ type: "success", title: success });
      onDone?.();
    });
  }
  return { pending, error, run };
}

function Refusal({ error }: { error: string | null }) {
  return (
    <div role="alert">
      {error ? <InlineAlert tone="error">{error}</InlineAlert> : null}
    </div>
  );
}

export function StatementDetailView({
  statement,
  source,
  accounts,
  secrets,
}: {
  statement: StatementDetail;
  /** Null once the sender was removed. */
  source: StatementSourceView | null;
  accounts: AccountChoice[];
  secrets: SecretOption[];
}) {
  const top = useRef<HTMLHeadingElement>(null);
  const checked = statement.status === "checked";
  const groups = groupLines(statement.lines);
  const toReview = groups.added.some(
    (l) => l.transaction?.status === "needs_review",
  );
  // A decided line leaves its section, so focus goes back to the top.
  const decided = () => top.current?.focus();

  return (
    <div className="space-y-6">
      <section className="surface space-y-2 rounded-2xl p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <h2
            ref={top}
            tabIndex={-1}
            className="min-w-0 flex-1 basis-48 text-base font-semibold tracking-tight wrap-anywhere outline-none"
          >
            {statementTitle(statement)}
          </h2>
          <StatementStatusPill status={statement.status} />
        </div>
        <p className="text-xs text-muted-foreground wrap-anywhere">
          {[
            periodText(statement.periodStart, statement.periodEnd),
            statement.fileName,
            statement.sender,
            `Received ${formatDayWithYear(statement.receivedDay)}`,
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
        {checked ? <CheckAgain id={statement.id} /> : null}
      </section>

      {checked && statement.balanceCheckInPeriod ? (
        <InlineAlert tone="warning">
          This period has a balance check. Confirming an added line may count
          that money twice.
        </InlineAlert>
      ) : null}

      {statement.status === "reading" ? (
        <p role="status" className="text-sm text-muted-foreground">
          Reading it now. This page updates by itself.
        </p>
      ) : checked ? null : (
        <Problem
          statement={statement}
          source={source}
          accounts={accounts}
          secrets={secrets}
        />
      )}

      {groups.choose.length > 0 ? (
        <Section
          title="Choose what these are"
          note="These lines aren’t tied to a transaction yet."
        >
          {groups.choose.map((line) => (
            <ChoiceLine
              key={line.id}
              line={line}
              statementId={statement.id}
              onDone={decided}
            />
          ))}
        </Section>
      ) : null}

      {groups.added.length > 0 ? (
        <Section
          title="Added"
          note="Added lines wait for your review."
          action={
            toReview && statement.accountId ? (
              <Link
                href={reviewHref(statement.accountId)}
                className={buttonVariants({ variant: "outline" })}
              >
                Review
              </Link>
            ) : null
          }
        >
          {groups.added.map((line) => (
            <Line key={line.id} line={line}>
              {line.transaction?.status === "needs_review" ? (
                <StatusPill tone="amber">Needs review</StatusPill>
              ) : line.transaction?.status === "ignored" ? (
                <StatusPill tone="slate">Ignored</StatusPill>
              ) : null}
            </Line>
          ))}
        </Section>
      ) : null}

      {statement.booksOnly.length > 0 ? (
        <Section title="In your books, not on the statement">
          {statement.booksOnly.map((tx) => (
            <li key={tx.id} className="px-4 py-3">
              <Entry
                text={tx.description}
                day={tx.day}
                amount={formatMoney(tx.amount, tx.currency)}
                detail={[
                  tx.accountName,
                  tx.mayBeNext && "May be on the next statement",
                ]}
              />
            </li>
          ))}
        </Section>
      ) : null}

      <Folded title="Matched" lines={groups.matched} />
      <Folded
        title="From before you added this account"
        lines={groups.beforeTracking}
      />
      {groups.dismissed.length > 0 ? (
        <Folded
          title="Dismissed"
          lines={groups.dismissed}
          render={(line) => (
            <AddDismissed key={line.id} line={line} onDone={decided} />
          )}
        />
      ) : null}

      <Link
        href={STATEMENTS_HREF}
        className={cn(buttonVariants({ variant: "ghost" }), "-ml-2")}
      >
        All statements
      </Link>
    </div>
  );
}

function CheckAgain({ id }: { id: string }) {
  const { pending, error, run } = useAction();
  return (
    <div className="space-y-2">
      <Button
        variant="outline"
        className="gap-1.5"
        loading={pending}
        onClick={() =>
          run(
            () => recheckStatementAction(id),
            "Compared with your books again",
          )
        }
      >
        <RotateCw />
        Check again
      </Button>
      <Refusal error={error} />
    </div>
  );
}

/** Why a statement wasn't checked, and the fix for it. */
function Problem({
  statement,
  source,
  accounts,
  secrets,
}: {
  statement: StatementDetail;
  source: StatementSourceView | null;
  accounts: AccountChoice[];
  secrets: SecretOption[];
}) {
  const id = useId();
  const { pending, error, run } = useAction();
  const [secretId, setSecretId] = useState(source?.secretId ?? "");
  const [accountId, setAccountId] = useState("");
  const fix = fixFor(statement.status, source);
  const waiting =
    (fix === "account" && !accountId) ||
    (fix === "password" && secretId === NEW_SECRET);

  return (
    <section className="surface space-y-3 rounded-2xl p-4 sm:p-5">
      <p className="text-sm text-pretty wrap-anywhere">
        {statement.error ?? "No reason was recorded."}
      </p>
      {fix === "password" ? (
        <SecretPicker
          secrets={secrets}
          value={secretId}
          onChange={setSecretId}
          emptyLabel="Choose a secret"
          disabled={pending}
        />
      ) : fix === "account" ? (
        <AccountField
          id={`${id}-account`}
          label="Account"
          accounts={accounts}
          extra={[{ value: "", label: "Choose an account" }]}
          value={accountId}
          onValueChange={setAccountId}
          disabled={pending}
        />
      ) : null}
      {fix ? (
        <Button
          loading={pending}
          disabled={pending || waiting}
          onClick={() =>
            run(
              () =>
                retryStatement({
                  id: statement.id,
                  accountId: fix === "account" ? accountId : undefined,
                  secretId:
                    fix === "password" ? secretId || undefined : undefined,
                }),
              "Reading it again",
            )
          }
        >
          {fix === "retry" ? "Try again" : "Read again"}
        </Button>
      ) : (
        <p className="text-sm text-muted-foreground">
          Its sender was removed, so it can’t be read again.
        </p>
      )}
      <Refusal error={error} />
    </section>
  );
}

function Section({
  title,
  note,
  action,
  children,
}: {
  title: string;
  note?: string;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-48 flex-1">
          <h2 id={id} className="text-base font-semibold">
            {title}
          </h2>
          {note ? (
            <p className="text-xs text-muted-foreground text-pretty">{note}</p>
          ) : null}
        </div>
        {action}
      </div>
      <ul className="surface divide-y divide-border/70 overflow-hidden rounded-2xl">
        {children}
      </ul>
    </section>
  );
}

/** One dated amount, from the statement or from the books. */
function Entry({
  text,
  day,
  amount,
  detail = [],
}: {
  text: string;
  day: string;
  amount: string;
  detail?: (string | false | null)[];
}) {
  return (
    <div className="flex items-start justify-between gap-3">
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium wrap-anywhere">
          {text || "No description"}
        </p>
        <p className="text-xs text-muted-foreground wrap-anywhere">
          {[formatDayWithYear(day), ...detail].filter(Boolean).join(" · ")}
        </p>
      </div>
      <p className="shrink-0 text-sm font-semibold tabular-nums">{amount}</p>
    </div>
  );
}

const amountOf = (line: StatementLineView) =>
  `${formatMoney(line.amount)} ${line.direction === "debit" ? "out" : "in"}`;

function Line({
  line,
  children,
}: {
  line: StatementLineView;
  children?: React.ReactNode;
}) {
  return (
    <li className="space-y-2 px-4 py-3">
      <Entry
        text={line.description}
        day={line.day}
        amount={amountOf(line)}
        detail={[line.reference && `Ref ${line.reference}`]}
      />
      {children}
    </li>
  );
}

function ChoiceLine({
  line,
  statementId,
  onDone,
}: {
  line: StatementLineView;
  statementId: string;
  onDone: () => void;
}) {
  const { pending, error, run } = useAction();
  const lost = line.outcome !== "unclear";
  const named = `${line.description}, ${amountOf(line)}`;
  const resolve = (
    choice: { transactionId: string } | { action: "add" | "dismiss" },
    success: string,
  ) =>
    run(
      () => resolveStatementLine({ lineId: line.id, ...choice }),
      success,
      onDone,
    );

  return (
    <Line line={line}>
      {line.candidates.length > 0 ? (
        <ul aria-label="Could be" className="space-y-2">
          {line.candidates.map((tx) => (
            <Candidate
              key={tx.id}
              tx={tx}
              disabled={pending}
              onChoose={() => resolve({ transactionId: tx.id }, "Line matched")}
            />
          ))}
        </ul>
      ) : (
        <p className="text-xs text-muted-foreground text-pretty">
          {lost
            ? "The transaction for this line was deleted."
            : "No recorded transaction to choose. Check again to compare it with your books."}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          size="sm"
          disabled={pending}
          aria-label={`Add as new: ${named}`}
          onClick={() => resolve({ action: "add" }, "Added for your review")}
        >
          Add as new
        </Button>
        <Button
          variant="ghost"
          size="sm"
          disabled={pending}
          aria-label={`Dismiss: ${named}`}
          onClick={() => resolve({ action: "dismiss" }, "Line dismissed")}
        >
          Dismiss
        </Button>
        {!lost && line.candidates.length === 0 ? (
          <Button
            variant="ghost"
            size="sm"
            disabled={pending}
            onClick={() =>
              run(
                () => recheckStatementAction(statementId),
                "Compared with your books again",
              )
            }
          >
            Check again
          </Button>
        ) : null}
      </div>
      <p aria-live="polite" className="sr-only">
        {pending ? "Saving…" : ""}
      </p>
      <Refusal error={error} />
    </Line>
  );
}

function Candidate({
  tx,
  disabled,
  onChoose,
}: {
  tx: StatementTransaction;
  disabled: boolean;
  onChoose: () => void;
}) {
  return (
    <li className="space-y-2 rounded-xl bg-muted/50 p-3">
      <Entry
        text={tx.description}
        day={tx.day}
        amount={formatMoney(tx.amount, tx.currency)}
        detail={[tx.accountName]}
      />
      <Button
        variant="outline"
        size="sm"
        disabled={disabled}
        aria-label={`This is it: ${tx.description}, ${formatDayWithYear(tx.day)}`}
        onClick={onChoose}
      >
        This is it
      </Button>
    </li>
  );
}

/** A dismissal can be taken back by adding the line after all. */
function AddDismissed({
  line,
  onDone,
}: {
  line: StatementLineView;
  onDone: () => void;
}) {
  const { pending, error, run } = useAction();
  return (
    <Line line={line}>
      <Button
        variant="outline"
        size="sm"
        loading={pending}
        aria-label={`Add as new: ${line.description}, ${amountOf(line)}`}
        onClick={() =>
          run(
            () => resolveStatementLine({ lineId: line.id, action: "add" }),
            "Added for your review",
            onDone,
          )
        }
      >
        Add as new
      </Button>
      <Refusal error={error} />
    </Line>
  );
}

function Folded({
  title,
  lines,
  render = (line) => <Line key={line.id} line={line} />,
}: {
  title: string;
  lines: StatementLineView[];
  render?: (line: StatementLineView) => React.ReactNode;
}) {
  if (lines.length === 0) return null;
  return (
    <Collapsible className="surface overflow-hidden rounded-2xl">
      <CollapsibleTrigger className="group/fold flex min-h-12 w-full items-center justify-between gap-3 px-4 py-2 text-left text-sm font-semibold hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/30 focus-visible:outline-none focus-visible:ring-inset">
        <span>
          {title} ({lines.length})
        </span>
        <ChevronDown
          aria-hidden="true"
          className="size-4 shrink-0 text-muted-foreground transition-transform group-data-[panel-open]/fold:rotate-180"
        />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <ul className="divide-y divide-border/70 border-t border-border/70">
          {lines.map(render)}
        </ul>
      </CollapsibleContent>
    </Collapsible>
  );
}
