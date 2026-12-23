import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { auth } from "@/lib/auth";
import { db } from "@/lib/db";
import { appAccess } from "@/lib/db/schema/access";
import { auditLogs } from "@/lib/db/schema/audit";
import { user } from "@/lib/db/schema/auth";
import { setSignupSettings } from "@/lib/settings/store";

function signUp(email: string) {
  return auth.handler(
    new Request("http://localhost:3000/api/auth/sign-up/email", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "http://localhost:3000",
      },
      body: JSON.stringify({
        name: "New Person",
        email,
        password: "correct horse battery",
      }),
    }),
  );
}

async function seedAdmin() {
  const id = randomUUID();
  await db
    .insert(user)
    .values({ id, name: "Admin", email: `${id}@example.com`, role: "admin" });
  return id;
}

describe("self-service sign-up", () => {
  it("is refused while the switch is off, which is the default", async () => {
    const email = `${randomUUID()}@example.com`;
    const response = await signUp(email);
    expect(response.status).toBe(403);
    expect((await response.json()).code).toBe("SIGNUP_DISABLED");
    expect(await db.select().from(user).where(eq(user.email, email))).toEqual(
      [],
    );
  });

  it("creates an unverified account with Finance once the switch is on", async () => {
    await setSignupSettings({ enabled: true }, await seedAdmin());
    const email = `${randomUUID()}@example.com`;
    const response = await signUp(email);
    expect(response.status).toBe(200);

    const [created] = await db.select().from(user).where(eq(user.email, email));
    expect(created).toMatchObject({ emailVerified: false, role: "user" });
    const apps = await db
      .select({ app: appAccess.app })
      .from(appAccess)
      .where(eq(appAccess.userId, created.id));
    expect(apps).toEqual([{ app: "finance" }]);
    const audit = await db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.action, "auth.user.signed_up"));
    expect(audit).toEqual([
      expect.objectContaining({
        userId: created.id,
        metadata: expect.objectContaining({ method: "email" }),
      }),
    ]);
  });

  it("never blocks an admin creating an account", async () => {
    const created = await auth.api.createUser({
      body: {
        name: "Made by admin",
        email: `${randomUUID()}@example.com`,
        password: "correct horse battery",
      },
    });
    expect(created.user.id).toBeTruthy();
    const apps = await db
      .select()
      .from(appAccess)
      .where(eq(appAccess.userId, created.user.id));
    expect(apps).toEqual([]);
  });
});
