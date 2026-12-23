import { and, count, desc, eq, gt, ilike, inArray, or, sql } from "drizzle-orm";
import { grantedAppsByUser } from "@/lib/app-access";
import type { AppSlug } from "@/lib/app-slugs";
import { grantedUserIds } from "@/lib/capabilities";
import { db } from "@/lib/db";
import { session, user } from "@/lib/db/schema/auth";
import { SITE_ADMIN_ROLE } from "./roles";

export type AdminUserRoleFilter = "admin" | "user";
export type AdminUserStatusFilter = "banned" | "active" | "unverified";

export type AdminUserFilters = {
  search?: string;
  role?: AdminUserRoleFilter;
  status?: AdminUserStatusFilter;
};

export type AdminUserRow = {
  id: string;
  name: string;
  email: string;
  emailVerified: boolean;
  image: string | null;
  role: string | null;
  isAdmin: boolean;
  banned: boolean;
  banReason: string | null;
  banExpires: Date | null;
  createdAt: Date;
  /** Live (unexpired) sessions, so an admin can see who is actually signed in. */
  activeSessions: number;
  /** Apps granted by row. A site admin has every app by role and shows none. */
  apps: AppSlug[];
  /** May start a family: always for a site admin, else only by grant. */
  canCreateFamily: boolean;
};

export type AdminStats = {
  total: number;
  admins: number;
  banned: number;
  unverified: number;
};

/**
 * `user.role` stores one role or a comma-separated list, so matching "is an
 * admin" in SQL means matching a list member, not the whole column. Spaces
 * are stripped first: `"admin, user"` is the same list as `"admin,user"`.
 */
const isAdminRole = sql<boolean>`concat(',', replace(coalesce(${user.role}, ''), ' ', ''), ',') like ${`%,${SITE_ADMIN_ROLE},%`}`;

/** A ban with a past `banExpires` is spent — better-auth lets those users
 * sign in again — so neither the filters nor the row badge treat it as a
 * live ban. Written as one SQL fragment so the same definition can be a
 * `where` clause and a selected column. */
const isBanned = sql<boolean>`(${user.banned} = true and (${user.banExpires} is null or ${user.banExpires} > now()))`;

function whereFor(filters: AdminUserFilters) {
  const clauses = [];

  const search = filters.search?.trim();
  if (search) {
    const pattern = `%${search}%`;
    clauses.push(or(ilike(user.email, pattern), ilike(user.name, pattern)));
  }

  if (filters.role === "admin") clauses.push(isAdminRole);
  // Everyone who isn't an admin, including the rows whose `role` was never
  // written (accounts created before the admin plugin set a default).
  if (filters.role === "user") clauses.push(sql`not (${isAdminRole})`);

  if (filters.status === "banned") clauses.push(isBanned);
  if (filters.status === "active") clauses.push(sql`not (${isBanned})`);
  if (filters.status === "unverified")
    clauses.push(eq(user.emailVerified, false));

  return clauses.length ? and(...clauses) : undefined;
}

export async function countUsers(filters: AdminUserFilters = {}) {
  const [row] = await db
    .select({ total: count() })
    .from(user)
    .where(whereFor(filters));
  return row?.total ?? 0;
}

export async function listUsers(
  filters: AdminUserFilters & { limit: number; offset: number },
): Promise<AdminUserRow[]> {
  const rows = await db
    .select({
      id: user.id,
      name: user.name,
      email: user.email,
      emailVerified: user.emailVerified,
      image: user.image,
      role: user.role,
      isAdmin: isAdminRole,
      banned: isBanned,
      banReason: user.banReason,
      banExpires: user.banExpires,
      createdAt: user.createdAt,
    })
    .from(user)
    .where(whereFor(filters))
    .orderBy(desc(user.createdAt))
    .limit(filters.limit)
    .offset(filters.offset);

  if (rows.length === 0) return [];

  // One grouped query for the page's rows rather than a join on the list
  // above, which would otherwise have to group every selected column.
  const sessionCounts = await db
    .select({ userId: session.userId, total: count() })
    .from(session)
    .where(
      and(
        inArray(
          session.userId,
          rows.map((row) => row.id),
        ),
        gt(session.expiresAt, sql`now()`),
      ),
    )
    .groupBy(session.userId);

  const byUser = new Map(
    sessionCounts.map((row) => [row.userId, row.total] as const),
  );
  const ids = rows.map((row) => row.id);
  const appsByUser = await grantedAppsByUser(ids);
  const familyCreators = await grantedUserIds(ids, "family.create");

  return rows.map((row) => ({
    ...row,
    activeSessions: byUser.get(row.id) ?? 0,
    apps: appsByUser.get(row.id) ?? [],
    canCreateFamily: row.isAdmin || familyCreators.has(row.id),
  }));
}

/** The four numbers on the dashboard's stat row. */
export async function getAdminStats(): Promise<AdminStats> {
  const [row] = await db
    .select({
      total: count(),
      admins: sql<number>`count(*) filter (where ${isAdminRole})`.mapWith(
        Number,
      ),
      banned: sql<number>`count(*) filter (where ${isBanned})`.mapWith(Number),
      unverified:
        sql<number>`count(*) filter (where ${user.emailVerified} = false)`.mapWith(
          Number,
        ),
    })
    .from(user);

  return row ?? { total: 0, admins: 0, banned: 0, unverified: 0 };
}
