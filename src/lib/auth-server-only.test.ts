import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { auth } from "@/lib/auth";
import { db } from "@/lib/db";
import { member, organization, user } from "@/lib/db/schema/auth";
import { getFamilyFor } from "@/lib/family/access";

async function seedUser() {
  const id = randomUUID();
  await db
    .insert(user)
    .values({ id, name: "Test User", email: `${id}@example.com` });
  return id;
}

function post(path: string, body: unknown) {
  return auth.handler(
    new Request(`http://localhost:3000/api/auth${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "http://localhost:3000",
      },
      body: JSON.stringify(body),
    }),
  );
}

describe("server-only auth endpoints", () => {
  it("refuses organization creation over HTTP", async () => {
    const victimId = await seedUser();
    const response = await post("/organization/create", {
      name: "Forged",
      slug: victimId,
      userId: await seedUser(),
    });

    expect(response.status).toBe(403);
    expect((await response.json()).code).toBe("SERVER_ONLY_ENDPOINT");
    const rows = await db.select().from(organization);
    expect(rows).toHaveLength(0);
  });

  it("refuses every other organization route over HTTP", async () => {
    const response = await post("/organization/update-member-role", {
      memberId: "x",
      role: "owner",
    });
    expect(response.status).toBe(403);
    expect((await response.json()).code).toBe("SERVER_ONLY_ENDPOINT");
  });

  it("refuses every admin route over HTTP, impersonation included", async () => {
    for (const path of [
      "/admin/impersonate-user",
      "/admin/stop-impersonating",
      "/admin/set-role",
      "/admin/create-user",
    ]) {
      const response = await post(path, { userId: await seedUser() });
      expect(response.status).toBe(403);
      expect((await response.json()).code).toBe("SERVER_ONLY_ENDPOINT");
    }
  });

  it("still lets the server create an organization for a named user", async () => {
    const ownerId = await seedUser();
    const slug = `team-${randomUUID()}`;
    const created = await auth.api.createOrganization({
      body: { name: "Team", slug, userId: ownerId },
    });

    expect(created?.slug).toBe(slug);
    const [owner] = await db
      .select()
      .from(member)
      .where(eq(member.organizationId, created.id));
    expect(owner).toMatchObject({ userId: ownerId, role: "owner" });
    expect((await getFamilyFor(ownerId))?.familyId).toBe(created.id);
  });
});
