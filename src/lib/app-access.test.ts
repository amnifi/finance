import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { actAs } from "@/lib/actions";
import { db } from "@/lib/db";
import { appAccess } from "@/lib/db/schema/access";
import { auditLogs } from "@/lib/db/schema/audit";
import { member, organization, user } from "@/lib/db/schema/auth";
import { authorize } from "@/lib/finance/action-context";
import { appsFor, hasApp, replaceUserApps, requireApp } from "./app-access";

vi.mock("@/lib/auth", () => ({ auth: {} }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

async function seedUser(role?: string) {
  const id = randomUUID();
  const [row] = await db
    .insert(user)
    .values({ id, name: "Test User", email: `${id}@example.com`, role })
    .returning();
  return row;
}

async function denials(userId: string) {
  return (await db.select().from(auditLogs)).filter(
    (row) => row.actorId === userId && row.action === "app.access.denied",
  );
}

describe("appsFor", () => {
  it("gives a site admin every app without any rows", async () => {
    const admin = await seedUser("admin");
    expect(await appsFor(admin)).toEqual(["finance"]);
    expect(await hasApp(admin, "finance")).toBe(true);
  });

  it("recognises an admin inside a role list", async () => {
    const admin = await seedUser("user, admin");
    expect(await hasApp(admin, "finance")).toBe(true);
  });

  it("gives a regular user only the apps granted to them", async () => {
    const person = await seedUser("user");
    expect(await appsFor(person)).toEqual([]);
    expect(await hasApp(person, "finance")).toBe(false);
    await replaceUserApps(person.id, ["finance"], person.id);
    expect(await appsFor(person)).toEqual(["finance"]);
  });
});

describe("replaceUserApps", () => {
  it("adds and removes to match, keeping who first granted a kept app", async () => {
    const granter = await seedUser("admin");
    const other = await seedUser("admin");
    const person = await seedUser("user");
    await replaceUserApps(person.id, ["finance"], granter.id);
    await replaceUserApps(person.id, ["finance"], other.id);
    const rows = await db
      .select()
      .from(appAccess)
      .where(eq(appAccess.userId, person.id));
    const byApp = Object.fromEntries(rows.map((r) => [r.app, r.grantedBy]));
    expect(byApp).toEqual({ finance: granter.id });

    await replaceUserApps(person.id, [], other.id);
    expect(await appsFor(person)).toEqual([]);
  });
});

describe("requireApp", () => {
  it("allows a granted app without auditing", async () => {
    const person = await seedUser("user");
    await replaceUserApps(person.id, ["finance"], person.id);
    expect(await requireApp(person, "finance", "test.action")).toBe(true);
    expect(await denials(person.id)).toHaveLength(0);
  });

  it("refuses and audits an app the caller lacks", async () => {
    const person = await seedUser("user");
    expect(await requireApp(person, "finance", "test.action")).toBe(false);
    const [entry] = await denials(person.id);
    expect(entry.metadata).toEqual({
      app: "finance",
      action: "test.action",
    });
    expect(entry.targetId).toBe("finance");
  });
});

describe("the app gate on actions", () => {
  it("makes authorize() refuse a user without Finance, and audits it", async () => {
    const person = await seedUser("user");
    const result = await actAs(person as never, () => authorize("test.write"));
    expect(result).toBeNull();
    expect(await denials(person.id)).toHaveLength(1);
  });

  it("lets authorize() through for a user with Finance", async () => {
    const person = await seedUser("user");
    await replaceUserApps(person.id, ["finance"], person.id);
    const result = await actAs(person as never, () => authorize("test.write"));
    expect(result?.ownerId).toBe(person.id);
  });
});

describe("retired team access", () => {
  it("acts on the caller's own resources even for a legacy team member", async () => {
    const owner = await seedUser("user");
    const guest = await seedUser("user");
    await replaceUserApps(guest.id, ["finance"], guest.id);
    const orgId = randomUUID();
    await db
      .insert(organization)
      .values({ id: orgId, name: "Old team", slug: owner.id });
    await db.insert(member).values([
      {
        id: randomUUID(),
        organizationId: orgId,
        userId: owner.id,
        role: "owner",
      },
      {
        id: randomUUID(),
        organizationId: orgId,
        userId: guest.id,
        role: "operator",
      },
    ]);

    const result = await actAs(guest as never, () => authorize("test.write"));
    expect(result?.ownerId).toBe(guest.id);
  });
});
