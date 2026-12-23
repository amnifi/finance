import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// auth.ts reads the keys once, at import, so set them and import afresh.
let auth: typeof import("@/lib/auth").auth;

beforeAll(async () => {
  vi.stubEnv("TURNSTILE_SITE_KEY", "1x00000000000000000000AA");
  vi.stubEnv("TURNSTILE_SECRET_KEY", "test-secret");
  vi.resetModules();
  ({ auth } = await import("@/lib/auth"));
});

afterAll(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});

function signIn(headers: Record<string, string> = {}) {
  return auth.handler(
    new Request("http://localhost:3000/api/auth/sign-in/email", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "http://localhost:3000",
        ...headers,
      },
      body: JSON.stringify({ email: "nobody@example.com", password: "x" }),
    }),
  );
}

describe("Turnstile on password sign-in", () => {
  it("refuses a sign-in without a token", async () => {
    const response = await signIn();
    expect(response.status).toBe(400);
    expect((await response.json()).code).toBe("MISSING_RESPONSE");
  });

  it("refuses a token Cloudflare rejects, sending it the secret", async () => {
    const siteverify = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            success: false,
            "error-codes": ["invalid-input-response"],
          }),
          { headers: { "content-type": "application/json" } },
        ),
    );
    vi.stubGlobal("fetch", siteverify);

    const response = await signIn({ "x-captcha-response": "forged" });

    expect(response.status).toBe(403);
    expect((await response.json()).code).toBe("VERIFICATION_FAILED");
    const [url, init] = siteverify.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(String(url)).toContain("challenges.cloudflare.com");
    expect(JSON.parse(String(init.body))).toMatchObject({
      secret: "test-secret",
      response: "forged",
    });
  });
});
