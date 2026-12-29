"use client";

import { ArrowLeft, Receipt, RotateCw, Sparkles } from "lucide-react";
import Link from "next/link";
import {
  Children,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useTransition,
} from "react";
import { IconTile, StatusPill } from "@/components/brand/primitives";
import { Button, buttonVariants } from "@/components/ui/button";
import { formatDayWithYear, formatMoney } from "@/lib/finance/model";
import {
  type AiPick,
  heldPicks,
  leftoversOf,
  type Option,
} from "@/lib/finance/statement-leftovers";
import type {
  StatementDetail,
  StatementLineView,
  StatementSourceView,
  StatementTransaction,
} from "@/lib/finance/statement-queries";
import { cn } from "@/lib/utils";
import { setTransactionStatus } from "../actions";
import {
  recheckStatementAction,
  resolveStatementLine,
  retryStatement,
  skipStatement,
  suggestStatementFixes,
} from "../automation/statement-actions";
import type { AccountChoice } from "./account-select";
import { AccountField } from "./form-dialog";
import { SECRETS_HREF, STATEMENTS_HREF } from "./mail-tabs";
import { type SecretOption, SecretPicker } from "./secret-form";
import { DeleteStatement } from "./statement-delete";
import { BooksOnlyRow, KeptEntries } from "./statement-entry-fix";
import {
  ReconciliationPill,
  RefreshWhileReading,
  StatementStatusPill,
} from "./statement-list";
import { StatementPages } from "./statement-pages";
import { AiReason, Entry, Fold, Refusal, useAction } from "./statement-parts";
import { StatementReadingView } from "./statement-reading";
import {
  attempt,
  BOOKS_ONLY_ID,
  balanceLabels,
  booksText,
  canDelete,
  compareText,
  confirmMove,
  effectText,
  entryHref,
  fixFor,
  focusAfter,
  focusLost,
  groupLines,
  isReading,
  type LineAction,
  periodText,
  problemShown,
  problemText,
  reconciliationState,
  retryBlocked,
  reviewHref,
  sidedAmount,
  statementNamed,
  statementTitle,
} from "./statement-view";

/** How long a read takes before another try is offered. */
const SLOW_MS = 60_000;

/** Where the page's summary links to. */
const CHOOSE_ID = "lines-to-match";
const MISSING_ID = "missing-from-finance";

const lineDomId = (id: string) => `statement-line-${id}`;

