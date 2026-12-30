import { Landmark } from "lucide-react";
import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { IconTile, PageHeader } from "@/components/brand/primitives";
import { hasApp } from "@/lib/app-access";
import { auth } from "@/lib/auth";
import { loadFamilyScope } from "@/lib/finance/family-scope";
import { isDeposit, isLiability } from "@/lib/finance/model";
import { type FinanceData, loadFinance } from "@/lib/finance/queries";
import { loadAccountGrants } from "@/lib/finance/sharing";
import {
  type AccountBalance,
  AccountsHero,
} from "../_components/accounts-hero";
import { AccountsToolbar, AccountsView } from "../_components/accounts-view";
import { DashboardLauncher } from "../_components/dashboard-launcher";

export const metadata: Metadata = {
  title: "Accounts",
  description:
    "Your banks, the accounts they hold, and how each payment method is linked.",
};

export const dynamic = "force-dynamic";

/**
 * Each savings, current and cash account's balance for the opening panel,
 * banks in their usual order and cash last.
 */
function accountBalances(data: FinanceData): AccountBalance[] {
  const bankName = new Map(data.institutions.map((i) => [i.id, i.name]));
  const order = new Map(data.institutions.map((i, index) => [i.id, index]));
  const rank = (institutionId: string | null) =>
    institutionId === null
      ? data.institutions.length
      : (order.get(institutionId) ?? data.institutions.length);
  return data.accounts
    .filter((a) => !isLiability(a.type) && !isDeposit(a.type))
    .map((a, index) => ({ a, index }))
    .sort(
      (x, y) =>
        rank(x.a.institutionId) - rank(y.a.institutionId) || x.index - y.index,
    )
    .map(({ a }) => ({
      id: a.id,
      name: a.name,
      last4: a.last4,
      bank: a.institutionId ? (bankName.get(a.institutionId) ?? null) : null,
      balance: a.balance,
      currency: a.currency,
    }));
}

export default async function FinanceAccountsPage() {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session?.user) redirect("/login");
  if (!(await hasApp(session.user, "finance"))) redirect("/app");
  const ownerId = session.user.id;
  const [data, grants] = await Promise.all([
    loadFinance(ownerId),
    loadAccountGrants(ownerId),
  ]);
  const family = await loadFamilyScope(ownerId, data.accounts);
  const empty = data.institutions.length === 0 && data.accounts.length === 0;

  if (empty) {
    return (
      <div className="space-y-4 sm:space-y-6">
        <PageHeader title="Accounts" />
        <div className="surface flex flex-col items-center gap-3 rounded-2xl p-6 text-center sm:p-10">
          <IconTile icon={Landmark} tone="brand" size="lg" />
          <h2 className="text-lg font-semibold tracking-tight text-balance">
            Add your first bank
          </h2>
          <p className="text-pretty max-w-md text-sm text-muted-foreground">
            Start with a bank, then add its accounts and cards. Cash needs no
            bank.
          </p>
          <div className="flex flex-wrap justify-center gap-2 pt-1">
            <AccountsToolbar data={data} />
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6 sm:space-y-8">
      <PageHeader title="Accounts" />
      <DashboardLauncher title="Card balances and bills" panels={["Cards"]} />

      <AccountsHero balances={accountBalances(data)} loadedAt={Date.now()} />

      <AccountsView
        data={data}
        family={family}
        grants={Object.fromEntries(grants)}
      />
    </div>
  );
}
