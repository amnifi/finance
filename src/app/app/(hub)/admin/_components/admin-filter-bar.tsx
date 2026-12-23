"use client";

import { Funnel, LoaderCircle, Search, ShieldCheck, X } from "lucide-react";
import type { Route } from "next";
import { startTransition, useId, useOptimistic, useState } from "react";
import { useNavigate } from "@/components/app-shell/nav-progress";
import { IconTile } from "@/components/brand/primitives";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SearchSelect } from "@/components/ui/search-select";

const ROLE_OPTIONS = [
  { value: "admin", label: "Admins" },
  { value: "user", label: "Users" },
];

const STATUS_OPTIONS = [
  { value: "active", label: "Active" },
  { value: "banned", label: "Banned" },
  { value: "unverified", label: "Unverified email" },
];

/**
 * Search + role/status filters for the user list. Same `useOptimistic` +
 * `data-pending` shape as `data/status-filter-bar.tsx`, with a search box
 * added: typing is local state, and only submitting the form navigates —
 * a keystroke-per-request would hammer the list query for no gain.
 */
export function AdminFilterBar({
  basePath,
  search,
  role,
  status,
}: {
  basePath: Route | string;
  search?: string;
  role?: string;
  status?: string;
}) {
  const navigate = useNavigate();
  const [term, setTerm] = useState(search ?? "");
  const [optimisticSearch, setOptimisticSearch] = useOptimistic(search);
  const [optimisticRole, setOptimisticRole] = useOptimistic(role);
  const [optimisticStatus, setOptimisticStatus] = useOptimistic(status);
  const [isPending, setIsPending] = useOptimistic(false);
  const searchId = useId();
  const roleId = useId();
  const statusId = useId();

  function apply(next: { q?: string; role?: string; status?: string }) {
    const nextSearch = "q" in next ? next.q : optimisticSearch;
    const nextRole = "role" in next ? next.role : optimisticRole;
    const nextStatus = "status" in next ? next.status : optimisticStatus;

    const params = new URLSearchParams();
    if (nextSearch) params.set("q", nextSearch);
    if (nextRole) params.set("role", nextRole);
    if (nextStatus) params.set("status", nextStatus);
    const query = params.toString();

    startTransition(() => {
      setOptimisticSearch(nextSearch);
      setOptimisticRole(nextRole);
      setOptimisticStatus(nextStatus);
      setIsPending(true);
      // Filtering resets to page 1: page 4 of the old result set is rarely
      // page 4 of the new one.
      navigate(`${basePath}${query ? `?${query}` : ""}`);
    });
  }

  const hasFilters = Boolean(
    optimisticSearch || optimisticRole || optimisticStatus,
  );

  return (
    <div
      className="group surface rounded-2xl"
      data-pending={isPending ? "" : undefined}
      aria-busy={isPending}
    >
      <div className="flex items-center gap-2.5 px-4 py-3 sm:px-5">
        <IconTile icon={Funnel} tone="violet" size="xs" />
        <h2 className="text-base font-semibold text-balance text-foreground">
          Find a user
        </h2>
        {isPending ? (
          <LoaderCircle
            className="size-3.5 animate-spin text-info"
            role="status"
            aria-label="Loading users…"
          />
        ) : null}
      </div>

      <form
        className="flex flex-col gap-3 border-t border-border px-4 py-3 sm:px-5 lg:flex-row lg:items-end lg:gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          apply({ q: term.trim() || undefined });
        }}
      >
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <label
            htmlFor={searchId}
            className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground"
          >
            <Search className="size-3.5 text-info " />
            Name or email
          </label>
          <div className="flex gap-2">
            <Input
              id={searchId}
              name="q"
              type="search"
              value={term}
              onChange={(event) => setTerm(event.target.value)}
              placeholder="jane@example.com…"
              autoComplete="off"
              spellCheck={false}
              className="min-w-0 flex-1"
            />
            <Button type="submit" variant="outline">
              <Search />
              Search
            </Button>
          </div>
        </div>

        <div className="flex flex-col gap-1.5">
          <label
            htmlFor={roleId}
            className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground"
          >
            <ShieldCheck className="size-3.5 text-info " />
            Role
          </label>
          <SearchSelect
            className="w-full lg:w-40"
            id={roleId}
            value={optimisticRole ?? ""}
            onValueChange={(value) => apply({ role: value })}
          >
            <option value="">All roles</option>
            {ROLE_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </SearchSelect>
        </div>

        <div className="flex flex-col gap-1.5">
          <label
            htmlFor={statusId}
            className="text-xs font-medium text-muted-foreground"
          >
            Status
          </label>
          <SearchSelect
            className="w-full lg:w-48"
            id={statusId}
            value={optimisticStatus ?? ""}
            onValueChange={(value) => apply({ status: value })}
          >
            <option value="">Any status</option>
            {STATUS_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </SearchSelect>
        </div>

        {hasFilters ? (
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              setTerm("");
              apply({ q: undefined, role: undefined, status: undefined });
            }}
          >
            <X />
            Clear
          </Button>
        ) : null}
      </form>
    </div>
  );
}
