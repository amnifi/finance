import { ArrowLeftRight, Landmark } from "lucide-react";
import type { Metadata, Route } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
import { EmptyState, PageHeader } from "@/components/brand/primitives";
import { buttonVariants } from "@/components/ui/button";
import { hasApp } from "@/lib/app-access";
import { auth } from "@/lib/auth";
import { countUncategorised, loadCycles } from "@/lib/finance/analytics";
import { billDestinations } from "@/lib/finance/attachments";
import { accountChoices } from "@/lib/finance/batch";
import { billCards } from "@/lib/finance/cards";
import { formatDay, formatMoment, monthLabel } from "@/lib/finance/cycle";
import { loadFamilyScope } from "@/lib/finance/family-scope";
import { financeDayKey } from "@/lib/finance/model";
import {
  listTransactions,
  loadBills,
  loadCategories,
  loadFinance,
  summarizeTransactions,
} from "@/lib/finance/queries";
import { loadTransactionReview } from "@/lib/finance/review-report";
import { transactionQuery } from "@/lib/finance/transaction-query";
import { clampPage, single } from "@/lib/list-query";
import { getAiConfig, getBillUploadSettings } from "@/lib/settings/store";
import { AutoCategorizeBar } from "../_components/auto-categorize";
import { DashboardLauncher } from "../_components/dashboard-launcher";
import { TransactionBalances } from "../_components/transaction-balances";
import { TransactionReviewPanel } from "../_components/transaction-review";
import { TransactionSheet } from "../_components/transaction-sheet";
import { TransactionsHero } from "../_components/transactions-hero";
import {
  type TransactionLookups,
  TransactionsToolbar,
} from "../_components/transactions-view";

export const metadata: Metadata = {
  title: "Transactions",
  description:
    "Money in and out of your accounts as a sheet: edit, add, paste and delete in place.",
};

export const dynamic = "force-dynamic";

const PAGE_SIZE = 50;
const BASE_PATH = "/app/finance/transactions";

const PERIOD_KEYS = new Set(["month", "cycle", "from", "until"]);

