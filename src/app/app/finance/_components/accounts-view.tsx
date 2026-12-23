"use client";

import {
  Building2,
  Layers,
  Pencil,
  Plus,
  Scale,
  Smartphone,
  Trash2,
  Users,
} from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useId, useState } from "react";
import { IconTile } from "@/components/brand/primitives";
import { usageTone } from "@/components/brand/tone";
import {
  AnimatedAccordion,
  AnimatedAccordionContent,
  AnimatedAccordionItem,
  AnimatedAccordionTrigger,
} from "@/components/motiq/animated-accordion";
import {
  AnimatedTabs,
  AnimatedTabsContent,
  AnimatedTabsList,
  AnimatedTabsTrigger,
} from "@/components/motiq/animated-tabs";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import type {
  FinanceAccount,
  FinanceInstrument,
} from "@/lib/db/schema/finance";
import { type AccountChoice, accountChoices } from "@/lib/finance/batch";
import { billCards, owedOnBills } from "@/lib/finance/cards";
import type { FamilyScope } from "@/lib/finance/family-scope";
import {
  ACCOUNT_TYPE_LABEL,
  amountInputValue,
  cardUsage,
  financeDayKey,
  formatDayWithYear,
  formatMoney,
  formatMonthShort,
  formatRate,
  groupUsage,
  INSTRUMENT_TYPE_LABEL,
  isDeposit,
  isLiability,
  liabilitiesOwed,
  loanRepayment,
  loanSchedule,
  monthlyLoanInterest,
  projectMaturity,
} from "@/lib/finance/model";
import type { FinanceData } from "@/lib/finance/queries";
import type { AccountGrant } from "@/lib/finance/sharing";
import { ribbonStyle } from "@/lib/ribbon";
import { cn } from "@/lib/utils";
import {
  deleteAccount,
  deleteInstitution,
  deleteInstrument,
  deleteLimitGroup,
  reconcileAccount,
} from "../actions";
import {
  AccountSharingDialog,
  SharingContext,
  useSharing,
} from "./account-sharing";
import { ActionMenu, type MenuAction } from "./action-menu";
import {
  AccountDialog,
  InstitutionDialog,
  InstrumentDialog,
  LimitGroupDialog,
} from "./finance-dialogs";
import { FormDialog, TextField } from "./form-dialog";
import { ACCOUNT_TYPE_META, INSTRUMENT_TYPE_META } from "./meta";

/** The empty state's two first steps: a bank, or an account (cash needs none). */
export function AccountsToolbar({ data }: { data: FinanceData }) {
  return (
    <>
      <InstitutionDialog
        trigger={
          <Button size="sm" variant="outline" className="gap-1.5">
            <Building2 className="size-4" />
            Add bank
          </Button>
        }
      />
      <AccountDialog
        institutions={data.institutions}
        limitGroups={data.limitGroups}
        accounts={data.accounts}
        trigger={
          <Button size="sm" className="gap-1.5">
            <Plus className="size-4" />
            Add account
          </Button>
        }
      />
    </>
  );
}

/** Everything that can be added to the page, behind one "Add" button. */
function AddMenu({ data }: { data: FinanceData }) {
  const hasCards = data.accounts.some((a) => a.type === "credit_card");
  return (
    <ActionMenu
      label="Add"
      trigger={
        <Button size="sm" className="shrink-0 gap-1.5">
          <Plus className="size-4" />
          Add
        </Button>
      }
      actions={[
        {
          key: "account",
          label: "Account",
          icon: Plus,
          dialog: (trigger) => (
            <AccountDialog
              institutions={data.institutions}
              limitGroups={data.limitGroups}
              accounts={data.accounts}
              trigger={trigger}
            />
          ),
        },
        {
          key: "bank",
          label: "Bank",
          icon: Building2,
          dialog: (trigger) => <InstitutionDialog trigger={trigger} />,
        },
        {
          key: "instrument",
          label: "Debit card or UPI ID",
          icon: Smartphone,
          disabled: data.accounts.length === 0,
          dialog: (trigger) => (
            <InstrumentDialog
              accounts={accountChoices(data.accounts, data.institutions)}
              trigger={trigger}
            />
          ),
        },
        ...(hasCards
          ? [
              {
                key: "limit",
                label: "Shared limit",
                icon: Layers,
                dialog: (trigger: React.ReactElement) => (
                  <LimitGroupDialog
                    institutions={data.institutions}
                    trigger={trigger}
                  />
                ),
              },
            ]
          : []),
      ]}
    />
  );
}

/** The kinds of account the list can be narrowed to. */
type Kind = "all" | "everyday" | "cards" | "deposits" | "loans";

