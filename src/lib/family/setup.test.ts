import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { userCapability } from "@/lib/db/schema/access";
import { auditLogs } from "@/lib/db/schema/audit";
import { member, organization, user } from "@/lib/db/schema/auth";
import {
  dismissFamilySetup,
  isFamilySetupDismissed,
  offerFamilySetup,
} from "./setup";

async function seedUser() {
  const id = randomUUID();
  const [row] = await db
    .insert(user)
    .values({
      id,
      name: "Person",
      email: `${id}@example.com`,
      emailVerified: true,
      role: "user",
    })
    .returning();
  return row;
}

async function allowCreating(userId: string) {
  await db
    .insert(userCapability)
    .values({ userId, capability: "family.create", grantedBy: userId });
}

describe("family setup card", () => {
  it("is offered to an allowed person with no family", async () => {
    const person = await seedUser();
    expect(await offerFamilySetup(person)).toBe(false);
    await allowCreating(person.id);
    expect(await offerFamilySetup(person)).toBe(true);
  });

  it("is not offered once they are in a family", async () => {
    const person = await seedUser();
    await allowCreating(person.id);
    const [family] = await db
      .insert(organization)
      .values({ id: randomUUID(), name: "F", slug: `f-${randomUUID()}` })
      .returning();
    await db.insert(member).values({
      id: randomUUID(),
      organizationId: family.id,
      userId: person.id,
      role: "owner",
    });
    expect(await offerFamilySetup(person)).toBe(false);
  });

  it("dismisses for the caller only, and audits it", async () => {
    const person = await seedUser();
    const other = await seedUser();
    await allowCreating(person.id);
    await allowCreating(other.id);

    expect(await dismissFamilySetup(person)).toEqual({ ok: true });

    expect(await isFamilySetupDismissed(person.id)).toBe(true);
    expect(await isFamilySetupDismissed(other.id)).toBe(false);
    expect(await offerFamilySetup(person)).toBe(false);
    expect(await offerFamilySetup(other)).toBe(true);

    const audits = await db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.action, "family.setup.dismissed"),
          eq(auditLogs.actorId, person.id),
        ),
      );
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      targetType: "user",
      targetId: person.id,
    });
  });

  it("can be dismissed twice without harm", async () => {
    const person = await seedUser();
    expect(await dismissFamilySetup(person)).toEqual({ ok: true });
    expect(await dismissFamilySetup(person)).toEqual({ ok: true });
  });

  it("refuses a user that no longer exists", async () => {
    expect(await dismissFamilySetup({ id: randomUUID() })).toMatchObject({
      ok: false,
    });
  });
});
