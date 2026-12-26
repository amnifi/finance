import Link from "next/link";
import { Button } from "@/components/ui/button";
import { billDestinations } from "@/lib/finance/attachments";
import { importCounts, importMessages } from "@/lib/finance/automation";
import { accountChoices, accountLabel } from "@/lib/finance/batch";
import { loadFamilyScope } from "@/lib/finance/family-scope";
import {
  financeDayKey,
  formatDayWithYear,
  formatMoney,
} from "@/lib/finance/model";
import {
  listTransactions,
  loadBills,
  loadCategories,
  loadFinance,
} from "@/lib/finance/queries";
import { loadTransactionReview } from "@/lib/finance/review-report";
import { clampPage, single } from "@/lib/list-query";
import { getBillUploadSettings } from "@/lib/settings/store";
import { cn } from "@/lib/utils";
import { TransactionDialog } from "../../_components/finance-dialogs";
import { ImportActions } from "../../_components/import-actions";
import { MailCheck } from "../../_components/mail-check";
import { FailedMailRows } from "../../_components/mail-failed";
import { MailHeader } from "../../_components/mail-tabs";
import { loadFailedMail, loadMailboxes, requireMailOwner } from "../data";

export const metadata = { title: "Transaction imports" };
const size = 15;

export default async function Imports({
  searchParams,
}: PageProps<"/app/finance/automation/imports">) {
  const owner = await requireMailOwner();
  const [query, counts, { mailboxes, lastChecked }] = await Promise.all([
    searchParams,
    importCounts(owner),
    loadMailboxes(owner),
  ]);
  const view =
    query.view === "failed" || query.view === "confirmed"
      ? query.view
      : "review";
  const total = counts[view];
  const pages = Math.max(1, Math.ceil(total / size));
  const page = clampPage(single(query.page), pages);
  const connected = mailboxes.some((m) => m.status === "active");
  const tabs = [
    ["review", "Review"],
    ["failed", "Failed"],
    ["confirmed", "Confirmed"],
  ] as const;
  return (
    <div className="space-y-5">
      <MailHeader />
      <section className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold">Transaction imports</h2>
          <p className="text-sm text-muted-foreground">
            {!connected
              ? "Gmail disconnected"
              : !counts.activeRules
                ? "No active transaction rules"
                : lastChecked
                  ? `Latest Gmail check ${lastChecked}`
                  : "Waiting for the first check"}
          </p>
        </div>
        {connected && counts.activeRules ? (
          <MailCheck />
        ) : (
          <Link
            className="inline-flex min-h-11 items-center text-sm font-semibold text-accent-foreground"
            href={
              !connected
                ? "/app/finance/automation/settings/gmail"
                : counts.rules
                  ? "/app/finance/automation/rules"
                  : "/app/finance/automation/setup"
            }
          >
            {!connected
              ? "Connect Gmail"
              : counts.rules
                ? "Manage rules"
                : "Set up imports"}{" "}
            →
          </Link>
        )}
      </section>
      <nav
        aria-label="Imported bank alerts"
        className="flex rounded-xl bg-muted p-1"
      >
        {tabs.map(([key, label]) => (
          <Link
            key={key}
            href={{
              pathname: "/app/finance/automation/imports",
              query: { view: key },
            }}
            aria-current={key === view ? "page" : undefined}
            className={cn(
              "flex min-h-11 min-w-0 flex-1 flex-wrap items-center justify-center gap-x-1 rounded-lg px-1 text-xs font-medium sm:text-sm",
              key === view ? "bg-card shadow-sm" : "text-muted-foreground",
            )}
          >
            {label} <span className="tabular-nums">{counts[key]}</span>
          </Link>
        ))}
      </nav>
      {view === "failed" ? (
        <p className="text-sm text-muted-foreground">
          Unresolved emails from the last 30 days. Fix the cause before
          retrying.
        </p>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-x-2">
          <p className="text-sm text-muted-foreground">
            {view === "review"
              ? "Confirming updates balances. Edit to correct any details first."
              : "These transactions have updated your balances."}
          </p>
          <Link
            className="inline-flex min-h-11 items-center text-sm font-semibold text-accent-foreground"
            href={
              view === "review"
                ? "/app/finance/transactions?source=gmail&status=needs_review"
                : "/app/finance/transactions?source=gmail&status=confirmed"
            }
          >
            Open for bulk actions →
          </Link>
        </div>
      )}
      {!total ? (
        <p className="surface rounded-2xl p-6 text-center text-sm">
          {view === "failed"
            ? "No failed imports to resolve."
            : view === "review"
              ? "No bank alerts waiting for review."
              : "No confirmed bank alerts yet."}
        </p>
      ) : view === "failed" ? (
        <ul className="surface divide-y rounded-2xl">
          <FailedMailRows emails={await loadFailedMail(owner)} />
        </ul>
      ) : (
        <>
          <ImportRows owner={owner} page={page} review={view === "review"} />
          {pages > 1 ? (
            <nav
              aria-label="Import pages"
              className="flex items-center justify-between text-sm"
            >
              {page > 1 ? (
                <Link
                  className="inline-flex min-h-11 items-center"
                  href={{
                    pathname: "/app/finance/automation/imports",
                    query: { view, page: page - 1 },
                  }}
                >
                  ← Newer
                </Link>
              ) : (
                <span />
              )}
              {page} / {pages}
              {page < pages ? (
                <Link
                  className="inline-flex min-h-11 items-center"
                  href={{
                    pathname: "/app/finance/automation/imports",
                    query: { view, page: page + 1 },
                  }}
                >
                  Older →
                </Link>
              ) : (
                <span />
              )}
            </nav>
          ) : null}
        </>
      )}
    </div>
  );
}

