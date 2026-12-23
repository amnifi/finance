import { ReceiptText, Users } from "lucide-react";
import type { Metadata, Route } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
import { EmptyState, PageHeader } from "@/components/brand/primitives";
import { buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { hasApp } from "@/lib/app-access";
import { auth } from "@/lib/auth";
import {
  type FamilyTransaction,
  listFamilyPeople,
  listFamilyTransactions,
} from "@/lib/family/finance-queries";
import { nextMonth, pageMonth } from "@/lib/family/month";
import { sharingOffView } from "@/lib/family/sharing";
import { formatDay } from "@/lib/finance/cycle";
import { formatMoney } from "@/lib/finance/model";
import { single } from "@/lib/list-query";
import { cn } from "@/lib/utils";
import { MonthNav } from "../_components/month-nav";
import { SharingOffState } from "../_components/sharing-off";

export const metadata: Metadata = {
  title: "Family transactions",
  description: "Confirmed spending the family shared, newest first.",
};

export const dynamic = "force-dynamic";

const BASE = "/app/finance/family/transactions";
const Q_MAX = 100;

function lastDayOf(month: string): string {
  const end = new Date(`${nextMonth(month)}-01T12:00:00Z`);
  end.setUTCDate(0);
  return end.toISOString().slice(0, 10);
}

function Row({ item }: { item: FamilyTransaction }) {
  return (
    <li className="flex items-start justify-between gap-3 py-3 first:pt-0 last:pb-0">
      <div className="min-w-0 space-y-0.5">
        <p className="truncate text-sm font-medium">{item.description}</p>
        <p className="text-xs text-pretty text-muted-foreground">
          {formatDay(item.date)} · {item.spender.name} · {item.categoryLabel}
        </p>
        <p className="text-xs text-muted-foreground">{item.account.name}</p>
      </div>
      <p className="shrink-0 text-sm font-semibold tabular-nums">
        {formatMoney(Math.round(item.amount * 100))}
      </p>
    </li>
  );
}

export default async function FamilyTransactionsPage({
  searchParams,
}: PageProps<"/app/finance/family/transactions">) {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session?.user) redirect("/login");
  if (!(await hasApp(session.user, "finance"))) redirect("/app");
  const caller = session.user;
  const off = await sharingOffView(caller.id);
  if (off) {
    return (
      <div className="space-y-4">
        <PageHeader title="Family transactions" />
        <SharingOffState message={off.message} canTurnOn={off.canTurnOn} />
      </div>
    );
  }
  const query = await searchParams;

  const month = pageMonth(single(query.month));
  const person = single(query.person) || undefined;
  const q = single(query.q)?.trim().slice(0, Q_MAX) || undefined;
  const cursor = single(query.cursor) || undefined;

  const [page, people] = await Promise.all([
    listFamilyTransactions(caller, {
      from: `${month}-01`,
      to: lastDayOf(month),
      memberId: person,
      search: q,
      cursor,
    }),
    listFamilyPeople(caller),
  ]);

  if (!page.ok || !people.ok) {
    return (
      <div className="space-y-4">
        <PageHeader title="Family transactions" />
        <EmptyState
          icon={Users}
          title="You aren't in a family"
          description="Create a family or accept an invitation to see shared spending."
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

  const link = (over: Record<string, string | undefined>) => {
    const params = new URLSearchParams();
    const next = { month, person, q, ...over };
    for (const [key, value] of Object.entries(next)) {
      if (value) params.set(key, value);
    }
    return `${BASE}?${params}` as Route;
  };

  return (
    <div className="space-y-4 sm:space-y-6">
      <PageHeader
        title="Family transactions"
        actions={
          <>
            <MonthNav
              month={month}
              href={(m) => link({ month: m, cursor: undefined })}
            />
            <Link
              href={`/app/finance/family?month=${month}` as Route}
              className={buttonVariants({ size: "sm", variant: "outline" })}
            >
              Overview
            </Link>
          </>
        }
      />

      <form
        method="get"
        action={BASE}
        className="surface grid gap-3 rounded-2xl p-4 sm:grid-cols-[1fr_auto_auto] sm:items-end"
      >
        <input type="hidden" name="month" value={month} />
        <div className="space-y-1.5">
          <label htmlFor="family-q" className="text-xs font-semibold">
            Search
          </label>
          <Input
            id="family-q"
            name="q"
            defaultValue={q}
            maxLength={Q_MAX}
            placeholder="Description"
            className="h-11 sm:h-10"
          />
        </div>
        <div className="space-y-1.5">
          <label htmlFor="family-person" className="text-xs font-semibold">
            Person
          </label>
          <NativeSelect
            id="family-person"
            name="person"
            defaultValue={person ?? ""}
            className="w-full sm:w-48"
          >
            <option value="">Everyone</option>
            {people.data.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </NativeSelect>
        </div>
        <button
          type="submit"
          className={cn(buttonVariants({ size: "sm" }), "min-h-11 sm:min-h-8")}
        >
          Filter
        </button>
      </form>

      {page.data.items.length === 0 ? (
        <EmptyState
          icon={ReceiptText}
          title="Nothing shared in this view"
          description="Spending shows here once it is confirmed and marked Family."
        />
      ) : (
        <section className="surface rounded-2xl p-4 sm:p-5">
          <ul className="divide-y divide-border">
            {page.data.items.map((item) => (
              <Row key={item.id} item={item} />
            ))}
          </ul>
          {page.data.nextCursor ? (
            <div className="pt-4">
              <Link
                href={link({ cursor: page.data.nextCursor })}
                className={buttonVariants({ size: "sm", variant: "outline" })}
              >
                Older
              </Link>
            </div>
          ) : null}
        </section>
      )}
    </div>
  );
}
