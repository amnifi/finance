"use client";

import { ChevronDown, RotateCw } from "lucide-react";
import Link from "next/link";
import {
  Children,
  startTransition as startUpdate,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useTransition,
} from "react";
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
  skipStatement,
} from "../mail/statement-actions";
import type { AccountChoice } from "./account-select";
import { AccountField } from "./form-dialog";
import { SECRETS_HREF, STATEMENTS_HREF } from "./mail-tabs";
import { type SecretOption, SecretPicker } from "./secret-form";
import { RefreshWhileReading, StatementStatusPill } from "./statement-list";
import { StatementPages } from "./statement-pages";
import { StatementReadingView } from "./statement-reading";
import {
  attempt,
  balanceLabels,
  fixFor,
  focusAfter,
  focusLost,
  groupLines,
  isReading,
  type LineAction,
  periodText,
  problemShown,
  problemText,
  retryBlocked,
  reviewHref,
  sidedAmount,
  statementTitle,
} from "./statement-view";

/**
 * Runs one action: a pending flag, the refusal to show, a toast when done.
 * `onSettled` runs once the page shows the result, so focus can be placed.
 */
function useAction() {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  function run(
    action: () => Promise<ActionResult>,
    success: string,
    onSettled?: (ok: boolean) => void,
  ) {
    setError(null);
    startTransition(async () => {
      const result = await attempt(action);
      if (result.ok) toast.add({ type: "success", title: success });
      else setError(result.error);
      // With the refreshed page's update, so it lands in the same render.
      if (onSettled) startUpdate(() => onSettled(result.ok));
    });
  }
  return { pending, error, run };
}

function Refusal({ error }: { error: string | null }) {
  return error ? <InlineAlert tone="error">{error}</InlineAlert> : null;
}

/** How long a read takes before another try is offered. */
const SLOW_MS = 60_000;

