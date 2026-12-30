"use client";

import {
  createLibrary,
  defineComponent,
  Renderer,
  useRenderNode,
} from "@openuidev/react-lang";
import { createContext, useContext, useEffect, useState } from "react";
import { z } from "zod";
import {
  type Dashboard,
  type DashboardChange,
  dashboardMonth,
  dashboardProgram,
  type Panel,
  panel,
  panelLabels,
} from "@/lib/finance/dashboard";
import { FINANCE_TIME_ZONE, toWallClock } from "@/lib/finance/model";
import { readDashboard } from "../dashboard-reads";
import { ChartBlock } from "./assistant-blocks";

type Data = Awaited<ReturnType<typeof readDashboard>>;
type Filters = Parameters<typeof readDashboard>[0]["filters"];
type Preview = (change: DashboardChange) => void;
type Props = {
  layout: Dashboard;
  preview?: Preview;
  active: boolean;
  revision: number;
};
type State = {
  layout: Dashboard;
  data: Data;
  preview?: Preview;
  filters: Filters;
  search: (filters: Filters) => void;
  compare: boolean;
  toggleCompare: () => void;
};
const Context = createContext<State | null>(null);
const control =
  "min-h-11 w-full min-w-0 max-w-full rounded-lg border bg-background px-3 text-sm text-foreground";
const button =
  "min-h-11 min-w-11 rounded-lg border bg-background px-3 py-2 text-sm font-medium hover:bg-muted disabled:opacity-50";
