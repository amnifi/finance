import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { setUserPasswordAction } from "@/app/app/(hub)/admin/actions";
import { auth } from "@/lib/auth";
import { db } from "@/lib/db";
import { session, user } from "@/lib/db/schema/auth";

const request = vi.hoisted(() => ({ headers: new Headers() }));
vi.mock("next/headers", () => ({
  headers: async () => request.headers,
  cookies: async () => ({ set: () => {}, get: () => undefined }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

const PASSWORD = "correct-horse-battery";

async function seedUser(role: "admin" | "user") {
  const { user: created } = await auth.api.createUser({
    body: {
      name: "Test User",
      email: `${randomUUID()}@example.com`,
      password: PASSWORD,
      role,
      data: { emailVerified: true },
    },
  });
  return created;
}

/** The cookies a browser would hold after `response`: the last of each name. */
function cookies(response: Response) {
  const jar = new Map<string, string>();
  for (const line of response.headers.getSetCookie()) {
    const pair = line.split(";")[0];
    jar.set(pair.slice(0, pair.indexOf("=")), pair);
  }
  return [...jar.values()].join("; ");
}

async function signIn(email: string): Promise<Headers> {
  const response = await auth.api.signInEmail({
    body: { email, password: PASSWORD },
    asResponse: true,
  });
  return new Headers({ cookie: cookies(response) });
}

const sessionsOf = (userId: string) =>
  db.select().from(session).where(eq(session.userId, userId));

describe("a site admin setting someone's password", () => {
  beforeEach(() => {
    request.headers = new Headers();
  });

  it("signs that person out everywhere, and nobody else", async () => {
    const admin = await seedUser("admin");
    const target = await seedUser("user");
    await signIn(target.email);
    await signIn(target.email);
    request.headers = await signIn(admin.email);
    expect(await sessionsOf(target.id)).toHaveLength(2);

    expect(await setUserPasswordAction(target.id, "another-password")).toEqual({
      ok: true,
    });
    expect(await sessionsOf(target.id)).toHaveLength(0);
    expect(await sessionsOf(admin.id)).toHaveLength(1);
  });
});

describe("connecting apps while impersonating", () => {
  const call = (path: string, method: string, headers: Headers) => {
    const sent = new Headers(headers);
    sent.set("origin", "http://localhost:3000");
    if (method === "POST") sent.set("content-type", "application/json");
    return auth.handler(
      new Request(`http://localhost:3000/api/auth${path}`, {
        method,
        headers: sent,
        ...(method === "POST"
          ? { body: JSON.stringify({ accept: true }) }
          : {}),
      }),
    );
  };
  const ROUTES = [
    ["/oauth2/authorize?client_id=x&response_type=code", "GET"],
    ["/oauth2/consent", "POST"],
    ["/oauth2/continue", "POST"],
  ] as const;

  it("is refused, so access can't outlast the impersonation", async () => {
    const admin = await seedUser("admin");
    const target = await seedUser("user");
    const response = await auth.api.impersonateUser({
      headers: await signIn(admin.email),
      body: { userId: target.id },
      asResponse: true,
    });
    const headers = new Headers({ cookie: cookies(response) });
    for (const [path, method] of ROUTES) {
      const answer = await call(path, method, headers);
      expect(answer.status, path).toBe(403);
      expect((await answer.json()).code, path).toBe("IMPERSONATING");
    }
  });

  it("stays open to the person themselves", async () => {
    const target = await seedUser("user");
    const headers = await signIn(target.email);
    for (const [path, method] of ROUTES) {
      expect((await call(path, method, headers)).status, path).not.toBe(403);
    }
    expect(await db.select().from(user)).toHaveLength(1);
  });
});