export function StatementDetailView({
  statement,
  source,
  accounts,
  secrets,
  aiReady,
}: {
  aiReady: boolean;
  statement: StatementDetail;
  /** Null once the rule was removed. */
  source: StatementSourceView | null;
  accounts: AccountChoice[];
  secrets: SecretOption[];
}) {
  const top = useRef<HTMLHeadingElement>(null);
  const checked = statement.status === "checked";
  const rows = useMemo(() => [statement], [statement]);
  const linked = statement.lines.filter((line) => line.issue);
  const groups = groupLines(statement.lines.filter((line) => !line.issue));
  const leftovers = useMemo(() => leftoversOf(statement), [statement]);
  const [picks, setPicks] = useState<AiPick[]>([]);
  // Looked up again as the books change, so a stale pick is never shown.
  const held = heldPicks(leftovers, picks);
  const fuelLines = new Set(
    statement.booksOnly.flatMap((entry) => entry.fuelPair?.lineId ?? []),
  );
  const toConfirm = groups.added.filter(
    (line) => line.transaction?.status === "needs_review",
  );
  const settledAdded = groups.added.filter(
    (line) => line.transaction?.status !== "needs_review",
  );
  const standing = {
    status: statement.status,
    sourceId: statement.sourceId,
    mailboxRemoved: statement.mailboxRemoved,
    counts: statement.counts,
    lost: statement.lost,
    booksOnly:
      statement.accountId && statement.periodStart
        ? statement.booksOnly.length
        : null,
  };
  const state = reconciliationState(standing);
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
      <header className="space-y-2">
        <Link
          href={STATEMENTS_HREF}
          className={buttonVariants({
            variant: "ghost",
            size: "sm",
            className: "-ml-2 min-h-11 px-2 text-muted-foreground",
          })}
        >
          <ArrowLeft />
          All statements
        </Link>
        <div className="flex flex-wrap items-start justify-between gap-2">
          <h2
            ref={top}
            tabIndex={-1}
            className="min-w-0 flex-1 basis-48 text-xl font-semibold tracking-tight wrap-anywhere outline-none"
          >
            {statementTitle(statement)}
          </h2>
          {checked ? (
            <ReconciliationPill state={state} />
          ) : (
            <StatementStatusPill
              status={statement.status}
              sourceId={statement.sourceId}
              mailboxRemoved={statement.mailboxRemoved}
            />
          )}
        </div>
        <p className="text-xs text-muted-foreground wrap-anywhere">
          {[
            periodText(statement.periodStart, statement.periodEnd),
            statement.fileName,
            statement.ruleName,
            `Received ${formatDayWithYear(statement.receivedDay)}`,
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
      </header>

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

      <RefreshWhileReading statements={rows} />

      {checked ? (
        <section
          aria-labelledby="statement-result"
          className="space-y-3 rounded-2xl border border-border bg-card p-4 md:p-5"
        >
          <div>
            <h2
              id="statement-result"
              className="text-base font-semibold tracking-tight"
            >
              {state === "reconciled"
                ? "Reconciled"
                : state === "unresolved"
                  ? "Left to resolve"
                  : "Can’t be compared"}
            </h2>
            <p className="text-xs text-muted-foreground text-pretty">
              {state === "reconciled"
                ? "Nothing is left to decide on this statement."
                : "The PDF’s totals add up. The comparison with Finance is still open."}
            </p>
          </div>
          {state === "unresolved" ? (
            <ul className="divide-y divide-border">
              <Jump
                href={`#${CHOOSE_ID}`}
                label="Lines to match"
                count={groups.choose.length}
              />
              <Jump
                href="#linked-review"
                label="Linked entries to review"
                count={linked.length}
              />
              <Jump
                href={`#${MISSING_ID}`}
                label="Missing from Finance, added for review"
                count={toConfirm.length}
              />
              <Jump
                href={`#${BOOKS_ONLY_ID}`}
                label="Only in Finance"
                count={statement.booksOnly.length}
              />
            </ul>
          ) : null}
          <Balances
            statement={statement}
            type={accounts.find((a) => a.id === statement.accountId)?.type}
          />
        </section>
      ) : null}

      {aiReady && leftovers.length > 0 ? (
        <AskAi
          statementId={statement.id}
          open={leftovers.length}
          found={held.size}
          onPicks={setPicks}
        />
      ) : null}

      {groups.choose.length > 0 || allDone ? (
        <Section
          anchor={CHOOSE_ID}
          title="Lines to match"
          headingRef={choices}
          separateRows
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
              pick={held.get(line.id)}
              statementId={statement.id}
              account={statement.accountName}
              onSettled={settled("choose", line.id)}
            />
          ))}
        </Section>
      ) : null}

      {linked.length > 0 ? (
        <Section
          anchor="linked-review"
          title="Linked entries to review"
          note="Check the linked transaction against the bank line before making changes."
        >
          {linked.map((line) =>
            line.transaction ? (
              <Line key={line.id} line={line}>
                <div className="space-y-1">
                  <p className="text-sm font-medium">{line.issue}</p>
                  <p className="text-sm break-words">
                    {line.transaction.description} ·{" "}
                    {line.transaction.accountName} ·{" "}
                    {sidedAmount(
                      line.transaction.amount,
                      line.transaction.direction,
                      line.transaction.currency,
                    )}
                  </p>
                  <Link
                    href={entryHref(line.transaction)}
                    className="inline-flex min-h-11 items-center text-sm underline"
                  >
                    Review in Transactions
                  </Link>
                </div>
              </Line>
            ) : null,
          )}
        </Section>
      ) : null}
      {toConfirm.length > 0 ? (
        <Section
          anchor={MISSING_ID}
          title="Missing from Finance"
          note="The bank has these and Finance didn’t. Each was added and waits for you to confirm it."
          action={
            statement.accountId ? (
              <Link
                href={reviewHref(statement.accountId)}
                className={buttonVariants({
                  variant: "outline",
                  size: "lg",
                  className: "min-h-11",
                })}
              >
                Review
              </Link>
            ) : null
          }
        >
          {toConfirm.map((line) =>
            line.transaction ? (
              <Line key={line.id} line={line}>
                {fuelLines.has(line.id) ? (
                  <a
                    className="inline-flex min-h-11 items-center text-sm underline"
                    href={`#fuel-${line.id}`}
                  >
                    Possible fuel duplicate. Review before confirming
                  </a>
                ) : (
                  <ConfirmAdded
                    line={line}
                    tx={line.transaction}
                    statement={statement}
                    onSettled={() => setActed("retried")}
                  />
                )}
              </Line>
            ) : null,
          )}
        </Section>
      ) : null}

      {statement.booksOnly.length > 0 ? (
        <Section
          anchor={BOOKS_ONLY_ID}
          title="Only in Finance"
          note="Match each to the bank’s lines, correct it, keep it or delete it. The bank’s lines never change."
        >
          {statement.booksOnly.map((tx) => (
            <BooksOnlyRow
              key={tx.id}
              entry={tx}
              statement={statement}
              pick={held.get(tx.id)}
              onSettled={() => setActed("retried")}
            />
          ))}
        </Section>
      ) : null}
      <KeptEntries statementId={statement.id} entries={statement.kept} />
      <Folded
        title="Added"
        lines={settledAdded}
        render={(line) => (
          <Line key={line.id} line={line}>
            {line.transaction?.status === "ignored" ? (
              <StatusPill tone="slate">Ignored</StatusPill>
            ) : null}
          </Line>
        )}
      />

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

      {statement.reading ? (
        <StatementReadingView reading={statement.reading} />
      ) : null}
      {!reading ? <StatementPages id={statement.id} /> : null}
      {!checked &&
      (statement.opening !== null || statement.closing !== null) ? (
        <Balances
          statement={statement}
          type={accounts.find((a) => a.id === statement.accountId)?.type}
        />
      ) : null}
      {checked || canDelete(statement) ? (
        <section className="space-y-3 rounded-2xl border border-border bg-card p-4 md:p-5">
          <h2 className="text-base font-semibold tracking-tight">
            Statement details
          </h2>
          {checked ? <CheckAgain id={statement.id} /> : null}
          {canDelete(statement) ? (
            <DeleteStatement
              statement={statement}
              named={statementNamed(statement)}
              onPage
            />
          ) : null}
        </section>
      ) : null}
    </div>
  );
}

