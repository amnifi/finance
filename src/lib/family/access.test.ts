import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { member, organization, user } from "@/lib/db/schema/auth";
import { familiesByUser } from "./access";

async function seedUser() {
  const id = randomUUID();
  await db.insert(user).values({
    id,
    name: `Person ${id.slice(0, 4)}`,
    email: `${id}@example.com`,
    emailVerified: true,
  });
  return id;
}

async function seedFamily(name: string, people: [string, string][]) {
  const id = randomUUID();
  await db.insert(organization).values({ id, name, slug: `family-${id}` });
  for (const [userId, role] of people) {
    await db
      .insert(member)
      .values({ id: randomUUID(), organizationId: id, userId, role });
  }
  return id;
}

describe("familiesByUser", () => {
  it("maps each user to their family and role in one call", async () => {
    const [a, b, c, loner] = await Promise.all([
      seedUser(),
      seedUser(),
      seedUser(),
      seedUser(),
    ]);
    const one = await seedFamily("Alphas", [
      [a, "owner"],
      [b, "admin"],
    ]);
    const two = await seedFamily("Betas", [[c, "member"]]);

    const found = await familiesByUser([a, b, c, loner]);

    expect(found.get(a)).toEqual({
      familyId: one,
      name: "Alphas",
      role: "owner",
    });
    expect(found.get(b)).toEqual({
      familyId: one,
      name: "Alphas",
      role: "admin",
    });
    expect(found.get(c)).toEqual({
      familyId: two,
      name: "Betas",
      role: "member",
    });
    expect(found.has(loner)).toBe(false);
  });

  it("returns an empty map for no ids, and treats odd roles as member", async () => {
    expect((await familiesByUser([])).size).toBe(0);
    const odd = await seedUser();
    await seedFamily("Odd", [[odd, "superuser"]]);
    expect((await familiesByUser([odd])).get(odd)?.role).toBe("member");
  });
});