const lineDomId = (id: string) => `statement-line-${id}`;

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
  const rows = useMemo(() => [statement], [statement]);
  const groups = groupLines(statement.lines);
  const toReview = groups.added.some(
    (l) => l.transaction?.status === "needs_review",
  );
  const choices = useRef<HTMLHeadingElement>(null);
  // Kept once the last line is decided, so focus has somewhere to stay.
  const [allDone, setAllDone] = useState(false);
  const [acted, setActed] = useState<LineAction | "retried" | null>(null);
  // Set after a minute of reading, to offer another try; a retry starts over.
  const [slow, setSlow] = useState(false);
  const [retries, setRetries] = useState(0);
  const reading = isReading(statement);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a retry restarts the wait.
  useEffect(() => {
    setSlow(false);
    if (!reading) return;
    const timer = window.setTimeout(() => setSlow(true), SLOW_MS);
    return () => window.clearTimeout(timer);
  }, [reading, retries]);
  const problem = problemShown(
    statement,
    fixFor(statement.status, source, statement.mailboxRemoved),
    slow,
  );
  const chooseIds = groups.choose.map((l) => l.id);
  const dismissedIds = groups.dismissed.map((l) => l.id);

  // When a button took itself or its line away, focus moves to a neighbour,
  // unless the person has put it somewhere else meanwhile.
  useEffect(() => {
    if (!acted) return;
    const target =
      acted === "retried"
        ? ({ to: "title" } as const)
        : focusAfter(acted, { choose: chooseIds, dismissed: dismissedIds });
    // The section has to be drawn again before its heading can be focused.
    if (target.to === "choices" && !choices.current) return setAllDone(true);
    if (focusLost()) {
      const element =
        target.to === "line"
          ? document.getElementById(lineDomId(target.id))
          : target.to === "choices"
            ? choices.current
            : top.current;
      element?.focus();
    }
    setActed(null);
  });
  const settled = (from: LineAction["from"], line: string) => () =>
    setActed({
      from,
      line,
      order: from === "choose" ? chooseIds : dismissedIds,
    });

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
          <StatementStatusPill
            status={statement.status}
            sourceId={statement.sourceId}
            mailboxRemoved={statement.mailboxRemoved}
          />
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
        <Balances
          statement={statement}
          type={accounts.find((a) => a.id === statement.accountId)?.type}
        />
        {checked ? <CheckAgain id={statement.id} /> : null}
      </section>

      {checked && statement.balanceCheckInPeriod ? (
        <InlineAlert tone="warning">
          This period has a balance check. Confirming an added line may count
          that money twice.
        </InlineAlert>
      ) : null}

      {isReading(statement) ? (
        <p role="status" className="text-sm text-muted-foreground">
          Reading it now. This page updates by itself.
        </p>
      ) : null}

      {problem ? (
        <Problem
          statement={statement}
          source={source}
          accounts={accounts}
          secrets={secrets}
          onRetried={() => {
            // Now, so the button has gone by the time focus is placed.
            setSlow(false);
            setRetries((n) => n + 1);
            setActed("retried");
          }}
        />
      ) : null}

      {isReading(statement) ? null : <StatementPages id={statement.id} />}

      {statement.reading ? (
        <StatementReadingView reading={statement.reading} />
      ) : null}

      <RefreshWhileReading statements={rows} />

      {groups.choose.length > 0 || allDone ? (
        <Section
          title="Choose what these are"
          headingRef={choices}
          note={
            groups.choose.length > 0
              ? "These lines aren’t tied to a transaction yet."
              : "Nothing left to choose."
          }
        >
          {groups.choose.map((line) => (
            <ChoiceLine
              key={line.id}
              line={line}
              statementId={statement.id}
              onSettled={settled("choose", line.id)}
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
                amount={sidedAmount(tx.amount, tx.direction, tx.currency)}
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
            <AddDismissed
              key={line.id}
              line={line}
              onSettled={settled("dismissed", line.id)}
            />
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

/** What the statement itself says the balances were. */
function Balances({
  statement: { opening, closing },
  type,
}: {
  statement: StatementDetail;
  type: AccountChoice["type"] | undefined;
}) {
  const amounts = [opening, closing];
  if (opening === null && closing === null) return null;
  return (
    <dl className="flex flex-wrap gap-x-6 gap-y-1">
      {balanceLabels(type).map((label, i) => {
        const amount = amounts[i];
        return amount === null ? null : (
          <div key={label}>
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="text-sm font-semibold tabular-nums">
              {formatMoney(amount)}
            </dd>
          </div>
        );
      })}
    </dl>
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
      <p className="text-xs text-muted-foreground text-pretty">
        Lines with nothing recorded may be added for your review.
      </p>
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
  onRetried,
}: {
  statement: StatementDetail;
  source: StatementSourceView | null;
  accounts: AccountChoice[];
  secrets: SecretOption[];
  onRetried: () => void;
}) {
  const id = useId();
  const { pending, error, run } = useAction();
  const [secretId, setSecretId] = useState(source?.secretId ?? "");
  const [accountId, setAccountId] = useState("");
  const fix = fixFor(statement.status, source, statement.mailboxRemoved);
  // An account of a PDF that holds several, which the app may not have.
  const unknown = statement.status === "needs_account" && statement.accountHint;
  // A button disabled while running drops focus, so a refusal gives it back.
  const button = useRef<HTMLButtonElement>(null);
  const refused = useRef(false);
  useEffect(() => {
    if (pending || !refused.current) return;
    refused.current = false;
    if (focusLost()) button.current?.focus();
  });
  return (
    <section className="surface space-y-3 rounded-2xl p-4 sm:p-5">
      <p className="text-sm text-pretty wrap-anywhere">
        {isReading(statement)
          ? "Taking a long time?"
          : problemText(
              { ...statement, sourceId: source ? statement.sourceId : null },
              undefined,
              source?.enabled === false,
            )}
      </p>
      {fix === "password" && source?.secretId ? (
        <p className="text-sm text-muted-foreground text-pretty">
          Wrong password?{" "}
          <Link
            href={SECRETS_HREF}
            className="inline-flex items-center font-medium text-accent-foreground underline pointer-coarse:min-h-11"
          >
            Replace it under Secrets
          </Link>
        </p>
      ) : null}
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
      {fix === "account" ? (
        <p className="text-xs text-muted-foreground text-pretty">
          This choice counts for this statement only.
          {unknown
            ? " Skipping also skips this account in the sender’s other statements."
            : ""}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {fix ? (
          <Button
            ref={button}
            loading={pending}
            disabled={
              pending ||
              retryBlocked(fix, {
                secretId,
                accountId,
                senderSecretId: source?.secretId ?? null,
              })
            }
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
                // Success moves focus on; a refusal returns it to the button.
                (ok) => {
                  if (ok) onRetried();
                  else refused.current = true;
                },
              )
            }
          >
            {fix === "retry" ? "Try again" : "Read again"}
          </Button>
        ) : null}
        {unknown ? (
          <>
            <Link
              href="/app/finance/accounts"
              className={buttonVariants({ variant: "outline" })}
            >
              Add account
            </Link>
            <Button
              variant="ghost"
              disabled={pending}
              onClick={() =>
                run(
                  () => skipStatement(statement.id),
                  "Account skipped",
                  (ok) => {
                    if (ok) onRetried();
                    else refused.current = true;
                  },
                )
              }
            >
              Skip this account
            </Button>
          </>
        ) : null}
      </div>
      <Refusal error={error} />
    </section>
  );
}

function Section({
  title,
  note,
  action,
  headingRef,
  children,
}: {
  headingRef?: React.Ref<HTMLHeadingElement>;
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
          <h2
            ref={headingRef}
            id={id}
            tabIndex={headingRef ? -1 : undefined}
            className="text-base font-semibold outline-none"
          >
            {title}
          </h2>
          {note ? (
            <p className="text-xs text-muted-foreground text-pretty">{note}</p>
          ) : null}
        </div>
        {action}
      </div>
      {Children.count(children) > 0 ? (
        <ul className="surface divide-y divide-border/70 overflow-hidden rounded-2xl">
          {children}
        </ul>
      ) : null}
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
  sidedAmount(line.amount, line.direction);

function Line({
  line,
  focusable = false,
  children,
}: {
  focusable?: boolean;
  line: StatementLineView;
  children?: React.ReactNode;
}) {
  return (
    <li
      id={focusable ? lineDomId(line.id) : undefined}
      tabIndex={focusable ? -1 : undefined}
      className="space-y-2 px-4 py-3 outline-none focus-visible:ring-3 focus-visible:ring-ring/30 focus-visible:ring-inset"
    >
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
  onSettled,
}: {
  line: StatementLineView;
  statementId: string;
  onSettled: () => void;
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
      onSettled,
    );

  return (
    <Line line={line} focusable>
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
            : "No recorded transaction to choose. Check again to compare it with your books; lines with nothing recorded are then added for your review."}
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
                onSettled,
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
        amount={sidedAmount(tx.amount, tx.direction, tx.currency)}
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
  onSettled,
}: {
  line: StatementLineView;
  onSettled: () => void;
}) {
  const { pending, error, run } = useAction();
  return (
    <Line line={line} focusable>
      <Button
        variant="outline"
        size="sm"
        loading={pending}
        aria-label={`Add as new: ${line.description}, ${amountOf(line)}`}
        onClick={() =>
          run(
            () => resolveStatementLine({ lineId: line.id, action: "add" }),
            "Added for your review",
            onSettled,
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
