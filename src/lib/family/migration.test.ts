import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { invitation, member, organization, user } from "@/lib/db/schema/auth";

const STEPS = readFileSync("drizzle/0051_families.sql", "utf8")
  .split("--> statement-breakpoint")
  .map((step) => step.trim())
  .filter(Boolean);

/** The data-conversion steps of the migration, which run before its indexes
 * (the test database is already migrated, so only these can be replayed). */
const CONVERSION = STEPS.slice(
  0,
  STEPS.findIndex((step) => step.startsWith("DROP INDEX")),
);

async function runConversion() {
  for (const step of CONVERSION) {
    await db.execute(step as never);
  }
}

async function seedUser() {
  const id = randomUUID();
  await db.insert(user).values({ id, name: "U", email: `${id}@example.com` });
  return id;
}

async function seedTeam(slug: string, members: [string, string][]) {
  const id = randomUUID();
  await db.insert(organization).values({ id, name: "Team", slug });
  for (const [userId, role] of members) {
    await db
      .insert(member)
      .values({ id: randomUUID(), organizationId: id, userId, role });
  }
  return id;
}

describe("0051_families data conversion", () => {
  it("maps legacy roles and rewrites user-id slugs to random ones", async () => {
    const [owner, admin, operator, viewer] = [
      await seedUser(),
      await seedUser(),
      await seedUser(),
      await seedUser(),
    ];
    const orgId = await seedTeam(owner, [
      [owner, "owner"],
      [admin, "admin"],
      [operator, "operator"],
      [viewer, "viewer"],
    ]);
    await db.insert(invitation).values({
      id: randomUUID(),
      organizationId: orgId,
      email: "x@example.com",
      role: "operator",
      expiresAt: new Date(Date.now() + 1000),
      inviterId: owner,
    });
    const kept = await seedTeam("legacy-name", [[await seedUser(), "owner"]]);

    await runConversion();

    const roles = await db
      .select()
      .from(member)
      .where(eq(member.organizationId, orgId));
    expect(Object.fromEntries(roles.map((r) => [r.userId, r.role]))).toEqual({
      [owner]: "owner",
      [admin]: "admin",
      [operator]: "member",
      [viewer]: "member",
    });
    const [org] = await db
      .select()
      .from(organization)
      .where(eq(organization.id, orgId));
    expect(org.slug).toMatch(/^family-[0-9a-f-]{36}$/);
    expect(org.slug).not.toBe(owner);
    const [untouched] = await db
      .select()
      .from(organization)
      .where(eq(organization.id, kept));
    expect(untouched.slug).toBe("legacy-name");
    const [invite] = await db.select().from(invitation);
    expect(invite.role).toBe("member");
  });

  it("fails loudly on a role it cannot map, changing nothing", async () => {
    const owner = await seedUser();
    const stranger = await seedUser();
    await seedTeam("t", [
      [owner, "owner"],
      [stranger, "superuser"],
    ]);
    await expect(runConversion()).rejects.toThrow(/unresolved member roles/);
  });
});