/** One kind of thing left to resolve, and the way to it. */
function Jump({
  href,
  label,
  count,
}: {
  href: string;
  label: string;
  count: number;
}) {
  return count === 0 ? null : (
    <li>
      <a
        href={href}
        className="flex min-h-11 items-center justify-between gap-3 text-sm font-medium underline-offset-4 hover:underline focus-visible:ring-3 focus-visible:ring-ring/30 focus-visible:outline-none"
      >
        <span>{label}</span>
        <span className="font-semibold tabular-nums">{count}</span>
      </a>
    </li>
  );
}

/** What the statement itself says the balances were. */
function Balances({
  statement,
  type,
}: {
  statement: StatementDetail;
  type: AccountChoice["type"] | undefined;
}) {
  const { opening, closing } = statement;
  const amounts = [opening, closing];
  const books = booksText(statement.balance, statement);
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
      {books ? (
        <div>
          <dt className="text-xs text-muted-foreground">{books.label}</dt>
          <dd className="text-sm font-semibold tabular-nums">
            {books.books}{" "}
            <span
              className={cn(
                "text-xs font-medium",
                books.agrees ? "text-muted-foreground" : "text-destructive",
              )}
            >
              {books.note}
            </span>
          </dd>
        </div>
      ) : null}
    </dl>
  );
}