export default async function FinanceTransactionsPage({
  searchParams,
}: PageProps<"/app/finance/transactions">) {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session?.user) redirect("/login");
  if (!(await hasApp(session.user, "finance"))) redirect("/app");
  const ownerId = session.user.id;
  const query = await searchParams;

  const [
    data,
    categories,
    billSettings,
    cycles,
    uncategorised,
    aiConfig,
    review,
  ] = await Promise.all([
    loadFinance(ownerId),
    loadCategories(ownerId),
    getBillUploadSettings(),
    loadCycles(ownerId),
    countUncategorised(ownerId),
    getAiConfig(),
    loadTransactionReview(ownerId),
  ]);
  const aiReady = Boolean(aiConfig?.models.text);

  const { values, filters, order, cycle } = await transactionQuery(
    ownerId,
    query,
    data,
    categories,
    cycles,
  );
  const summary = await summarizeTransactions(ownerId, filters);
  const totalPages = Math.max(1, Math.ceil(summary.count / PAGE_SIZE));
  const page = clampPage(single(query.page), totalPages);
  const [rows, destinations] = await Promise.all([
    listTransactions(
      ownerId,
      filters,
      { limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE },
      order,
    ),
    billDestinations(billSettings),
  ]);
  const bills = await loadBills(
    ownerId,
    rows.map((row) => row.transaction.id),
  );

  const lookups: TransactionLookups = {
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
      maxFiles: billSettings.maxFiles,
      maxFileSizeMb: billSettings.maxFileSizeMb,
    },
    family: await loadFamilyScope(ownerId, data.accounts),
  };
  const today = financeDayKey(new Date());
  const billOf = billCards(data.accounts);

  if (data.accounts.length === 0) {
    return (
      <div className="space-y-6">
        <PageHeader
          icon={ArrowLeftRight}
          tone="amber"
          title="Transactions"
          description="Money in and out of your accounts."
        />
        <EmptyState
          icon={Landmark}
          title="Add an account first"
          description="Every transaction belongs to an account, so start by adding your bank accounts, cards or cash."
          action={
            <Link
              href="/app/finance/accounts"
              className={buttonVariants({ size: "sm" })}
            >
              Go to accounts
            </Link>
          }
        />
      </div>
    );
  }

  // What the figures cover: the cycle or month picked, else everything.
  const range = values.from || values.until;
  const scope = cycle
    ? `${monthLabel(cycle.month)} cycle`
    : values.month
      ? monthLabel(values.month)
      : range
        ? values.from && values.until
          ? values.from === values.until
            ? formatDay(values.from)
            : `${formatDay(values.from)} – ${formatDay(values.until)}`
          : values.from
            ? `From ${formatDay(values.from)}`
            : `Up to ${formatDay(values.until as string)}`
        : "All transactions";
  const scopeMeta = cycle
    ? `From ${formatMoment(cycle.periodStart)}`
    : values.month
      ? "Calendar month"
      : range
        ? "Date range"
        : "Every account, every day";
  // Filters beyond the period, which the title already names.
  const filterCount = Object.entries(values).filter(
    ([key, value]) => !PERIOD_KEYS.has(key) && value,
  ).length;

  return (
    <div className="group space-y-4 sm:space-y-6">
      <PageHeader title="Transactions" />
      <DashboardLauncher
        title="Search and record expenses"
        panels={["Transactions", "Expense"]}
        month={values.month}
      />

      <TransactionsHero
        count={summary.count}
        needsReview={values.status === "needs_review" ? 0 : summary.needsReview}
        reviewHref={`${BASE_PATH}?status=needs_review` as Route}
        clearHref={BASE_PATH as Route}
        scope={scope}
        scopeMeta={scopeMeta}
        filterCount={filterCount}
        moneyIn={summary.moneyIn}
        moneyOut={summary.moneyOut}
        billsPaid={summary.billsPaid}
        loadedAt={Date.now()}
        actions={<TransactionsToolbar lookups={lookups} />}
      />

      <div className="grid gap-4 sm:gap-6 2xl:grid-cols-[minmax(0,1fr)_18rem]">
        {/* Balances lead on a phone as one compact list. From `lg` up the
            sheet comes first and takes the width its columns need, with
            balances under it; only where there is room for both do they move
            to a column on its right, in view while the page scrolls. */}
        <aside
          aria-label="Account balances"
          className="min-w-0 lg:order-last 2xl:sticky 2xl:top-20 2xl:self-start"
        >
          <TransactionBalances
            accounts={data.accounts.map((account) => ({
              id: account.id,
              name: account.name,
              last4: account.last4 ?? null,
              type: account.type,
              balance: account.balance,
              billId: billOf.get(account.id) ?? null,
            }))}
          />
        </aside>

        <div className="min-w-0 space-y-6">
          {uncategorised > 0 ? (
            <AutoCategorizeBar
              count={uncategorised}
              aiReady={aiReady}
              reviewHref={`${BASE_PATH}?uncategorised=1` as Route}
            />
          ) : null}

          {review.duplicates.length + review.flags.length > 0 || aiReady ? (
            <TransactionReviewPanel
              initial={review}
              aiReady={aiReady}
              basePath={BASE_PATH}
            />
          ) : null}

          <div className="space-y-6 transition-opacity group-has-data-pending:opacity-60">
            <TransactionSheet
              transactions={rows}
              bills={bills}
              lookups={lookups}
              today={today}
              basePath={BASE_PATH}
              filters={values}
              order={order}
              cycles={[...cycles].reverse().map((c) => ({
                month: c.month,
                label: `${monthLabel(c.month)} (from ${formatMoment(c.periodStart)})`,
              }))}
              pagination={{
                page,
                totalPages,
                total: summary.count,
                pageSize: PAGE_SIZE,
              }}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
