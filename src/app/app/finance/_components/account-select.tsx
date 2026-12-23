"use client";

import { cn } from "cn";
import type * as React from "react";
import {
  SearchSelect,
  type SearchSelectGroup,
  type SearchSelectOption,
} from "@/components/ui/search-select";
import type { FinanceAccountType } from "@/lib/db/schema/finance";
import { type AccountChoice, accountLabel } from "@/lib/finance/batch";
import {
  ACCOUNT_TYPE_LABEL,
  formatMoney,
  isLiability,
} from "@/lib/finance/model";

export type { AccountChoice };

/** How the list is sectioned, in order. */
const SECTIONS: { label: string; types: FinanceAccountType[] }[] = [
  { label: "Bank accounts", types: ["savings", "current"] },
  { label: "Cash", types: ["cash"] },
  { label: "Credit cards", types: ["credit_card"] },
  { label: "Deposits", types: ["fixed_deposit", "recurring_deposit"] },
  { label: "Loans", types: ["loan"] },
];

/** A choice above the accounts, such as "All" or "Choose". */
type Extra = { value: string; label: string };

export function AccountSelect({
  accounts,
  extra = [],
  ...props
}: Omit<React.ComponentProps<typeof SearchSelect>, "options" | "children"> & {
  accounts: readonly AccountChoice[];
  extra?: Extra[];
}) {
  const options: (SearchSelectOption | SearchSelectGroup)[] = [
    ...extra,
    ...SECTIONS.map((section) => ({
      label: section.label,
      options: accounts
        .filter((a) => section.types.includes(a.type))
        .map(accountOption),
    })),
  ];
  return <SearchSelect {...props} options={options} />;
}

/** The value an account's option is chosen by, and what it says. */
export function accountOption(account: AccountChoice): SearchSelectOption {
  const owes = isLiability(account.type);
  const description = [
    ACCOUNT_TYPE_LABEL[account.type],
    account.bank,
    account.last4 ? `ending ${account.last4}` : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return {
    value: account.id,
    label: accountLabel(account),
    description,
    keywords: account.last4 ?? undefined,
    trailing:
      account.balance === undefined ? undefined : (
        <span
          className={cn(
            "flex flex-col items-end leading-tight",
            !owes && account.balance < 0 && "text-destructive",
          )}
        >
          <span className="font-medium">
            {formatMoney(account.balance, account.currency)}
          </span>
          <span className="text-xs text-muted-foreground">
            {owes ? "owed" : "balance"}
          </span>
        </span>
      ),
  };
}
