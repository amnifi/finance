/**
 * Dry-run report for the move from legacy teams to families. Changes nothing;
 * run it before applying drizzle/0051_families.sql and resolve what it lists.
 *
 *   pnpm exec tsx --env-file=.env scripts/audit-legacy-orgs.ts
 *
 * Multi-family memberships and unresolved roles or owners make the migration
 * fail (the unique index on member.user_id, and its checks), so they must be
 * fixed first. The last section is informational: people who reached someone
 * else's Finance or System Manager through a team and will only see their own
 * from the cutover. They should be told.
 */

import { sql } from "drizzle-orm";
import { db } from "../src/lib/db";
import { appAccess } from "../src/lib/db/schema/access";
import { member, organization, user } from "../src/lib/db/schema/auth";

const LEGACY_ROLES = new Set(["owner", "admin", "operator", "viewer"]);
const ROLE_AFTER: Record<string, string> = {
  owner: "owner",
  admin: "admin",
  operator: "member",
  viewer: "member",
};

/** Whether `table` exists yet: this runs before the branch's migrations, when
 * `app_access` (0050) isn't there. */
async function tableExists(table: string): Promise<boolean> {
  const { rows } = await db.execute<{ found: boolean }>(
    sql`select to_regclass(${`public.${table}`}) is not null as found`,
  );
  return rows[0]?.found === true;
}

async function main() {
  const hasAppAccess = await tableExists("app_access");
  const [orgs, members, users, grants] = await Promise.all([
    db.select().from(organization),
    db.select().from(member),
    db.select({ id: user.id, email: user.email, role: user.role }).from(user),
    hasAppAccess ? db.select().from(appAccess) : Promise.resolve([]),
  ]);

  const emailOf = new Map(users.map((u) => [u.id, u.email]));
  const label = (id: string) => `${id} <${emailOf.get(id) ?? "unknown"}>`;
  const userIds = new Set(users.map((u) => u.id));

  const membersOf = new Map<string, typeof members>();
  const orgsOf = new Map<string, string[]>();
  for (const row of members) {
    membersOf.set(row.organizationId, [
      ...(membersOf.get(row.organizationId) ?? []),
      row,
    ]);
    orgsOf.set(row.userId, [
      ...(orgsOf.get(row.userId) ?? []),
      row.organizationId,
    ]);
  }

  const multiFamily = [...orgsOf]
    .filter(([, ids]) => ids.length > 1)
    .map(([id, ids]) => `${label(id)} is in ${ids.join(", ")}`);

  const badOwners: string[] = [];
  const mismatched: string[] = [];
  const willRename: string[] = [];
  for (const org of orgs) {
    const rows = membersOf.get(org.id) ?? [];
    const owners = rows.filter((m) => m.role === "owner");
    if (rows.length > 0 && owners.length !== 1) {
      badOwners.push(
        `${org.id} slug=${org.slug} owners=${owners.length} (${owners.map((o) => label(o.userId)).join(", ") || "none"})`,
      );
    } else if (owners.length === 1 && owners[0].userId !== org.slug) {
      mismatched.push(
        `${org.id} slug=${org.slug} owner=${label(owners[0].userId)}`,
      );
    }
    if (userIds.has(org.slug)) {
      willRename.push(`${org.id} slug=${org.slug} gets a random family slug`);
    }
  }

  const unresolvedRoles = members
    .filter((m) => !LEGACY_ROLES.has(m.role) && m.role !== "member")
    .map(
      (m) =>
        `${m.id} org=${m.organizationId} user=${label(m.userId)} role=${m.role}`,
    );

  const roleChanges = members
    .filter((m) => ROLE_AFTER[m.role] && ROLE_AFTER[m.role] !== m.role)
    .map((m) => `${label(m.userId)} ${m.role} -> ${ROLE_AFTER[m.role]}`);

  // The old rule: a user with no shared team of their own, and exactly one
  // membership as a non-owner, acted on that team's owner's data. Everyone
  // else already acted on their own.
  const delegated: string[] = [];
  const ownerOf = new Map<string, string>();
  for (const org of orgs) {
    const owners = (membersOf.get(org.id) ?? []).filter(
      (m) => m.role === "owner",
    );
    if (owners.length === 1) ownerOf.set(org.id, owners[0].userId);
  }
  const heldApps = new Map<string, string[]>();
  for (const grant of grants) {
    heldApps.set(grant.userId, [
      ...(heldApps.get(grant.userId) ?? []),
      grant.app,
    ]);
  }
  for (const [userId, orgIds] of orgsOf) {
    const sharesOwn = orgIds.some((id) => {
      const rows = membersOf.get(id) ?? [];
      return (
        ownerOf.get(id) === userId && rows.some((m) => m.userId !== userId)
      );
    });
    const guest = orgIds.filter(
      (id) => ownerOf.has(id) && ownerOf.get(id) !== userId,
    );
    if (sharesOwn || guest.length !== 1) continue;
    const owner = ownerOf.get(guest[0]) as string;
    const role = (membersOf.get(guest[0]) ?? []).find(
      (m) => m.userId === userId,
    )?.role;
    const apps = hasAppAccess
      ? heldApps.get(userId)?.join(", ") || "no app grants"
      : "app grants not created yet";
    delegated.push(
      `${label(userId)} (${role}) reached ${label(owner)}'s Finance and System Manager; keeps only their own (${apps})`,
    );
  }

  const sections: [string, string[], string][] = [
    ["Users in more than one team", multiFamily, "BLOCKS the migration"],
    [
      "Teams with data but not exactly one owner",
      badOwners,
      "BLOCKS the migration",
    ],
    [
      "Members with a role outside owner/admin/operator/viewer",
      unresolvedRoles,
      "BLOCKS the migration",
    ],
    [
      "Teams whose slug is not their owner's user id",
      mismatched,
      "review; slugs are regenerated only when they equal a user id",
    ],
    ["Teams whose slug is a user id", willRename, "converted"],
    ["Role conversions", roleChanges, "operator/viewer become member"],
    [
      "Users who lose delegated Finance / System Manager access",
      delegated,
      "tell these people; nobody gains access",
    ],
  ];

  console.log(`${orgs.length} organizations, ${members.length} members`);
  if (!hasAppAccess) {
    console.log(
      "app_access does not exist yet (migration 0050 hasn't run): app grants are not reported.",
    );
  }
  for (const [title, lines, note] of sections) {
    console.log(`\n${title}: ${lines.length} (${note})`);
    for (const line of lines) console.log(`  ${line}`);
  }
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
