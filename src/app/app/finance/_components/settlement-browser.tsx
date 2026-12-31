"use client";

import { type TransitionStartFunction, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { toast } from "@/components/ui/toast";
import { CURRENCIES } from "@/lib/finance/currencies";
import {
  amountInputValue,
  DIRECTION_LABEL,
  formatMoney,
  TRANSACTION_STATUS_LABEL,
  TRANSACTION_TYPE_LABEL,
} from "@/lib/finance/model";
import { SHEET_SORTS } from "@/lib/finance/sheet-query";
import {
  type BrowserData,
  browseSettlementTransactions,
  mapSettlementTransaction,
} from "../settlement-transaction-actions";
import type { LineView } from "./settlement-types";

const control =
  "block h-11 w-full min-w-0 rounded-xl border border-input bg-background px-3 text-sm";
const pageSize = 20;
const title = (s: string) =>
  s.replaceAll("_", " ").replace(/^./, (c) => c.toUpperCase());
function Filter({
  label,
  name,
  options,
  defaultValue,
}: {
  label: string;
  name: string;
  defaultValue?: string;
  options: readonly (string | { id: string; name: string })[];
}) {
  return (
    <label className="min-w-0">
      {label}
      <select name={name} defaultValue={defaultValue} className={control}>
        <option value="">
          {name === "sort" ? "Date" : name === "dir" ? "Descending" : "All"}
        </option>
        {options.map((o) =>
          typeof o === "string" ? (
            <option key={o} value={o}>
              {title(o)}
            </option>
          ) : (
            <option key={o.id} value={o.id}>
              {o.name}
            </option>
          ),
        )}
      </select>
    </label>
  );
}

const choices = (labels: Record<string, string>) =>
  Object.entries(labels).map(([id, name]) => ({ id, name }));

function Filters({
  data,
  account,
  amount,
}: {
  data: BrowserData;
  account: string;
  amount: string;
}) {
  return (
    <div className="grid grid-cols-1 gap-3 pb-3 md:grid-cols-2">
      <Filter
        label="Paying account"
        name="account"
        options={data.accounts}
        defaultValue={account}
      />
      <Filter label="Destination" name="to" options={data.accounts} />
      <Filter label="Category" name="category" options={data.categories} />
      <label className="flex min-h-11 items-center gap-2">
        <input type="checkbox" name="uncategorised" value="1" />
        Uncategorised only
      </label>
      <Filter
        label="Type"
        name="type"
        options={choices(TRANSACTION_TYPE_LABEL)}
      />
      <Filter
        label="Direction"
        name="direction"
        options={choices(DIRECTION_LABEL)}
      />
      <Filter
        label="Status"
        name="status"
        options={choices(TRANSACTION_STATUS_LABEL)}
      />
      <Filter
        label="Source"
        name="source"
        options={["manual", "gmail", "statement"]}
      />
      <Filter label="Pay cycle" name="cycle" options={data.cycles} />
      <label>
        Month
        <input className={control} name="month" type="month" />
      </label>
      <label>
        From
        <input className={control} name="from" type="date" />
      </label>
      <label>
        Through
        <input className={control} name="until" type="date" />
      </label>
      <label>
        Amount
        <input
          className={control}
          maxLength={40}
          name="amount"
          defaultValue={amount}
          placeholder="500, >=500 or 100-500"
        />
      </label>
      <Filter
        label="Currency"
        name="currency"
        options={CURRENCIES.map((c) => c.code)}
      />
      <label>
        Payee
        <input className={control} maxLength={100} name="payee" />
      </label>
      <label>
        Notes
        <input className={control} maxLength={100} name="notes" />
      </label>
      <Filter label="Sort by" name="sort" options={SHEET_SORTS.slice(1)} />
      <Filter
        label="Order"
        name="dir"
        options={[{ id: "asc", name: "Ascending" }]}
      />
    </div>
  );
}

export function SettlementBrowser({
  line,
  mode,
  setMode,
  pending,
  startTransition,
  close,
}: {
  line: LineView;
  mode: "browse" | "create";
  setMode: (mode: "alerts" | "browse" | "create") => void;
  pending: boolean;
  startTransition: TransitionStartFunction;
  close: () => void;
}) {
  const [data, setData] = useState<BrowserData | null>(null);
  const [query, setQuery] = useState<{
    filters: Record<string, string>;
    offset: number;
  }>({ filters: {}, offset: 0 });
  const [formKey, setFormKey] = useState(0);
  function clearFilters() {
    setPicked("");
    setFormKey((key) => key + 1);
    setQuery({ filters: { account: "", amount: "" }, offset: 0 });
  }
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [picked, setPicked] = useState("");
  useEffect(() => {
    let live = true;
    setLoading(true);
    setError("");
    setPicked("");
    browseSettlementTransactions(line.id, query.filters, query.offset, pageSize)
      .then((result) => {
        if (!live) return;
        if (result.ok) setData(result.data);
        else setError(result.error);
        setLoading(false);
      })
      .catch(() => {
        if (live) {
          setError("Could not load transactions. Try again.");
          setLoading(false);
        }
      });
    return () => {
      live = false;
    };
  }, [query, line.id]);
  const p = data?.payment;
  const account = query.filters.account ?? p?.accountId ?? "";
  const amount = query.filters.amount ?? amountInputValue(p?.amount);
  const selected = data?.rows.find((r) => r.id === picked);
  const creating = mode === "create";
  function save(form: FormData) {
    if (!p) return;
    form.set("id", line.id);
    form.set("paymentId", p.id);
    setError("");
    startTransition(async () => {
      try {
        const answer = await mapSettlementTransaction(form);
        if (!answer.ok) {
          setError(answer.error);
          return;
        }
        toast.add({
          type: "success",
          title: `Transaction linked to ${line.name}`,
        });
        close();
      } catch {
        setError("Could not save. Refresh the settlement before retrying.");
      }
    });
  }
  return (
    <>
      <DialogHeader className="pr-8">
        <DialogTitle>
          {creating ? "Create transaction" : "Browse transactions"}
        </DialogTitle>
        <DialogDescription>
          {line.name} · {line.accountName} · {formatMoney(line.amount ?? 0)}
          {creating
            ? " · Complete the recorded payment without charging the account twice."
            : " · Select a debit from the paying account."}
        </DialogDescription>
      </DialogHeader>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          disabled={pending}
          variant="ghost"
          className="h-11"
          onClick={() => setMode("alerts")}
        >
          Back to alerts
        </Button>
        <Button
          type="button"
          disabled={pending}
          variant="outline"
          className="h-11"
          onClick={() => {
            if (error) clearFilters();
            setError("");
            setMode(creating ? "browse" : "create");
          }}
        >
          {creating ? "Browse transactions" : "Create transaction"}
        </Button>
      </div>
      {data ? (
        <form
          key={formKey}
          className={creating ? "hidden" : "grid gap-2"}
          onSubmit={(e) => {
            e.preventDefault();
            e.stopPropagation();
            const filters: Record<string, string> = {};
            for (const [k, v] of new FormData(e.currentTarget))
              if (v || k === "account" || k === "amount")
                filters[k] = String(v);
            setQuery({ filters, offset: 0 });
            e.currentTarget.querySelector("details")?.removeAttribute("open");
          }}
        >
          <input
            type="search"
            className={control}
            name="q"
            maxLength={100}
            aria-label="Search transactions"
            placeholder="Search description, reference, payee or notes"
          />
          <details>
            <summary className="min-h-11 cursor-pointer py-3 font-semibold">
              Filters and sorting
              {account
                ? ` · ${data.accounts.find((a) => a.id === account)?.name}`
                : ""}
              {amount
                ? ` · ${amount === amountInputValue(data.payment.amount) ? formatMoney(data.payment.amount, data.payment.currency) : amount}`
                : ""}
            </summary>
            <Filters data={data} account={account} amount={amount} />
          </details>
          <div className="flex gap-2">
            <Button type="submit" className="h-11 flex-1" disabled={pending}>
              Search
            </Button>
            <Button
              type="button"
              onClick={clearFilters}
              variant="outline"
              className="h-11"
              disabled={pending}
            >
              Clear filters
            </Button>
          </div>
        </form>
      ) : null}
      {loading ? (
        <p role="status">Loading transactions…</p>
      ) : creating && p ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            e.stopPropagation();
            save(new FormData(e.currentTarget));
          }}
        >
          <fieldset
            disabled={pending}
            className="grid min-w-0 grid-cols-1 gap-3 md:grid-cols-2"
          >
            <p className="md:col-span-2">
              {p.account} → {p.plan}
              {p.scope === "family" ? " · Shared with family" : ""}
            </p>
            <label>
              Amount ({p.currency})
              <input
                className={control}
                name="amount"
                required
                inputMode="decimal"
                defaultValue={amountInputValue(p.amount)}
              />
            </label>
            <label>
              Date and time
              <input
                className={control}
                name="at"
                required
                type="datetime-local"
                defaultValue={p.at}
              />
            </label>
            <label>
              Description
              <input
                className={control}
                name="description"
                required
                maxLength={80}
                defaultValue={p.description}
              />
            </label>
            <label>
              Payee
              <input
                className={control}
                name="payee"
                maxLength={80}
                defaultValue={p.payee ?? ""}
              />
            </label>
            <label>
              Reference
              <input
                className={control}
                name="reference"
                maxLength={80}
                defaultValue={p.reference ?? ""}
              />
            </label>
            <label>
              Notes
              <input
                className={control}
                name="notes"
                maxLength={500}
                defaultValue={p.notes ?? ""}
              />
            </label>
            <Button className="h-11 md:col-span-2" type="submit">
              {pending ? "Saving…" : "Create and link"}
            </Button>
          </fieldset>
        </form>
      ) : data && !error ? (
        <fieldset disabled={pending} className="grid min-w-0 gap-3">
          <legend className="sr-only">Transactions</legend>
          <div
            key={query.offset}
            className="grid max-h-[34dvh] gap-2 overflow-y-auto overscroll-contain"
          >
            {!data.rows.length ? (
              <p>
                No transactions found. Try other filters or create a
                transaction.
              </p>
            ) : null}
            {data.rows.map((r) => (
              <label
                key={r.id}
                className="flex min-h-11 cursor-pointer items-start gap-3 rounded-xl border p-3 has-checked:border-primary has-checked:bg-primary/5 has-disabled:cursor-default has-disabled:text-muted-foreground"
              >
                <input
                  className="mt-1 size-4 shrink-0"
                  type="radio"
                  name={`mapping-${line.id}`}
                  checked={r.id === picked}
                  disabled={!!r.reason}
                  onChange={() => setPicked(r.id)}
                />
                <span className="min-w-0 flex-1 wrap-anywhere">
                  <span className="flex flex-wrap justify-between gap-1 text-sm font-medium">
                    <span>{r.payee || r.description}</span>
                    <b>
                      {r.direction === "credit" ? "+" : "−"}
                      {formatMoney(r.amount, r.currency)}
                    </b>
                  </span>
                  <span className="block">
                    {[
                      r.at.replace("T", " "),
                      r.account,
                      r.destination || r.category,
                      r.reference,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                  {title(r.type)} · {title(r.source)} · {title(r.status)}
                  {r.reason ? (
                    <span className="font-semibold"> · {r.reason}</span>
                  ) : null}
                </span>
              </label>
            ))}
          </div>
          <div className="flex items-center justify-between">
            <Button
              type="button"
              variant="outline"
              className="h-11"
              disabled={!query.offset}
              onClick={() =>
                setQuery({ ...query, offset: query.offset - pageSize })
              }
            >
              Previous
            </Button>
            Page {query.offset / pageSize + 1}
            <Button
              type="button"
              variant="outline"
              className="h-11"
              disabled={!data.more}
              onClick={() =>
                setQuery({ ...query, offset: query.offset + pageSize })
              }
            >
              Next
            </Button>
          </div>
          {selected ? (
            <p>
              Confirm {formatMoney(selected.amount, selected.currency)} for{" "}
              {data.payment.plan}. This replaces the recorded payment and
              applies the line’s category or destination.
              {data.payment.scope === "family"
                ? " This transaction will be shared with family."
                : ""}
            </p>
          ) : null}
          <Button
            type="button"
            className="h-11"
            disabled={!selected}
            onClick={() => {
              const form = new FormData();
              form.set("transactionId", picked);
              save(form);
            }}
          >
            {pending ? "Linking…" : "Link transaction"}
          </Button>
        </fieldset>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </>
  );
}