function CheckAgain({ id }: { id: string }) {
  const { pending, error, run } = useAction();
  return (
    <div className="space-y-2">
      <Button
        variant="outline"
        className="min-h-11 gap-1.5"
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
    <section className="space-y-3 rounded-2xl border border-border bg-card p-4 md:p-5">
      <h2 className="text-base font-semibold tracking-tight">
        {fix === "password" ? "Open this statement" : "Statement status"}
      </h2>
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
            className="inline-flex min-h-11 items-center font-medium text-accent-foreground underline"
          >
            Manage PDF passwords
          </Link>
        </p>
      ) : null}
      {fix === "password" ? (
        <SecretPicker
          secrets={secrets}
          value={secretId}
          onChange={setSecretId}
          emptyLabel="Choose a PDF password"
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
            ? " Skipping also skips this account in the rule’s other statements."
            : ""}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {fix ? (
          <Button
            ref={button}
            variant="accent"
            size="lg"
            loading={pending}
            disabled={
              pending ||
              retryBlocked(fix, {
                secretId,
                accountId,
                ruleSecretId: source?.secretId ?? null,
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
            {fix === "password"
              ? "Check again"
              : fix === "retry"
                ? "Try again"
                : "Read again"}
          </Button>
        ) : null}
        {unknown ? (
          <>
            <Link
              href="/app/finance/accounts"
              className={buttonVariants({ variant: "outline", size: "lg" })}
            >
              Add account
            </Link>
            <Button
              variant="ghost"
              size="lg"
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
  anchor,
  separateRows = false,
  children,
}: {
  /** What a link to this section names. */
  anchor?: string;
  headingRef?: React.Ref<HTMLHeadingElement>;
  title: string;
  note?: string;
  action?: React.ReactNode;
  separateRows?: boolean;
  children: React.ReactNode;
}) {
  const id = useId();
  return (
    <section
      id={anchor}
      aria-labelledby={id}
      className="scroll-mt-20 space-y-2"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex-1 basis-48">
          <h2
            ref={headingRef}
            id={id}
            tabIndex={headingRef ? -1 : undefined}
            className="text-base font-semibold tracking-tight outline-none"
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
        <ul
          className={
            separateRows
              ? "space-y-3"
              : "divide-y divide-border overflow-hidden rounded-2xl border border-border bg-card"
          }
        >
          {children}
        </ul>
      ) : null}
    </section>
  );
}

const amountOf = (line: StatementLineView) =>
  sidedAmount(line.amount, line.direction);

function Line({
  line,
  focusable = false,
  review = false,
  account,
  children,
}: {
  focusable?: boolean;
  review?: boolean;
  account?: string | null;
  line: StatementLineView;
  children?: React.ReactNode;
}) {
  return (
    <li
      id={focusable ? lineDomId(line.id) : undefined}
      tabIndex={focusable ? -1 : undefined}
      className={cn(
        "outline-none focus-visible:ring-3 focus-visible:ring-ring/30 focus-visible:ring-inset",
        review
          ? "space-y-4 rounded-2xl border border-border bg-card p-4 md:p-5"
          : "space-y-2 px-4 py-3",
      )}
    >
      <Entry
        text={line.description}
        day={line.day}
        amount={amountOf(line)}
        detail={[account ?? null, line.reference && `Ref ${line.reference}`]}
      />
      {children}
    </li>
  );
}

/** An added line waiting for review, confirmed here with its effect shown. */
function ConfirmAdded({
  line,
  tx,
  statement,
  onSettled,
}: {
  line: StatementLineView;
  tx: StatementTransaction;
  statement: StatementDetail;
  onSettled: () => void;
}) {
  const { pending, error, run } = useAction();
  const effect = effectText(statement.balance, statement, confirmMove(tx));
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <StatusPill tone="amber">Needs review</StatusPill>
        <Button
          variant="outline"
          size="sm"
          className="min-h-11"
          loading={pending}
          aria-label={`Confirm: ${line.description}, ${amountOf(line)}`}
          onClick={() =>
            run(
              () => setTransactionStatus(tx.id, "confirmed"),
              "Confirmed",
              (ok) => ok && onSettled(),
            )
          }
        >
          Confirm
        </Button>
      </div>
      {effect ? (
        <p className="text-xs text-muted-foreground text-pretty">{effect}</p>
      ) : null}
      <Refusal error={error} />
    </>
  );
}

/** Asks the AI about what no rule could place. It only ever suggests. */
function AskAi({
  statementId,
  open,
  found,
  onPicks,
}: {
  statementId: string;
  /** How many things there are to ask about. */
  open: number;
  /** How many suggestions show now. */
  found: number;
  onPicks: (picks: AiPick[]) => void;
}) {
  const [asking, startAsking] = useTransition();
  const [error, setError] = useState<string | null>(null);
  /** How many it suggested last time; null before it is asked. */
  const [given, setGiven] = useState<number | null>(null);
  const ask = () => {
    setError(null);
    startAsking(async () => {
      const result = await attempt(() => suggestStatementFixes(statementId));
      if (!result.ok) return setError(result.error);
      const picks = result.data?.picks ?? [];
      onPicks(picks);
      setGiven(picks.length);
    });
  };
  return (
    <section className="space-y-2 rounded-2xl border border-border bg-card p-4 md:p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p aria-live="polite" className="min-w-0 flex-1 basis-48 text-sm">
          {asking
            ? "Asking the AI…"
            : given === null
              ? `${open} ${open === 1 ? "difference needs" : "differences need"} a closer look. The AI may know what ${open === 1 ? "it is" : "they are"}.`
              : found > 0
                ? `The AI suggests an answer for ${found} of ${open}, shown below.`
                : given === 0
                  ? "The AI found no clear answer. Choose for yourself below."
                  : "Nothing left from the AI’s suggestions. You can ask again about the rest."}
        </p>
        <Button
          variant="outline"
          className="min-h-11 gap-1.5"
          loading={asking}
          onClick={ask}
        >
          <Sparkles />
          {given === null ? "Ask AI" : "Ask again"}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground text-pretty">
        It only suggests. Nothing changes until you choose. Your name and
        account numbers are hidden from it.
      </p>
      <Refusal error={error} />
    </section>
  );
}

function ChoiceLine({
  line,
  pick,
  statementId,
  account,
  onSettled,
}: {
  line: StatementLineView;
  /** The entry the AI thinks this line is. */
  pick: { option: Option; reason: string } | undefined;
  statementId: string;
  account: string | null;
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
    <Line line={line} focusable review account={account}>
      {line.candidates.length > 0 ? (
        <div className="space-y-2">
          <p className="text-sm font-semibold">
            {line.candidates.length === 1
              ? "Possible match"
              : "Possible matches"}
          </p>
          {line.candidates.length > 1 ? (
            <p className="text-xs text-muted-foreground text-pretty">
              More than one entry fits. Some may be duplicates; choose the one
              this line is.
            </p>
          ) : null}
          <ul
            aria-label="Possible matches"
            className="divide-y divide-border overflow-hidden rounded-xl border border-border"
          >
            {line.candidates.map((tx) => (
              <Candidate
                key={tx.id}
                line={line}
                tx={tx}
                reason={
                  pick?.option.kind === "match" &&
                  pick.option.transaction.id === tx.id
                    ? pick.reason
                    : null
                }
                disabled={pending}
                onChoose={() =>
                  resolve({ transactionId: tx.id }, "Line matched")
                }
              />
            ))}
          </ul>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground text-pretty">
          {lost
            ? "The transaction for this line was deleted."
            : "No recorded transaction to choose. Check again to compare it with your books; lines with nothing recorded are then added for your review."}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="ghost"
          size="sm"
          className="min-h-11"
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
            className="min-h-11"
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
        <Button
          variant="accent"
          size="sm"
          className="ml-auto min-h-11"
          disabled={pending}
          aria-label={`Add as new: ${named}`}
          onClick={() => resolve({ action: "add" }, "Added for your review")}
        >
          Add as new
        </Button>
      </div>
      <p aria-live="polite" className="sr-only">
        {pending ? "Saving…" : ""}
      </p>
      <Refusal error={error} />
    </Line>
  );
}

function Candidate({
  line,
  tx,
  reason,
  disabled,
  onChoose,
}: {
  line: StatementLineView;
  tx: StatementTransaction;
  /** Why the AI suggests this one; null when it doesn't. */
  reason: string | null;
  disabled: boolean;
  onChoose: () => void;
}) {
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5">
      <div className="flex min-w-0 flex-1 basis-48 items-center gap-2.5">
        <IconTile icon={Receipt} />
        <div className="min-w-0 flex-1 space-y-1">
          <Entry
            text={tx.description}
            day={tx.day}
            amount={sidedAmount(tx.amount, tx.direction, tx.currency)}
            detail={[tx.accountName]}
          />
          <p className="text-xs font-medium">{compareText(line, tx)}</p>
          {reason ? <AiReason reason={reason} /> : null}
        </div>
      </div>
      <Button
        variant="ghost"
        size="sm"
        className="ml-auto min-h-11 text-accent-foreground"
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
        className="min-h-11"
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
  return (
    <Fold title={title} count={lines.length}>
      {lines.map(render)}
    </Fold>
  );
}
