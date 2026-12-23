import {
  Building2,
  CreditCard,
  HandCoins,
  Landmark,
  type LucideIcon,
  PiggyBank,
  Repeat,
  Wallet,
} from "lucide-react";
import type { CSSProperties } from "react";
import type { FinanceAccountType } from "@/lib/db/schema/finance";
import {
  ACCOUNT_TYPE_LABEL,
  formatMoney,
  isLiability,
} from "@/lib/finance/model";
import { ribbonStyle } from "@/lib/ribbon";
import { cn } from "@/lib/utils";

const ACCOUNT_ICON: Record<FinanceAccountType, LucideIcon> = {
  savings: PiggyBank,
  current: Building2,
  cash: Wallet,
  credit_card: CreditCard,
  fixed_deposit: Landmark,
  recurring_deposit: Repeat,
  loan: HandCoins,
};

/** Fades and lifts in on first paint; `animationDelay` staggers it. */
const ENTER =
  "motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-2 motion-safe:duration-300 motion-safe:fill-mode-both";

export type BalanceAccount = {
  id: string;
  name: string;
  last4: string | null;
  type: FinanceAccountType;
  /** In minor units (paise). */
  balance: number;
  /**
   * The card whose statement this card is billed on (`billCards`), or null.
   * Cards on one bill show as one row: a payment lands on the card that has
   * the due day while the spending sits on its partner.
   */
  billId?: string | null;
};

/** Cards on one statement as one row, their balances netted. */
function onBills(accounts: BalanceAccount[]): BalanceAccount[] {
  const rows = new Map<string, BalanceAccount>();
  for (const account of accounts) {
    const key = account.billId ?? account.id;
    const row = rows.get(key);
    rows.set(
      key,
      row
        ? {
            ...row,
            name: `${row.name} + ${account.name}`,
            last4:
              [row.last4, account.last4].filter(Boolean).join(" ·") || null,
            balance: row.balance + account.balance,
          }
        : account,
    );
  }
  return [...rows.values()];
}

/**
 * Every account's balance beside the sheet: net worth on top with a bar
 * splitting what is held from what is owed, then the accounts in two groups,
 * each row carrying a hairline for its share of its group's largest.
 *
 * The animation is CSS only, so the figures are in the server HTML and the
 * rows play in on first paint rather than waiting for hydration.
 */
export function TransactionBalances({
  accounts,
}: {
  accounts: BalanceAccount[];
}) {
  const held = accounts.filter((a) => !isLiability(a.type));
  const owed = onBills(accounts.filter((a) => isLiability(a.type)));
  const heldTotal = held.reduce((sum, a) => sum + a.balance, 0);
  // Each row is a whole bill, and an overpaid one pays nothing on another.
  const owedTotal = owed.reduce((sum, a) => sum + Math.max(0, a.balance), 0);
  const net = heldTotal - owedTotal;
  const scale = Math.max(heldTotal, 0) + Math.max(owedTotal, 0);
  const heldShare = scale > 0 ? Math.max(heldTotal, 0) / scale : 0;

  return (
    // Under the sheet on a large screen it spreads out: the total, then the
    // two groups side by side. Beside the sheet (2xl) it stacks again.
    <div className="surface overflow-hidden rounded-2xl p-0 lg:grid lg:grid-cols-[17rem_minmax(0,1fr)_minmax(0,1fr)] 2xl:block">
      <div className="border-b border-border px-4 pt-4 pb-3.5 lg:border-r lg:border-b-0 2xl:border-r-0 2xl:border-b">
        <h2 className="text-base font-semibold text-balance text-foreground">
          Balances
        </h2>
        <p className="mt-2 text-sm text-muted-foreground">Net worth</p>
        <p
          className={cn(
            "text-2xl font-bold tracking-tight tabular-nums",
            ENTER,
            net < 0 && "text-destructive",
          )}
        >
          {formatMoney(net)}
        </p>

        {scale > 0 ? (
          <div
            aria-hidden="true"
            className="mt-3 flex h-1.5 gap-0.5 overflow-hidden rounded-full bg-muted"
          >
            <span
              className="grow-x h-full origin-left rounded-full bg-postbox"
              style={
                { width: `${heldShare * 100}%`, "--d": "0.1s" } as CSSProperties
              }
            />
            <span
              className="grow-x h-full flex-1 origin-right rounded-full bg-accent-foreground/25"
              style={{ "--d": "0.2s" } as CSSProperties}
            />
          </div>
        ) : null}
        <dl className="mt-2 flex flex-wrap justify-between gap-x-3 gap-y-1 text-xs">
          <div className="flex items-center gap-1.5">
            <span className="size-1.5 shrink-0 rounded-full bg-postbox" />
            <dt className="text-muted-foreground">Held</dt>
            <dd className="font-medium tabular-nums">
              {formatMoney(heldTotal)}
            </dd>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="size-1.5 shrink-0 rounded-full bg-accent-foreground/25" />
            <dt className="text-muted-foreground">Owed</dt>
            <dd className="font-medium tabular-nums">
              {formatMoney(owedTotal)}
            </dd>
          </div>
        </dl>
      </div>

      <Group title="You have" accounts={held} total={heldTotal} offset={0} />
      <Group
        title="You owe"
        accounts={owed}
        total={owedTotal}
        offset={held.length}
      />
    </div>
  );
}