const KINDS: { value: Kind; label: string }[] = [
  { value: "all", label: "All" },
  { value: "everyday", label: "Everyday" },
  { value: "cards", label: "Cards" },
  { value: "deposits", label: "Deposits" },
  { value: "loans", label: "Loans" },
];

function kindOf(account: FinanceAccount): Exclude<Kind, "all"> {
  if (account.type === "credit_card") return "cards";
  if (account.type === "loan") return "loans";
  if (isDeposit(account.type)) return "deposits";
  return "everyday";
}

/**
 * Every bank as a section of its accounts, with tabs above for narrowing the
 * list to one kind of account. Each row shows its name, one line of status
 * and its balance; tapping it opens the rest.
 */
export function AccountsView({
  data,
  family,
  grants,
}: {
  data: FinanceData;
  /** The owner's family; null when they are in none (no sharing controls). */
  family: FamilyScope | null;
  grants: Record<string, AccountGrant[]>;
}) {
  const searchParams = useSearchParams();
  const wanted = searchParams.get("kind");
  const [kind, setKind] = useState<Kind>(
    KINDS.find((k) => k.value === wanted)?.value ?? "all",
  );
  // The kind lives in the address too, so a reload or a shared link keeps it.
  function changeKind(next: Kind) {
    setKind(next);
    const params = new URLSearchParams(window.location.search);
    if (next === "all") params.delete("kind");
    else params.set("kind", next);
    const query = params.toString();
    window.history.replaceState(
      null,
      "",
      query ? `?${query}` : window.location.pathname,
    );
  }
  const counts = new Map<Kind, number>([["all", data.accounts.length]]);
  for (const account of data.accounts) {
    const k = kindOf(account);
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  const tabs = KINDS.filter((k) => (counts.get(k.value) ?? 0) > 0);
  const showTabs = tabs.length > 2;
  // A kind with nothing left in it, say after deleting its last account, or
  // tabs hidden altogether, falls back to everything, so no account is left
  // behind a filter that can no longer be changed.
  const shown: Kind = showTabs && (counts.get(kind) ?? 0) > 0 ? kind : "all";

  return (
    <SharingContext.Provider value={{ family, grants }}>
      <AnimatedTabs
        value={shown}
        onValueChange={(value) => changeKind(value as Kind)}
        className="motiq"
      >
        <div className="flex items-center gap-3">
          <div className="-ml-4 min-w-0 flex-1 overflow-x-auto pl-4 [scrollbar-width:none] sm:ml-0 sm:pl-0 [&::-webkit-scrollbar]:hidden">
            {showTabs ? (
              <AnimatedTabsList
                aria-label="Kinds of account"
                className="border-border bg-card shadow-soft [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
              >
                {tabs.map(({ value, label }) => (
                  <AnimatedTabsTrigger
                    key={value}
                    value={value}
                    className="min-h-10 gap-1.5 text-sm"
                  >
                    {label}
                    <span className="text-xs text-muted-foreground tabular-nums">
                      {counts.get(value)}
                    </span>
                  </AnimatedTabsTrigger>
                ))}
              </AnimatedTabsList>
            ) : null}
          </div>
          <AddMenu data={data} />
        </div>
        {KINDS.map(({ value }) => (
          <AnimatedTabsContent key={value} value={value} className="mt-6">
            <Banks data={data} kind={value} />
          </AnimatedTabsContent>
        ))}
      </AnimatedTabs>
    </SharingContext.Provider>
  );
}

function Banks({ data, kind }: { data: FinanceData; kind: Kind }) {
  const matches = (a: FinanceAccount) => kind === "all" || kindOf(a) === kind;
  const cash = data.accounts.filter(
    (a) => a.institutionId === null && matches(a),
  );
  const banks = data.institutions.filter(
    (institution) =>
      kind === "all" ||
      data.accounts.some(
        (a) => a.institutionId === institution.id && matches(a),
      ),
  );

  // Each section with a rough height, in rows, so the two desktop columns
  // can be balanced: a heading, a line per account, and a block per shared
  // limit, which runs about two lines tall.
  const items: { key: string; weight: number; node: React.ReactNode }[] = [
    ...banks.map((institution) => {
      const rows = data.accounts.filter(
        (a) => a.institutionId === institution.id && matches(a),
      ).length;
      const limits =
        kind === "all" || kind === "cards"
          ? data.limitGroups.filter((g) => g.institutionId === institution.id)
              .length
          : 0;
      return {
        key: institution.id,
        weight: 1 + Math.max(rows, 1) + limits * 2,
        node: (
          <BankSection institutionId={institution.id} data={data} kind={kind} />
        ),
      };
    }),
    ...(cash.length > 0
      ? [
          {
            key: "cash",
            weight: 1 + cash.length,
            node: (
              <Section title="Cash in hand" accounts={cash}>
                <AccountList accounts={cash} data={data} />
              </Section>
            ),
          },
        ]
      : []),
  ];

  // Each section goes to whichever column is shorter so far, so a tall bank
  // does not leave the other column half empty.
  const columns: { index: number; item: (typeof items)[number] }[][] = [[], []];
  const heights = [0, 0];
  items.forEach((item, index) => {
    const column = (heights[0] ?? 0) <= (heights[1] ?? 0) ? 0 : 1;
    columns[column]?.push({ index, item });
    heights[column] = (heights[column] ?? 0) + item.weight;
  });

  return (
    // One column on a phone and tablet, in the banks' own order; two from
    // `lg`. Below `lg` each column is `display: contents`, so its sections
    // join one list and `order` puts them back in sequence.
    <div className="flex flex-col gap-8 lg:flex-row lg:items-start lg:gap-6">
      {columns.map((column, c) => (
        <div
          // biome-ignore lint/suspicious/noArrayIndexKey: two fixed columns
          key={c}
          className="contents lg:flex lg:min-w-0 lg:flex-1 lg:flex-col lg:gap-8"
        >
          {column.map(({ index, item }) => (
            <div
              key={item.key}
              style={{ order: index }}
              className="min-w-0 lg:order-none!"
            >
              {item.node}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

/**
 * A bank's or cash's section: a plain heading with what it holds and owes,
 * then its accounts on one surface.
 */
function Section({
  title,
  accounts,
  menu,
  children,
}: {
  title: string;
  accounts: FinanceAccount[];
  menu?: React.ReactNode;
  children: React.ReactNode;
}) {
  const id = useId();
  const inr = accounts.filter((a) => a.currency === "INR");
  const held = inr
    .filter((a) => !isLiability(a.type))
    .reduce((t, a) => t + a.balance, 0);
  const owed = liabilitiesOwed(inr);

  return (
    <section aria-labelledby={id}>
      <header className="mb-2.5 flex items-end gap-3 px-1">
        <div className="min-w-0 flex-1">
          <h2 id={id} className="truncate text-lg font-semibold tracking-tight">
            {title}
          </h2>
          {held !== 0 || owed > 0 ? (
            <p className="text-sm text-muted-foreground tabular-nums">
              {held !== 0 ? <>{formatMoney(held)} held</> : null}
              {held !== 0 && owed > 0 ? ", " : null}
              {owed > 0 ? <>{formatMoney(owed)} owed</> : null}
            </p>
          ) : null}
        </div>
        {menu ? <div className="-mr-1 shrink-0">{menu}</div> : null}
      </header>
      <div className="overflow-hidden surface rounded-2xl">{children}</div>
    </section>
  );
}

function AccountList({
  accounts,
  data,
}: {
  accounts: FinanceAccount[];
  data: FinanceData;
}) {
  // Cards on one statement sit together, at the first one's place, with
  // what they owe between them.
  const billOf = billCards(data.accounts);
  const placed = new Set<string>();
  const entries: FinanceAccount[][] = [];
  for (const account of accounts) {
    if (placed.has(account.id)) continue;
    const bill = billOf.get(account.id);
    const members = bill
      ? accounts.filter((a) => billOf.get(a.id) === bill)
      : [account];
    for (const member of members) placed.add(member.id);
    entries.push(members);
  }

  return (
    <AnimatedAccordion multiple className="divide-y divide-border">
      {entries.map((members) => {
        const [first] = members;
        if (!first) return null;
        if (members.length === 1) {
          return <AccountRow key={first.id} account={first} data={data} />;
        }
        return <SharedBill key={first.id} members={members} data={data} />;
      })}
    </AnimatedAccordion>
  );
}

/** Cards billed on one statement, and the total they owe on it. */
function SharedBill({
  members,
  data,
}: {
  members: FinanceAccount[];
  data: FinanceData;
}) {
  // One statement, so one card's credit offsets the other's debt.
  const owed = Math.max(
    0,
    members.reduce((sum, m) => sum + m.balance, 0),
  );
  return (
    <div>
      <div>
        <div className="divide-y divide-border">
          {members.map((member) => (
            <AccountRow
              key={member.id}
              account={member}
              data={data}
              onSharedBill
            />
          ))}
        </div>
        <p className="flex items-baseline justify-between gap-3 border-t border-border bg-muted/40 py-3 pr-14 pl-3.5 text-sm">
          <span className="min-w-0 text-muted-foreground">
            Total on one bill
            <span className="block truncate text-xs">
              {members.map((m) => m.name).join(" + ")}
            </span>
          </span>
          <span
            className={cn(
              "shrink-0 text-[15px] font-semibold tracking-tight tabular-nums",
              owed === 0 && "text-muted-foreground",
            )}
          >
            {formatMoney(owed)}
          </span>
        </p>
      </div>
    </div>
  );
}

function BankSection({
  institutionId,
  data,
  kind,
}: {
  institutionId: string;
  data: FinanceData;
  kind: Kind;
}) {
  const institution = data.institutions.find((i) => i.id === institutionId);
  if (!institution) return null;
  const all = data.accounts.filter((a) => a.institutionId === institutionId);
  const accounts = kind === "all" ? all : all.filter((a) => kindOf(a) === kind);
  const groups =
    kind === "all" || kind === "cards"
      ? data.limitGroups.filter((g) => g.institutionId === institutionId)
      : [];
  const hasCards = all.some((a) => a.type === "credit_card");

  const actions: MenuAction[] = [
    {
      key: "account",
      label: "Add account",
      icon: Plus,
      dialog: (trigger) => (
        <AccountDialog
          institutions={data.institutions}
          limitGroups={data.limitGroups}
          accounts={data.accounts}
          institutionId={institution.id}
          trigger={trigger}
        />
      ),
    },
    {
      key: "instrument",
      label: "Add debit card or UPI ID",
      icon: Smartphone,
      disabled: all.length === 0,
      dialog: (trigger) => (
        <InstrumentDialog
          accounts={accountChoices(all, data.institutions)}
          trigger={trigger}
        />
      ),
    },
    ...(hasCards
      ? [
          {
            key: "limit",
            label: "Add shared limit",
            icon: Layers,
            dialog: (trigger: React.ReactElement) => (
              <LimitGroupDialog
                institutions={data.institutions}
                institutionId={institution.id}
                trigger={trigger}
              />
            ),
          },
        ]
      : []),
    {
      key: "rename",
      label: "Rename bank",
      icon: Pencil,
      dialog: (trigger) => (
        <InstitutionDialog institution={institution} trigger={trigger} />
      ),
    },
    {
      key: "delete",
      label: "Delete bank",
      icon: Trash2,
      destructive: true,
      dialog: (trigger) => (
        <ConfirmDialog
          tone="destructive"
          title={`Delete ${institution.name}?`}
          description="Its accounts, payment methods and shared limits are deleted with it."
          confirmLabel="Delete bank"
          confirmText={institution.name}
          successMessage="Bank deleted"
          action={() => deleteInstitution(institution.id)}
          trigger={trigger}
        />
      ),
    },
  ];

  return (
    <Section
      title={institution.name}
      accounts={accounts}
      menu={
        <ActionMenu label={`Manage ${institution.name}`} actions={actions} />
      }
    >
      {accounts.length > 0 ? (
        <AccountList accounts={accounts} data={data} />
      ) : (
        <p className="px-4 py-8 text-center text-sm text-muted-foreground text-pretty">
          No accounts at {institution.name} yet. Add one from the menu above.
        </p>
      )}

      {groups.length > 0 ? <SharedLimits groups={groups} data={data} /> : null}
    </Section>
  );
}

function SharedLimits({
  groups,
  data,
}: {
  groups: FinanceData["limitGroups"];
  data: FinanceData;
}) {
  const billOf = billCards(data.accounts);
  return (
    <div className="space-y-3 border-t border-border bg-muted/20 px-4 py-4">
      <h3 className="text-sm font-medium text-muted-foreground text-balance">
        Shared limits
      </h3>
      <ul className="space-y-4">
        {groups.map((group) => {
          const pool = groupUsage(group, data.accounts);
          const members = data.accounts.filter(
            (a) => a.limitGroupId === group.id,
          );
          // A credit offsets debt only on its own statement.
          const owed = owedOnBills(members, billOf);
          return (
            <li key={group.id} className="space-y-2">
              <div className="flex items-start gap-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold">{group.name}</p>
                  <p className="truncate text-xs text-muted-foreground">
                    {members.length > 0
                      ? members.map((m) => m.name).join(", ")
                      : "No cards yet"}
                  </p>
                </div>
                {members.length > 1 ? (
                  <div className="shrink-0 text-right tabular-nums">
                    <p
                      className={cn(
                        "text-[15px] font-semibold tracking-tight",
                        owed === 0 && "text-muted-foreground",
                      )}
                    >
                      {formatMoney(owed)}
                    </p>
                    <p className="text-xs text-muted-foreground text-pretty">
                      owed
                    </p>
                  </div>
                ) : null}
                <div className="-mr-2 -mt-1 shrink-0">
                  <ActionMenu
                    label={`Actions for ${group.name}`}
                    actions={[
                      {
                        key: "edit",
                        label: "Edit shared limit",
                        icon: Pencil,
                        dialog: (trigger) => (
                          <LimitGroupDialog
                            group={group}
                            institutions={data.institutions}
                            trigger={trigger}
                          />
                        ),
                      },
                      {
                        key: "delete",
                        label: "Delete shared limit",
                        icon: Trash2,
                        destructive: true,
                        dialog: (trigger) => (
                          <ConfirmDialog
                            tone="destructive"
                            title={`Delete ${group.name}?`}
                            description="Cards with a limit of their own keep it and stop sharing."
                            confirmLabel="Delete"
                            successMessage="Shared limit deleted"
                            action={() => deleteLimitGroup(group.id)}
                            trigger={trigger}
                          />
                        ),
                      },
                    ]}
                  />
                </div>
              </div>
              <UsageBar percent={pool.percent} label={`${group.name} used`} />
              <p className="flex flex-wrap justify-between gap-x-3 text-xs text-muted-foreground tabular-nums">
                <span>
                  {formatMoney(pool.used)} of {formatMoney(pool.limit)} used
                </span>
                <span className="font-medium text-foreground">
                  {formatMoney(pool.available)} available
                </span>
              </p>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

const USAGE_FILL = {
  emerald: "bg-success",
  amber: "bg-warning",
  rose: "bg-destructive",
} as const;

/** A thin bar for how much of a limit is used, green to red as it fills. */
function UsageBar({
  percent,
  label,
  tone,
}: {
  percent: number;
  label: string;
  /** Overrides the usage colour, e.g. green for a loan being repaid. */
  tone?: keyof typeof USAGE_FILL;
}) {
  const value = Math.min(100, Math.max(0, percent));
  // usageTone only answers emerald, amber or rose.
  const fill = tone ?? (usageTone(value) as keyof typeof USAGE_FILL);
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(value)}
      className="h-1.5 overflow-hidden rounded-full bg-muted"
    >
      <div
        className={cn(
          "grow-x h-full origin-left rounded-full",
          USAGE_FILL[fill],
        )}
        style={{ width: `${Math.max(value > 0 ? 2 : 0, value)}%` }}
      />
    </div>
  );
}

/** One fact in an opened row: a small label over its value. */
type Fact = { label: string; value: React.ReactNode };

function AccountRow({
  account,
  data,
  onSharedBill = false,
}: {
  account: FinanceAccount;
  data: FinanceData;
  /** Its figure is left to the bill's total: alone it means nothing. */
  onSharedBill?: boolean;
}) {
  const meta = ACCOUNT_TYPE_META[account.type];
  const instruments = data.instruments.filter(
    (i) => i.accountId === account.id,
  );
  const isCard = account.type === "credit_card";
  const owes = isLiability(account.type);
  const today = financeDayKey(new Date());
  const projection = projectMaturity(account, today);
  const isLoan = account.type === "loan";
  const repayment = isLoan ? loanRepayment(account) : null;
  const loanInterest = isLoan ? monthlyLoanInterest(account) : null;
  const schedule = isLoan ? loanSchedule(account, today) : null;
  const credit = cardUsage(account, data.limitGroups, data.accounts);
  const group = account.limitGroupId
    ? data.limitGroups.find((g) => g.id === account.limitGroupId)
    : undefined;
  const sameBank = data.accounts.filter(
    (a) => a.institutionId === account.institutionId,
  );
  // Overdrawn reads red. A card or loan below zero is in credit, the
  // bank owing the owner, so it reads as money held, not as debt.
  const inCredit = owes && account.balance < 0;
  const alarming = owes ? account.balance > 0 : account.balance < 0;
  const matured = !!account.maturityDate && account.maturityDate <= today;

  // The one line under the name: what the owner checks this account for.
  const status = isCard
    ? account.dueDay
      ? `Bill due ${nextDue(today, account.dueDay)}`
      : ACCOUNT_TYPE_LABEL[account.type]
    : isLoan && account.installment
      ? `EMI ${formatMoney(account.installment)}${account.dueDay ? ` due ${nextDue(today, account.dueDay)}` : " a month"}`
      : account.maturityDate
        ? `${matured ? "Matured" : "Matures"} ${formatDayWithYear(account.maturityDate)}`
        : account.type === "cash"
          ? "Wallet"
          : ACCOUNT_TYPE_LABEL[account.type];

  const facts: Fact[] = [];
  if (account.interestRate != null)
    facts.push({
      label: "Rate",
      value: `${formatRate(account.interestRate)} a year`,
    });
  if (account.installment && !isLoan)
    facts.push({
      label: "Installment",
      value: `${formatMoney(account.installment)} a month`,
    });
  if (isCard && account.statementDay)
    facts.push({
      label: "Statement",
      value: `On the ${ordinal(account.statementDay)}`,
    });
  if (group) facts.push({ label: "Shared limit", value: group.name });
  if (account.maturityDate && (isCard || (isLoan && account.installment)))
    facts.push({
      label: matured ? "Matured" : "Matures",
      value: formatDayWithYear(account.maturityDate),
    });
  if (facts.length > 0)
    facts.unshift({ label: "Type", value: ACCOUNT_TYPE_LABEL[account.type] });

  const showCredit = !!credit && credit.limit > 0 && !group;
  const rdNeedsDetails =
    !projection &&
    account.type === "recurring_deposit" &&
    !!account.maturityDate &&
    account.maturityDate > today;
  const hasDetails =
    facts.length > 0 ||
    showCredit ||
    !!projection ||
    rdNeedsDetails ||
    (!!repayment && !!account.loanAmount) ||
    !!schedule ||
    !!loanInterest ||
    instruments.length > 0 ||
    // Check balance lives in the opened row, so anything it applies to opens.
    !owes;

  const summary = (
    <span className="flex min-w-0 flex-1 items-center gap-3">
      {/* On a phone the name needs the width more than the icon does. */}
      <span
        aria-hidden="true"
        style={ribbonStyle(account.id)}
        className="hidden size-9 shrink-0 items-center justify-center rounded-xl bg-(--ribbon)/12 text-(--ribbon) sm:inline-flex [&_svg]:size-4"
      >
        <meta.icon />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-semibold text-foreground">
          {account.name}
          {account.last4 ? (
            <span className="font-normal text-muted-foreground">
              {" "}
              ••{account.last4}
            </span>
          ) : null}
        </span>
        <span
          className={cn(
            "block truncate text-xs font-normal text-muted-foreground",
            matured && "text-warning",
          )}
        >
          {status}
        </span>
      </span>
      <span className="shrink-0 text-right tabular-nums">
        {onSharedBill ? null : (
          <span
            className={cn(
              "block text-[15px] leading-tight font-semibold tracking-tight text-foreground",
              // Only an overdrawn account reads red; money owed on a card or
              // loan is just a figure until it is overdue.
              alarming && !owes
                ? "text-destructive"
                : account.balance === 0 && "text-muted-foreground",
            )}
          >
            {formatMoney(
              inCredit ? -account.balance : account.balance,
              account.currency,
            )}
          </span>
        )}
        {/* On a shared bill the pool's room is shown once, under Shared
            limits, so it is not repeated here where a balance would sit. */}
        {(inCredit || credit) && onSharedBill ? null : inCredit ||
          credit ||
          projection ? (
          <span className="block text-xs font-normal text-muted-foreground">
            {inCredit
              ? "in credit"
              : credit
                ? `${formatMoney(credit.available)} left`
                : `${formatMoney(projection?.amount ?? 0)} at maturity`}
          </span>
        ) : null}
      </span>
    </span>
  );

  const sharing = useSharing();
  const menu = (
    <ActionMenu
      label={`Actions for ${account.name}`}
      actions={[
        {
          key: "edit",
          label: "Edit account",
          icon: Pencil,
          dialog: (trigger) => (
            <AccountDialog
              account={account}
              institutions={data.institutions}
              limitGroups={data.limitGroups}
              accounts={data.accounts}
              trigger={trigger}
            />
          ),
        },
        ...(sharing.family
          ? [
              {
                key: "sharing",
                label: "Family sharing",
                icon: Users,
                dialog: (trigger: React.ReactElement) => (
                  <AccountSharingDialog
                    accountId={account.id}
                    accountName={account.name}
                    defaultScope={account.defaultScope}
                    trigger={trigger}
                  />
                ),
              },
            ]
          : []),
        {
          key: "delete",
          label: "Delete account",
          icon: Trash2,
          destructive: true,
          dialog: (trigger) => (
            <ConfirmDialog
              tone="destructive"
              title={`Delete ${account.name}?`}
              description={
                instruments.length > 0
                  ? `Its ${instruments.length === 1 ? "payment method is" : `${instruments.length} payment methods are`} deleted with it.`
                  : undefined
              }
              confirmLabel="Delete"
              successMessage="Account deleted"
              action={() => deleteAccount(account.id)}
              trigger={trigger}
            />
          ),
        },
      ]}
    />
  );

  return (
    <AnimatedAccordionItem value={account.id} className="border-0">
      <div className="flex items-center pr-1.5 transition-colors hover:bg-muted/40">
        {hasDetails ? (
          <div className="min-w-0 flex-1">
            <AnimatedAccordionTrigger className="min-h-16 gap-2 py-3 pl-3.5 focus-visible:ring-inset sm:pl-4">
              {summary}
            </AnimatedAccordionTrigger>
          </div>
        ) : (
          <div className="flex min-h-16 min-w-0 flex-1 items-center gap-2 py-3 pl-3.5 sm:pl-4">
            {summary}
            {/* Holds the chevron's place, so balances line up down the list. */}
            <span aria-hidden="true" className="w-[18px] shrink-0" />
          </div>
        )}
        <div className="shrink-0">{menu}</div>
      </div>

      {hasDetails ? (
        <AnimatedAccordionContent className="text-foreground">
          <div className="space-y-4 px-3.5 pt-1 sm:pl-[3.75rem] sm:pr-14">
            {facts.length > 0 ? (
              <dl className="grid grid-cols-2 gap-x-4 gap-y-3">
                {facts.map((fact) => (
                  <div key={fact.label} className="min-w-0">
                    <dt className="text-xs text-muted-foreground">
                      {fact.label}
                    </dt>
                    <dd className="truncate text-sm">{fact.value}</dd>
                  </div>
                ))}
              </dl>
            ) : null}

            {showCredit && credit ? (
              <div className="space-y-1.5">
                <UsageBar
                  percent={credit.percent}
                  label={`${account.name} used`}
                />
                <p className="flex justify-between gap-3 text-xs text-muted-foreground tabular-nums">
                  <span>
                    {formatMoney(credit.used)} of {formatMoney(credit.limit)}{" "}
                    used
                  </span>
                  <span>{Math.round(credit.percent)}%</span>
                </p>
              </div>
            ) : null}

            {projection ? (
              <div className="space-y-1.5">
                {projection.installments ? (
                  <UsageBar
                    percent={
                      (projection.installments.paid /
                        Math.max(1, projection.installments.total)) *
                      100
                    }
                    tone="emerald"
                    label={`${account.name} installments paid`}
                  />
                ) : null}
                <p className="text-sm text-muted-foreground tabular-nums">
                  <span className="font-medium text-success">
                    +{formatMoney(projection.interest)} interest
                  </span>{" "}
                  on {formatMoney(projection.invested)}
                  {projection.installments
                    ? ` put in over ${projection.installments.total} installments (${projection.installments.paid} paid so far)`
                    : ""}
                  , compounded quarterly.
                </p>
              </div>
            ) : rdNeedsDetails ? (
              <p className="text-sm text-muted-foreground text-pretty">
                Add the start date, installment and rate to see what it pays at
                maturity.
              </p>
            ) : null}

            {repayment && account.loanAmount ? (
              <div className="space-y-1.5">
                <UsageBar
                  percent={repayment.percent}
                  tone="emerald"
                  label={`${account.name} repaid`}
                />
                <p className="flex flex-wrap justify-between gap-x-3 text-xs text-muted-foreground tabular-nums">
                  <span>
                    {formatMoney(repayment.repaid)} of{" "}
                    {formatMoney(account.loanAmount)} repaid
                  </span>
                  <span>{Math.round(repayment.percent)}%</span>
                </p>
              </div>
            ) : null}

            {schedule && "emisLeft" in schedule ? (
              <dl className="grid grid-cols-2 gap-x-4 gap-y-3 tabular-nums">
                <div className="min-w-0">
                  <dt className="text-xs text-muted-foreground">
                    {schedule.nextEmi
                      ? `Next EMI, ${formatDayWithYear(schedule.nextEmi)}`
                      : "Next EMI"}
                  </dt>
                  <dd className="text-sm">
                    <span className="font-medium">
                      {formatMoney(schedule.nextInterest)}
                    </span>{" "}
                    interest
                    <span className="block">
                      <span className="font-medium text-success">
                        {formatMoney(schedule.nextPrincipal)}
                      </span>{" "}
                      principal
                    </span>
                  </dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-xs text-muted-foreground">Left to pay</dt>
                  <dd className="text-sm">
                    {schedule.emisLeft}{" "}
                    {schedule.emisLeft === 1 ? "EMI" : "EMIs"}, last in{" "}
                    {formatMonthShort(schedule.lastEmiMonth)}
                    {schedule.interestLeft > 0 ? (
                      <span className="block">
                        {formatMoney(schedule.interestLeft)} interest
                      </span>
                    ) : null}
                  </dd>
                </div>
              </dl>
            ) : schedule ? (
              <p className="text-sm text-destructive text-pretty">
                The EMI doesn’t cover the month’s interest, so this loan never
                gets paid off. Check the EMI and the rate.
              </p>
            ) : loanInterest ? (
              <p className="text-sm text-muted-foreground tabular-nums">
                About{" "}
                <span className="font-medium text-foreground">
                  {formatMoney(loanInterest)} interest
                </span>{" "}
                this month on what is still owed.
              </p>
            ) : null}

            {instruments.length > 0 ? (
              <div className="space-y-1.5">
                <h3 className="text-xs text-muted-foreground">Pays with</h3>
                <ul className="divide-y divide-border rounded-xl border border-border">
                  {instruments.map((instrument) => (
                    <InstrumentRow
                      key={instrument.id}
                      instrument={instrument}
                      accounts={accountChoices(sameBank, data.institutions)}
                    />
                  ))}
                </ul>
              </div>
            ) : null}

            {owes ? null : (
              <ReconcileDialog
                account={account}
                trigger={
                  <Button size="sm" variant="outline" className="gap-1.5">
                    <Scale className="size-4" />
                    Check balance
                  </Button>
                }
              />
            )}
          </div>
        </AnimatedAccordionContent>
      ) : null}
    </AnimatedAccordionItem>
  );
}

/** A debit card or UPI ID that spends from the account. */
function InstrumentRow({
  instrument,
  accounts,
}: {
  instrument: FinanceInstrument;
  accounts: AccountChoice[];
}) {
  const meta = INSTRUMENT_TYPE_META[instrument.type];
  return (
    <li className="flex min-w-0 items-center gap-3 py-1 pr-1 pl-3">
      <IconTile icon={meta.icon} tone={meta.tone} size="xs" />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium">{instrument.label}</p>
        <p className="truncate text-xs text-muted-foreground">
          {INSTRUMENT_TYPE_LABEL[instrument.type]}
          {instrument.identifier
            ? ` · ${instrument.type === "debit_card" ? `••${instrument.identifier}` : instrument.identifier}`
            : ""}
        </p>
      </div>
      <ActionMenu
        label={`Actions for ${instrument.label}`}
        actions={[
          {
            key: "edit",
            label: "Edit payment method",
            icon: Pencil,
            dialog: (trigger) => (
              <InstrumentDialog
                instrument={instrument}
                accounts={accounts}
                trigger={trigger}
              />
            ),
          },
          {
            key: "delete",
            label: "Delete payment method",
            icon: Trash2,
            destructive: true,
            dialog: (trigger) => (
              <ConfirmDialog
                tone="destructive"
                title={`Delete ${instrument.label}?`}
                confirmLabel="Delete"
                successMessage="Payment method deleted"
                action={() => deleteInstrument(instrument.id)}
                trigger={trigger}
              />
            ),
          },
        ]}
      />
    </li>
  );
}

const DAY_MONTH = new Intl.DateTimeFormat("en-IN", {
  timeZone: "UTC",
  day: "numeric",
  month: "short",
});

/**
 * The next date a monthly due day falls on, counted from today (both
 * `YYYY-MM-DD`), as "14 Dec (in 24 days)". A day past the end of a short
 * month falls on its last day.
 */
function nextDue(today: string, dueDay: number): string {
  const [y = 1970, m = 1, d = 1] = today.split("-").map(Number);
  const dayIn = (year: number, month: number) =>
    Math.min(dueDay, new Date(Date.UTC(year, month, 0)).getUTCDate());
  let year = y;
  let month = m;
  let day = dayIn(year, month);
  if (day < d) {
    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
    day = dayIn(year, month);
  }
  const due = Date.UTC(year, month - 1, day);
  const days = Math.round((due - Date.UTC(y, m - 1, d)) / 86_400_000);
  const when =
    days === 0 ? "today" : days === 1 ? "tomorrow" : `in ${days} days`;
  return `${DAY_MONTH.format(new Date(due))} (${when})`;
}

function ordinal(day: number): string {
  const suffix =
    day % 10 === 1 && day !== 11
      ? "st"
      : day % 10 === 2 && day !== 12
        ? "nd"
        : day % 10 === 3 && day !== 13
          ? "rd"
          : "th";
  return `${day}${suffix}`;
}

/**
 * "Count your cash": enter what the account really holds and the gap is
 * recorded, so money that slipped away unrecorded shows up as spending.
 */
function ReconcileDialog({
  account,
  trigger,
}: {
  account: FinanceAccount;
  trigger: React.ReactElement;
}) {
  const id = useId();
  return (
    <FormDialog
      icon={Scale}
      tone="emerald"
      title={`Check ${account.name}’s balance`}
      description={`The app has ${formatMoney(account.balance, account.currency)}. Enter what ${account.type === "cash" ? "you have in hand" : "the bank shows"}; the difference is recorded. Money missing is filed as Unaccounted spending.`}
      submitLabel="Record the difference"
      successMessage="Balance checked"
      action={reconcileAccount}
      trigger={trigger}
    >
      <input type="hidden" name="id" value={account.id} />
      <TextField
        id={`${id}-actual`}
        name="actual"
        label="Real balance now (₹)"
        inputMode="decimal"
        defaultValue={amountInputValue(account.balance)}
        required
      />
    </FormDialog>
  );
}
