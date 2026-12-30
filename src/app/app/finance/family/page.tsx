import { Users } from "lucide-react";
import type { Metadata, Route } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
import { EmptyState, PageHeader } from "@/components/brand/primitives";
import { buttonVariants } from "@/components/ui/button";
import { hasApp } from "@/lib/app-access";
import { auth } from "@/lib/auth";
import { familyTotals, listSharedAccounts } from "@/lib/family/finance-queries";
import { pageMonth } from "@/lib/family/month";
import { sharingOffView } from "@/lib/family/sharing";
import {
  listMyPendingSpends,
  listSpendableAccounts,
  listSpendsAwaitingMe,
} from "@/lib/family/spend-service";
import { ACCOUNT_TYPE_LABEL, formatMoney } from "@/lib/finance/model";
import { loadCategories } from "@/lib/finance/queries";
import { single } from "@/lib/list-query";
import { DashboardLauncher } from "../_components/dashboard-launcher";
import { AddFamilySpend } from "./_components/family-spend-forms";
import { MonthNav } from "./_components/month-nav";
import { AwaitingApproval, MySubmissions } from "./_components/pending-spends";
import { SharingOffState } from "./_components/sharing-off";

export const metadata: Metadata = {
  title: "Family",
  description:
    "What your family spent this month, the accounts shared with you, and spending waiting for approval.",
};

export const dynamic = "force-dynamic";

const money = (rupees: number) => formatMoney(Math.round(rupees * 100));

function Card({
  title,
  description,
  action,
  children,
}: {
  title: string;
  description?: string;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className="surface space-y-4 rounded-2xl p-4 sm:p-5">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h2 className="text-base font-semibold tracking-tight">{title}</h2>
          {description ? (
            <p className="text-xs text-pretty text-muted-foreground">
              {description}
            </p>
          ) : null}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

/** A figure per row, with a bar showing its share of the largest. */
function Bars({
  rows,
}: {
  rows: { key: string; label: string; total: number; count: number }[];
}) {
  const top = Math.max(...rows.map((row) => row.total), 1);
  return (
    <ul className="space-y-3">
      {rows.map((row) => (
        <li key={row.key} className="space-y-1.5">
          <div className="flex items-baseline justify-between gap-3 text-sm">
            <span className="min-w-0 truncate">{row.label}</span>
            <span className="shrink-0 font-semibold tabular-nums">
              {money(row.total)}
            </span>
          </div>
          <div
            className="h-1.5 overflow-hidden rounded-full bg-muted"
            aria-hidden="true"
          >
            <div
              className="h-full rounded-full bg-primary"
              style={{ width: `${Math.max((row.total / top) * 100, 2)}%` }}
            />
          </div>
        </li>
      ))}
    </ul>
  );
}

export default async function FamilyOverviewPage({
  searchParams,
}: PageProps<"/app/finance/family">) {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session?.user) redirect("/login");
  if (!(await hasApp(session.user, "finance"))) redirect("/app");
  const caller = session.user;
  const off = await sharingOffView(caller.id);
  if (off) {
    return (
      <div className="space-y-4">
        <PageHeader title="Family" />
        <SharingOffState message={off.message} canTurnOn={off.canTurnOn} />
      </div>
    );
  }
  const month = pageMonth(single((await searchParams).month));

  const [totals, shared, mine, awaiting, spendable, categories] =
    await Promise.all([
      familyTotals(caller, { month }),
      listSharedAccounts(caller),
      listMyPendingSpends(caller),
      listSpendsAwaitingMe(caller),
      listSpendableAccounts(caller),
      loadCategories(caller.id),
    ]);

  // Every read says the same when the person is in no family.
  if (!totals.ok || !shared.ok || !mine.ok || !awaiting.ok || !spendable.ok) {
    return (
      <div className="space-y-4">
        <PageHeader title="Family" />
        <EmptyState
          icon={Users}
          title="You aren't in a family"
          description="Create a family or accept an invitation to share spending and accounts."
          action={
            <Link
              href={"/app/organization" as Route}
              className={buttonVariants({ size: "sm" })}
            >
              Open Family settings
            </Link>
          }
        />
      </div>
    );
  }

  const monthHref = (m: string) => `/app/finance/family?month=${m}`;
  return (
    <div className="space-y-4 sm:space-y-6">
      <PageHeader
        title="Family"
        actions={
          <>
            <MonthNav month={month} href={monthHref} />
            <Link
              href={`/app/finance/family/transactions?month=${month}` as Route}
              className={buttonVariants({ size: "sm", variant: "outline" })}
            >
              See every transaction
            </Link>
            {spendable.data.length > 0 ? (
              <AddFamilySpend
                accounts={spendable.data.map((a) => ({
                  id: a.id,
                  name: a.name,
                  ownerName: a.owner.name,
                }))}
              />
            ) : null}
          </>
        }
      />
      <DashboardLauncher
        title="Your spending by visibility"
        panels={["Family"]}
        month={month}
      />

      {awaiting.data.length > 0 || mine.data.length > 0 ? (
        <Card
          title="Waiting for approval"
          description="Pending spending is not in the totals below and has not touched any balance."
        >
          {awaiting.data.length > 0 ? (
            <div className="space-y-3">
              <h3 className="text-xs font-semibold text-muted-foreground">
                On your accounts
              </h3>
              <AwaitingApproval
                spends={awaiting.data}
                categories={categories}
              />
            </div>
          ) : null}
          {mine.data.length > 0 ? (
            <div className="space-y-3">
              <h3 className="text-xs font-semibold text-muted-foreground">
                You submitted
              </h3>
              <MySubmissions spends={mine.data} />
            </div>
          ) : null}
        </Card>
      ) : null}

      <Card
        title="Family spending"
        description="Confirmed spending marked Family, by who spent it."
        action={
          <p className="text-2xl font-semibold tabular-nums">
            {money(totals.data.total)}
          </p>
        }
      >
        {totals.data.byPerson.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Nothing shared this month yet.
          </p>
        ) : (
          <div className="grid gap-6 md:grid-cols-2">
            <div className="space-y-3">
              <h3 className="text-xs font-semibold text-muted-foreground">
                By person
              </h3>
              <Bars
                rows={totals.data.byPerson.map((p) => ({
                  key: p.person.id,
                  label: p.person.name,
                  total: p.total,
                  count: p.count,
                }))}
              />
            </div>
            <div className="space-y-3">
              <h3 className="text-xs font-semibold text-muted-foreground">
                By category
              </h3>
              <Bars
                rows={totals.data.byCategory.map((c) => ({
                  key: c.label,
                  label: c.label,
                  total: c.total,
                  count: c.count,
                }))}
              />
            </div>
          </div>
        )}
      </Card>

      <Card
        title="Shared with you"
        description="Accounts other members let you see or use. A balance shows only where its owner allows it."
      >
        {shared.data.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No one has shared an account with you yet.
          </p>
        ) : (
          <ul className="divide-y divide-border">
            {shared.data.map((account) => (
              <li
                key={account.accountId}
                className="flex items-center justify-between gap-3 py-3 first:pt-0 last:pb-0"
              >
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium">{account.name}</p>
                  <p className="text-xs text-muted-foreground">
                    {account.owner.name} · {ACCOUNT_TYPE_LABEL[account.kind]} ·{" "}
                    {account.level === "use" ? "Can use" : "Can see"}
                  </p>
                </div>
                {account.balance === null ? null : (
                  <p className="shrink-0 text-sm font-semibold tabular-nums">
                    {money(account.balance)}
                    {account.kind === "credit_card" ? " owed" : ""}
                  </p>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