async function ImportRows({
  owner,
  page,
  review,
}: {
  owner: string;
  page: number;
  review: boolean;
}) {
  const [rows, data, categories, settings, report] = await Promise.all([
    listTransactions(
      owner,
      { source: "gmail", status: review ? "needs_review" : "confirmed" },
      { limit: size, offset: (page - 1) * size },
    ),
    loadFinance(owner),
    loadCategories(owner),
    getBillUploadSettings(),
    loadTransactionReview(owner),
  ]);
  const ids = rows.map((r) => r.transaction.id);
  const [messages, bills, destinations, family] = await Promise.all([
    importMessages(owner, ids),
    loadBills(owner, ids),
    billDestinations(settings),
    loadFamilyScope(owner, data.accounts),
  ]);
  const lookups = {
    accounts: accountChoices(data.accounts, data.institutions),
    instruments: data.instruments.map(({ id, label, accountId }) => ({
      id,
      label,
      accountId,
    })),
    categories: categories.map(({ id, parentId, kind, name }) => ({
      id,
      parentId,
      kind,
      name,
    })),
    billLimits: {
      enabled: destinations.length > 0,
      maxFiles: settings.maxFiles,
      maxFileSizeMb: settings.maxFileSizeMb,
    },
    family,
  };
  const duplicates = new Set(
    report.duplicates.flatMap((g) => g.rows.map((r) => r.id)),
  );
  return (
    <ul className="space-y-3">
      {rows.map(({ transaction: t, email }) => {
        const account = lookups.accounts.find((a) => a.id === t.accountId);
        const category = lookups.categories.find((c) => c.id === t.categoryId);
        const message = messages.find((m) => m.id === t.id);
        const duplicate = duplicates.has(t.id);
        return (
          <li key={t.id} className="surface space-y-2 rounded-2xl p-4">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
              <h3 className="min-w-0 flex-1 font-semibold wrap-anywhere">
                {t.description || t.counterparty || "Bank transaction"}
              </h3>
              <span className="font-semibold tabular-nums">
                {t.direction === "credit" ? "+" : "−"}
                {formatMoney(t.amount, t.currency)}
              </span>
            </div>
            <p className="text-sm wrap-anywhere text-muted-foreground">
              {formatDayWithYear(financeDayKey(t.occurredAt))} ·{" "}
              {account ? accountLabel(account) : "Choose account"}
              {category ? ` · ${category.name}` : ""}
            </p>
            {email?.fromAddress ? (
              <p className="truncate text-xs text-muted-foreground">
                {email.fromAddress} · {email.subject}
              </p>
            ) : null}
            {duplicate ? (
              <Link
                href="/app/finance/transactions?source=gmail"
                className="inline-flex min-h-11 items-center text-sm font-medium text-amber-700 dark:text-amber-400"
              >
                Possible duplicate · Compare in Transactions →
              </Link>
            ) : null}
            <div className="flex flex-wrap items-center gap-2">
              {t.currency !== "INR" ? (
                <Link
                  className="inline-flex min-h-11 items-center text-sm font-medium underline"
                  href={{
                    pathname: "/app/finance/transactions",
                    query: {
                      source: "gmail",
                      currency: t.currency,
                      status: t.status,
                    },
                  }}
                >
                  Review and convert {t.currency} in Transactions
                </Link>
              ) : (
                <TransactionDialog
                  {...lookups}
                  transaction={t}
                  bills={bills[t.id]}
                  emailSubject={email?.subject}
                  trigger={
                    <Button variant="outline" className="min-h-11">
                      {review ? "Edit & confirm" : "Edit"}
                    </Button>
                  }
                />
              )}
              <ImportActions
                id={t.id}
                mailboxId={message?.mailboxId}
                messageId={message?.messageId}
                canConfirm={
                  review &&
                  !!account &&
                  t.currency === "INR" &&
                  !family &&
                  !duplicate
                }
              />
            </div>
          </li>
        );
      })}
    </ul>
  );
}