const primary = `${button} bg-primary text-primary-foreground hover:bg-primary/90`;
const currency = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  minimumFractionDigits: 0,
});
function money(amount: number | null | undefined) {
  return amount == null ? "—" : currency.format(amount);
}
function field(form: FormData, key: string) {
  return String(form.get(key) ?? "").trim();
}
function useDashboard() {
  const ctx = useContext(Context);
  if (!ctx) throw new Error("Missing dashboard");
  return ctx;
}
function Insights() {
  const {
    data: { summary: s, pace },
    compare,
    toggleCompare,
  } = useDashboard();
  if (!s) return null;
  return (
    <>
      <p>
        {s.period} · through {s.through}
      </p>
      <dl>
        {[
          ["Income", money(s.income)],
          ["Spending", money(s.spending)],
          ["Net cash flow", money(s.netFlow)],
          ["Estimated repeats in 7 days", money(s.estimatedRepeatsNext7Days)],
        ].map(([label, value]) => (
          <div
            key={label}
            className="flex flex-wrap justify-between gap-2 py-1"
          >
            <dt>{label}</dt>
            <dd className="font-semibold tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      {s.upcoming.map((p) => (
        <p key={p.merchantKey}>
          {p.next} · {p.label} · {money(p.amount)}
        </p>
      ))}
      <button
        type="button"
        className={button}
        aria-pressed={compare}
        onClick={toggleCompare}
      >
        {compare ? "Hide spending pace" : "Compare spending pace"}
      </button>
      {pace ? (
        <div className="overflow-x-auto">
          <ChartBlock
            animate={false}
            block={{
              kind: "chart",
              type: "line",
              title: "Cumulative spending by day",
              series: pace.previousByDay
                ? ["Current", "Previous"]
                : ["Current"],
              data: pace.netSpendingByDay.map((v, i) => ({
                label: String(i + 1),
                values: {
                  Current: v ?? 0,
                  Previous: pace.previousByDay?.[i] ?? 0,
                },
              })),
            }}
          />
        </div>
      ) : null}
    </>
  );
}
function Spending() {
  const {
    data: { spending },
    search,
  } = useDashboard();
  if (!spending?.length) return <p>No confirmed spending this month.</p>;
  const largest = Math.max(1, ...spending.map((row) => row.total ?? 0));
  return (
    <>
      <p className="text-muted-foreground">
        Confirmed money out, excluding card payments. Select a category to
        explore related transactions.
      </p>
      {spending.map((row) => (
        <button
          type="button"
          key={row.categoryId ?? "none"}
          className="block min-h-11 w-full rounded-md py-2 text-left hover:bg-muted"
          onClick={() =>
            search(
              row.categoryId
                ? { categoryId: row.categoryId }
                : { uncategorised: true },
            )
          }
        >
          <span className="flex flex-wrap justify-between gap-1">
            {row.category}
            <strong>{money(row.total)}</strong>
          </span>
          <span className="mt-1 block h-2 rounded-full bg-muted">
            <span
              className="block h-full rounded-full bg-primary"
              style={{ width: `${(100 * (row.total ?? 0)) / largest}%` }}
            />
          </span>
        </button>
      ))}
    </>
  );
}
function Choices({ expense = false }: { expense?: boolean }) {
  const {
    layout,
    filters,
    data: { accounts, categories },
  } = useDashboard();
  const defaults = expense ? layout : filters;
  return (
    <>
      <label>
        Account
        <select
          name="accountId"
          required={expense}
          defaultValue={defaults.accountId ?? ""}
          className={control}
        >
          <option value="">
            {expense ? "Choose an account" : "All accounts"}
          </option>
          {accounts?.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
              {a.last4 ? ` · ${a.last4}` : ""}
            </option>
          ))}
        </select>
      </label>
      <label>
        Category
        <select
          name="categoryId"
          defaultValue={
            !expense && filters.uncategorised
              ? "none"
              : (defaults.categoryId ?? "")
          }
          className={control}
        >
          <option value="">{expense ? "Automatic" : "All categories"}</option>
          {!expense ? <option value="none">Uncategorised</option> : null}
          {categories
            ?.filter((c) => !expense || c.kind === "expense")
            .map((c) => (
              <option key={c.id} value={c.id}>
                {c.path}
              </option>
            ))}
        </select>
      </label>
    </>
  );
}
function Transactions() {
  const {
    filters,
    data: { transactions: t },
    search,
  } = useDashboard();
  const offset = filters.offset ?? 0;
  if (!t) return null;
  return (
    <>
      <form
        className="grid min-w-0 gap-2"
        key={JSON.stringify(filters)}
        onSubmit={(event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          const categoryId = field(form, "categoryId");
          search({
            accountId: field(form, "accountId") || undefined,
            query: field(form, "query") || undefined,
            ...(categoryId === "none"
              ? { uncategorised: true }
              : { categoryId: categoryId || undefined }),
          });
        }}
      >
        <label>
          Search
          <input
            className={control}
            name="query"
            type="search"
            maxLength={100}
            defaultValue={filters.query}
          />
        </label>
        <Choices />
        <button className={button} type="submit">
          Apply filters
        </button>
      </form>
      <p>
        {t.matching} matches · Confirmed in {money(t.moneyIn)} · out{" "}
        {money(t.moneyOut)}
      </p>
      {t.rows.map((row) => (
        <details key={row.id}>
          <summary className="min-h-11 cursor-pointer py-2">
            {row.description} · {row.direction === "credit" ? "+" : "−"}
            {row.currency === "INR"
              ? money(row.amount)
              : `${row.currency} ${row.amount}`}
          </summary>
          <p>
            {row.at.replace("T", " ")} · {row.account} ·{" "}
            {row.category ?? "Uncategorised"} · {row.status}
          </p>
        </details>
      ))}
      <div className="flex flex-wrap gap-2">
        {offset > 0 ? (
          <button
            type="button"
            className={button}
            onClick={() => search({ ...filters, offset: offset - 10 })}
          >
            Previous
          </button>
        ) : null}
        {offset + 10 < t.matching ? (
          <button
            type="button"
            className={button}
            onClick={() => search({ ...filters, offset: offset + 10 })}
          >
            Next
          </button>
        ) : null}
      </div>
    </>
  );
}
function Expense() {
  const {
    layout: { expense },
    data: { familyEnabled },
    preview,
  } = useDashboard();
  return (
    <form
      className="grid min-w-0 gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        preview?.({
          name: "save_transaction",
          input: {
            amount: Number(field(form, "amount")),
            description: field(form, "description"),
            accountId: field(form, "accountId"),
            categoryId: field(form, "categoryId") || undefined,
            occurredAt: field(form, "occurredAt"),
            scope: field(form, "scope"),
            direction: "debit",
            type: "transaction",
          },
        });
      }}
    >
      <label>
        Amount (₹)
        <input
          className={control}
          type="number"
          step="0.01"
          min="0.01"
          required
          name="amount"
          defaultValue={expense?.amount}
        />
      </label>
      <label>
        Description
        <input
          className={control}
          name="description"
          maxLength={80}
          required
          pattern=".*\S.*"
          defaultValue={expense?.description}
        />
      </label>
      <label>
        When ({FINANCE_TIME_ZONE})
        <input
          className={control}
          name="occurredAt"
          type="datetime-local"
          required
          defaultValue={expense?.occurredAt ?? toWallClock(new Date())}
        />
      </label>
      <Choices expense />
      <label>
        Visibility
        <select
          className={control}
          name="scope"
          required
          defaultValue={expense?.scope ?? ""}
        >
          <option value="">Choose visibility</option>
          <option value="personal">Personal</option>
          {familyEnabled ? <option value="family">Family</option> : null}
        </select>
      </label>
      <button type="submit" className={primary} disabled={!preview}>
        Review expense
      </button>
    </form>
  );
}
function Settlement() {
  const {
    data: { settlement },
    preview,
  } = useDashboard();
  const [selected, setIds] = useState<string[]>([]);
  const ids = selected.filter((id) =>
    settlement?.some(
      (row) => row.id === id && !row.paid && row.suggestion?.kind !== "near",
    ),
  );
  if (!settlement?.length) return <p>No settlement lines for this month.</p>;
  return (
    <>
      <p>
        Only select payments already made. A send-later payment records money
        set aside.
      </p>
      {settlement.map((row) => (
        <div key={row.id}>
          <label className="flex min-h-11 items-center gap-3">
            <input
              type="checkbox"
              className="size-5 shrink-0"
              disabled={
                !!row.paid ||
                row.section === "budget" ||
                row.suggestion?.kind === "near" ||
                !preview
              }
              checked={!!row.paid || ids.includes(row.id)}
              onChange={(event) =>
                setIds(
                  event.target.checked
                    ? [...ids, row.id]
                    : ids.filter((id) => id !== row.id),
                )
              }
            />
            <span>
              {row.name} · {money(row.amount)}
              {row.sendLater ? " · set aside" : ""}
              <span className="block text-xs text-muted-foreground">
                {row.link?.replaceAll("_", " ") ?? row.section}
                {row.suggestion
                  ? " · " +
                    row.suggestion.kind +
                    " bank match " +
                    money(row.suggestion.amount)
                  : ""}
              </span>
            </span>
          </label>
          {row.suggestion?.kind === "near" && !row.paid ? (
            <button
              type="button"
              className={button}
              disabled={!preview}
              onClick={() =>
                preview?.({
                  name: "pay_settlement_item",
                  input: {
                    id: row.id,
                    transactionId: row.suggestion?.transactionId,
                  },
                })
              }
            >
              Review match · {row.suggestion.description} ·{" "}
              {row.suggestion.at.slice(0, 10)} · {money(row.suggestion.amount)}
            </button>
          ) : null}
        </div>
      ))}
      <p>
        Exact alerts link automatically. Near matches need separate
        confirmation.
      </p>
      <button
        type="button"
        disabled={!preview || !ids.length || ids.length > 50}
        className={primary}
        onClick={() =>
          preview?.({
            name: "pay_settlement_items",
            input: { ids, confirmSuggestions: false },
          })
        }
      >
        Review {ids.length} payments
      </button>
    </>
  );
}
function Cards() {
  const {
    data: { accounts, bills, sharedLimits },
  } = useDashboard();
  const [onlyDue, setOnlyDue] = useState(false);
  const cards = accounts?.filter((a) => a.type === "credit_card") ?? [];
  if (!cards.length) return <p>No credit cards.</p>;
  return (
    <>
      <label className="flex min-h-11 items-center gap-2">
        <input
          type="checkbox"
          checked={onlyDue}
          onChange={() => setOnlyDue(!onlyDue)}
        />
        Unpaid bills only
      </label>
      {cards.map((card) => {
        const bill = bills?.find((b) => b.coversAccountIds.includes(card.id));
        if (onlyDue && (!bill || bill.paid)) return null;
        const pool = sharedLimits?.find((g) => g.id === card.limitGroupId);
        const limit = pool?.creditLimit ?? card.creditLimit;
        const used = pool?.used ?? card.billBalance;
        return (
          <div key={card.id} className="border-t py-2">
            <strong>
              {card.name} {card.last4 ? `··${card.last4}` : ""}
            </strong>
            <p>
              {pool ? `Shared limit · ${pool.name}` : "Balance"} · {money(used)}
              {limit && used != null
                ? " of " +
                  money(limit) +
                  " (" +
                  Math.round((used * 100) / limit) +
                  "%)"
                : ""}
            </p>
            {bill ? (
              <p>
                {bill.coversAccountIds.length > 1
                  ? `Shared bill · ${bill.card} · `
                  : ""}
                {bill.paid
                  ? "Paid"
                  : money(bill.remaining) +
                    (bill.overdue ? " overdue" : " due") +
                    " · " +
                    bill.dueDate}
              </p>
            ) : (
              <p>No current bill</p>
            )}
          </div>
        );
      })}
    </>
  );
}
function Family() {
  const {
    data: { family },
  } = useDashboard();
  return (
    <>
      <p>Your confirmed expenses by visibility</p>
      {["personal", "family"].map((scope) => {
        const row = family?.find((r) => r.scope === scope);
        return (
          <details key={scope}>
            <summary className="min-h-11 cursor-pointer py-2 capitalize">
              {scope} · {money(row?.total ?? 0)}
            </summary>
            {row?.transactions ?? 0} expenses ·{" "}
            {scope === "family" ? "Shared with family" : "Private"}
          </details>
        );
      })}
    </>
  );
}
function Automation() {
  const {
    layout: { rule },
    data: { rules },
    preview,
  } = useDashboard();
  return (
    <>
      <details>
        <summary className="min-h-11 cursor-pointer py-2">
          {rules?.length} existing mail rules
        </summary>
        {rules?.map((r) => (
          <p key={r.id}>
            {r.name} ·{" "}
            {r.autoImport
              ? r.autoConfirm
                ? "Auto-confirm"
                : "Review imports"
              : "Off"}
          </p>
        ))}
      </details>
      <form
        className="grid min-w-0 gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          const subject = field(form, "subject");
          preview?.({
            name: "save_mail_query",
            input: {
              name: field(form, "name"),
              conditions: {
                combinator: "and",
                conditions: [
                  { field: "from", value: field(form, "from") },
                  ...(subject ? [{ field: "subject", value: subject }] : []),
                ],
              },
            },
          });
        }}
      >
        <label>
          New rule name
          <input
            className={control}
            required
            maxLength={60}
            name="name"
            defaultValue={rule?.name}
          />
        </label>
        <label>
          Bank sender address or domain
          <input
            className={control}
            required
            maxLength={300}
            name="from"
            defaultValue={rule?.from}
          />
        </label>
        <label>
          Subject contains (optional)
          <input
            className={control}
            maxLength={300}
            name="subject"
            defaultValue={rule?.subject}
          />
        </label>
        <p>New rules start with imports and automatic confirmation off.</p>
        <button disabled={!preview} type="submit" className={primary}>
          Review rule
        </button>
      </form>
    </>
  );
}

