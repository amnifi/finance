"use client";

import { useId } from "react";
import { formatMoney } from "@/lib/finance/model";
import { ribbonStyle } from "@/lib/ribbon";
import { cn } from "@/lib/utils";
import { RefreshStatus } from "./overview-motion";

/** One everyday account's figure for the opening panel. Balance in paise. */
export type AccountBalance = {
  id: string;
  name: string;
  last4: string | null;
  /** The bank's name, or null for cash. */
  bank: string | null;
  balance: number;
  currency: string;
};

/**
 * The accounts page's opening panel: one hero tile with the total held, then
 * what each bank account holds right now, one card per account, banks first
 * and cash in hand last.
 */
export function AccountsHero({
  balances,
  loadedAt,
}: {
  balances: AccountBalance[];
  loadedAt: number;
}) {
  const id = useId();
  const banked = balances.filter((b) => b.bank !== null);
  const cash = balances.filter((b) => b.bank === null);
  // Rupee accounts add up; another currency has no honest sum with them.
  const inr = balances.filter((b) => b.currency === "INR");
  const total = inr.reduce((sum, b) => sum + b.balance, 0);

  return (
    <section aria-labelledby={id} className="space-y-3 sm:space-y-4">
      <div className="flex items-center justify-between gap-3 px-1">
        <h2
          id={id}
          className="text-lg font-semibold tracking-tight text-balance"
        >
          Balances
        </h2>
        <RefreshStatus loadedAt={loadedAt} />
      </div>

      {balances.length === 0 ? (
        <p className="rounded-2xl border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground text-pretty">
          No savings, current or cash accounts yet.
        </p>
      ) : (
        <>
          {inr.length > 0 ? (
            <div className="rounded-2xl bg-hero p-4 text-hero-foreground sm:p-5">
              <p className="text-xs font-medium text-hero-muted sm:text-sm text-pretty">
                Total balance
              </p>
              <p className="mt-1 text-[32px] leading-tight font-bold tracking-tight tabular-nums sm:text-[40px]">
                {formatMoney(total)}
              </p>
              <p className="mt-1 text-xs text-hero-muted sm:text-sm text-pretty">
                across {inr.length} {inr.length === 1 ? "account" : "accounts"}
              </p>
            </div>
          ) : null}

          {/* Banks first, cash last, in one grid that widens with the page:
              a single column on a phone, up to four across on a wide screen. */}
          <ul className="grid gap-3 sm:grid-cols-2 sm:gap-4 lg:grid-cols-3 2xl:grid-cols-4">
            {[...banked, ...cash].map((account) => (
              <li key={account.id} className="min-w-0">
                <BalanceCard account={account} />
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

/** A bank's initials for its mark: an acronym as written, else initials. */
function monogram(bank: string): string {
  const words = bank
    .split(/\s+/)
    .filter((w) => w && !/^(of|the|and|&|bank)$/i.test(w));
  const first = words[0] ?? bank;
  if (/^[A-Z]{2,5}$/.test(first)) return first.slice(0, 4);
  return (
    words
      .slice(0, 2)
      .map((w) => w[0]?.toUpperCase() ?? "")
      .join("") || bank.slice(0, 2).toUpperCase()
  );
}

function BalanceCard({ account }: { account: AccountBalance }) {
  const negative = account.balance < 0;
  const isCash = account.bank === null;
  // A wallet simply called "Cash" needs no second name.
  const plainCash = isCash && account.name.trim().toLowerCase() === "cash";
  const title = plainCash ? "Cash in hand" : account.name;
  const subtitle = isCash
    ? plainCash
      ? "Wallet"
      : "Cash in hand"
    : account.bank;
  return (
    <div
      style={ribbonStyle(account.id)}
      className="h-full overflow-hidden surface rounded-2xl"
    >
      <div aria-hidden="true" className="h-1.5 bg-(--ribbon)" />
      <div className="space-y-3 p-4 sm:p-5">
        <div className="flex min-w-0 items-center gap-3">
          <span
            aria-hidden="true"
            className={cn(
              "grid size-10 shrink-0 place-items-center rounded-xl bg-(--ribbon)/12 font-bold text-(--ribbon)",
              isCash ? "text-sm" : "text-xs",
            )}
          >
            {isCash ? "₹" : monogram(account.bank ?? "")}
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-semibold">{title}</p>
            <p className="truncate text-xs text-muted-foreground">
              {subtitle}
              {account.last4 ? (
                <span className="font-mono"> XX{account.last4}</span>
              ) : null}
            </p>
          </div>
        </div>
        <p
          className={cn(
            "text-right text-[22px] leading-tight font-bold tracking-tight tabular-nums sm:text-2xl",
            negative
              ? "text-destructive"
              : account.balance === 0
                ? "text-muted-foreground"
                : "text-foreground",
          )}
        >
          {formatMoney(account.balance, account.currency)}
        </p>
      </div>
    </div>
  );
}
