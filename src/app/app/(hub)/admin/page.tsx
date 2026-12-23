import { ShieldCheck, ShieldX, UserCog, Users } from "lucide-react";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import {
  PageHeader,
  StatCard,
  StatusPill,
} from "@/components/brand/primitives";
import { ListPagination } from "@/components/data/list-pagination";
import { getSiteAdminSession } from "@/lib/admin/guard";
import {
  type AdminUserRoleFilter,
  type AdminUserStatusFilter,
  countUsers,
  getAdminStats,
  listUsers,
} from "@/lib/admin/queries";
import { familiesByUser } from "@/lib/family/access";
import { clampPage, parseEnum, single } from "@/lib/list-query";
import { AdminFilterBar } from "./_components/admin-filter-bar";
import { CreateUserDialog } from "./_components/create-user-dialog";
import { UsersTable } from "./_components/users-table";

export const metadata: Metadata = {
  title: "Administration",
};

export const dynamic = "force-dynamic";

const PAGE_SIZE = 25;
const BASE_PATH = "/app/admin";

const ROLE_FILTERS = [
  "admin",
  "user",
] as const satisfies readonly AdminUserRoleFilter[];
const STATUS_FILTERS = [
  "active",
  "banned",
  "unverified",
] as const satisfies readonly AdminUserStatusFilter[];

function buildUrl(params: Record<string, string | number | undefined>) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value) search.set(key, String(value));
  }
  const query = search.toString();
  return `${BASE_PATH}${query ? `?${query}` : ""}`;
}

export default async function AdminPage({
  searchParams,
}: PageProps<"/app/admin">) {
  // Site admins only. Everyone else is bounced to the hub rather than shown
  // a 403 — the dashboard's existence isn't interesting to them, and every
  // action behind it is re-checked server-side anyway.
  const session = await getSiteAdminSession();
  if (!session) redirect("/app");

  const query = await searchParams;
  const search = single(query.q)?.trim() || undefined;
  const role = parseEnum<AdminUserRoleFilter>(single(query.role), ROLE_FILTERS);
  const status = parseEnum<AdminUserStatusFilter>(
    single(query.status),
    STATUS_FILTERS,
  );

  const requestedPageRaw = single(query.page);
  const requestedPage = Number.parseInt(requestedPageRaw ?? "1", 10);
  const safeRequestedPage =
    Number.isFinite(requestedPage) && requestedPage > 0 ? requestedPage : 1;

  const filters = { search, role, status };
  const [stats, total, users] = await Promise.all([
    getAdminStats(),
    countUsers(filters),
    listUsers({
      ...filters,
      limit: PAGE_SIZE,
      offset: (safeRequestedPage - 1) * PAGE_SIZE,
    }),
  ]);

  const families = await familiesByUser(users.map((u) => u.id));

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const page = clampPage(requestedPageRaw, totalPages);
  if (page !== safeRequestedPage) {
    redirect(
      buildUrl({ q: search, role, status, page: page > 1 ? page : undefined }),
    );
  }

  const hasFilters = Boolean(search || role || status);

  return (
    <div className="group space-y-4 lg:space-y-6">
      <PageHeader
        icon={UserCog}
        tone="violet"
        title="Administration"
        badge={
          <StatusPill tone="violet" icon={ShieldCheck}>
            Site admin
          </StatusPill>
        }
        description="Every Finance account on this install: create them, set roles, ban, reset passwords, and sign in as them to debug."
        actions={<CreateUserDialog />}
      />

      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        <StatCard
          icon={Users}
          tone="brand"
          label="Accounts"
          value={stats.total}
          caption="Total registered users"
        />
        <StatCard
          icon={ShieldCheck}
          tone="violet"
          label="Admins"
          value={stats.admins}
          caption="Can reach this page"
        />
        <StatCard
          icon={ShieldX}
          tone="rose"
          label="Banned"
          value={stats.banned}
          caption="Blocked from signing in"
        />
        <StatCard
          icon={UserCog}
          tone="amber"
          label="Unverified"
          value={stats.unverified}
          caption="Email not confirmed"
        />
      </div>

      <AdminFilterBar
        basePath={BASE_PATH}
        search={search}
        role={role}
        status={status}
      />

      <div className="space-y-4 transition-opacity lg:space-y-6 group-has-data-pending:opacity-60">
        <UsersTable
          users={users}
          families={Object.fromEntries(
            [...families].map(([id, f]) => [
              id,
              { name: f.name, role: f.role },
            ]),
          )}
          currentUserId={session.user.id}
          hasFilters={hasFilters}
        />

        <ListPagination
          basePath={BASE_PATH}
          page={page}
          totalPages={totalPages}
          params={{ q: search, role, status }}
        />
      </div>
    </div>
  );
}