const views = {
  Insights,
  Spending,
  Transactions,
  Expense,
  Settlement,
  Cards,
  Family,
  Automation,
};
const root = defineComponent({
  name: "Dashboard",
  description: "Finance dashboard",
  props: z.object({ children: z.array(z.any()) }),
  component: ({ props }) => (
    <div className="grid min-w-0 gap-4">{useRenderNode()(props.children)}</div>
  ),
});
const financeLibrary = createLibrary({
  root: "Dashboard",
  components: [
    root,
    ...panel.options.map((name) => {
      const View = views[name];
      return defineComponent({
        name,
        description: panelLabels[name],
        props: z.object({}),
        component: () => (
          <section className="min-w-0 space-y-2 border-t pt-3">
            <h4 className="font-semibold">{panelLabels[name]}</h4>
            <View />
          </section>
        ),
      });
    }),
  ],
});

export function DashboardPanels(state: State) {
  return (
    <Context.Provider value={state}>
      <Renderer
        library={financeLibrary}
        response={dashboardProgram(state.layout)}
        isStreaming={false}
      />
    </Context.Provider>
  );
}

export default function FinanceDashboard({
  layout,
  active,
  preview,
  revision,
}: Props) {
  const [open, setOpen] = useState(active);
  const [panels, setPanels] = useState(layout.panels);
  const [month, setMonth] = useState(
    () => layout.month ?? toWallClock(new Date()).slice(0, 7),
  );
  const [filters, setFilters] = useState<Filters>({
    query: layout.query,
    accountId: layout.accountId,
    categoryId: layout.categoryId,
  });
  const [compare, setCompare] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [loaded, setLoaded] = useState<{ key: string; data: Data | null }>();
  const request = JSON.stringify({ month, panels, filters, compare });
  const key = JSON.stringify([request, refresh, revision]);
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    readDashboard(JSON.parse(request))
      .then((data) => {
        if (!cancelled) setLoaded({ data, key });
      })
      .catch(() => {
        if (!cancelled) setLoaded({ key, data: null });
      });
    return () => {
      cancelled = true;
    };
  }, [open, key, request]);
  function search(next: Filters) {
    setFilters(next);
    if (!panels.includes("Transactions"))
      setPanels([...panels, "Transactions"]);
  }
  const data = loaded?.data;
  const loading = loaded?.key !== key;
  const calendar = panels.some((p) =>
    ["Transactions", "Spending", "Family", "Settlement"].includes(p),
  );
  return (
    <div className="min-w-0 space-y-3 text-sm [overflow-wrap:anywhere]">
      <button
        className="min-h-11 w-full text-left text-base font-semibold"
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {open ? "▾" : "▸"} {layout.title}
      </button>
      {open ? (
        <>
          <div className="flex flex-wrap items-end gap-2">
            {calendar ? (
              <label className="min-w-0">
                Calendar month
                <input
                  type="month"
                  className={control}
                  value={month}
                  onChange={(event) => {
                    if (dashboardMonth.safeParse(event.target.value).success) {
                      setMonth(event.target.value);
                      setFilters({ ...filters, offset: 0 });
                    }
                  }}
                />
              </label>
            ) : null}
            <button
              type="button"
              className={button}
              onClick={() => setRefresh(refresh + 1)}
            >
              Refresh
            </button>
          </div>
          <details>
            <summary className="min-h-11 cursor-pointer py-3 font-medium">
              Customize and save
            </summary>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                const form = new FormData(event.currentTarget);
                preview?.({
                  name: "save_dashboard",
                  input: {
                    title: field(form, "title"),
                    panels,
                    ...(form.has("pin") ? { month } : {}),
                  },
                });
              }}
            >
              <label>
                Dashboard name
                <input
                  name="title"
                  defaultValue={layout.title}
                  className={control}
                  maxLength={64}
                  required
                />
              </label>
              {panel.options.map((name: Panel) => (
                <label key={name} className="flex min-h-11 items-center gap-2">
                  <input
                    type="checkbox"
                    checked={panels.includes(name)}
                    disabled={panels.length === 1 && panels.includes(name)}
                    onChange={() =>
                      setPanels(
                        panels.includes(name)
                          ? panels.filter((p) => p !== name)
                          : [...panels, name],
                      )
                    }
                  />
                  {panelLabels[name]}
                </label>
              ))}
              {calendar ? (
                <label className="flex min-h-11 items-center gap-2">
                  <input
                    type="checkbox"
                    name="pin"
                    defaultChecked={!!layout.month}
                  />
                  Always use {month}
                </label>
              ) : null}
              <p>
                Save the layout in a new chat. Filters, results and form entries
                stay out of the saved layout.
              </p>
              <button type="submit" className={button} disabled={!preview}>
                Review saved layout
              </button>
            </form>
          </details>
          {loading ? <p role="status">Loading live figures…</p> : null}
          {data ? (
            <div inert={loading} aria-busy={loading}>
              <DashboardPanels
                layout={{ ...layout, panels }}
                data={data}
                preview={preview}
                filters={filters}
                search={search}
                compare={compare}
                toggleCompare={() => setCompare(!compare)}
              />
            </div>
          ) : !loading ? (
            <p role="status">Couldn’t load the dashboard. Try Refresh.</p>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