function Group({
  title,
  accounts,
  total,
  offset,
}: {
  title: string;
  accounts: BalanceAccount[];
  total: number;
  /** Rows above this group, so the stagger runs on down the card. */
  offset: number;
}) {
  if (accounts.length === 0) return null;
  const largest = Math.max(...accounts.map((a) => Math.abs(a.balance)), 1);
  return (
    <section className="pt-2 pb-1 last:pb-2">
      <h3 className="flex items-baseline justify-between gap-2 text-balance px-4 py-1 text-xs font-semibold text-muted-foreground">
        {title}
        <span className="font-medium tabular-nums">{formatMoney(total)}</span>
      </h3>
      <ul className="px-1.5">
        {accounts.map((account, i) => (
          <Row
            key={account.id}
            account={account}
            share={Math.abs(account.balance) / largest}
            index={offset + i}
          />
        ))}
      </ul>
    </section>
  );
}

function Row({
  account,
  share,
  index,
}: {
  account: BalanceAccount;
  /** Of the group's largest balance, 0 to 1. */
  share: number;
  index: number;
}) {
  const Icon = ACCOUNT_ICON[account.type];
  const owed = isLiability(account.type);
  // Overdrawn or owed reads red; a settled card at zero is nothing to flag.
  const alarming = account.balance !== 0 && (owed || account.balance < 0);
  const delay = Math.min(index * 0.03, 0.36);
  return (
    <li
      className={cn(
        "group/row flex items-center gap-3 rounded-xl px-2.5 py-2 transition-colors hover:bg-muted",
        ENTER,
      )}
      style={{ animationDelay: `${delay}s` }}
    >
      <span
        aria-hidden="true"
        style={ribbonStyle(account.id)}
        className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-(--ribbon)/12 text-(--ribbon) [&_svg]:size-4"
      >
        <Icon />
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2">
          <p className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
            {account.name}
          </p>
          <span
            className={cn(
              "shrink-0 text-sm font-semibold tabular-nums",
              alarming
                ? "text-destructive"
                : account.balance === 0
                  ? "text-muted-foreground"
                  : "text-foreground",
            )}
          >
            {formatMoney(account.balance)}
          </span>
        </div>
        <p className="truncate text-xs text-muted-foreground">
          {ACCOUNT_TYPE_LABEL[account.type]}
          {account.last4 ? ` ·${account.last4}` : ""}
        </p>
        <div aria-hidden="true" className="mt-1.5 h-0.5 rounded-full bg-muted">
          <div
            className={cn(
              "grow-x h-full origin-left rounded-full",
              owed ? "bg-accent-foreground/30" : "bg-postbox/70",
            )}
            style={
              {
                width: `${share * 100}%`,
                "--d": `${delay + 0.1}s`,
              } as CSSProperties
            }
          />
        </div>
      </div>
    </li>
  );
}
