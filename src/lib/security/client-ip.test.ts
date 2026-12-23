import { betterAuth } from "better-auth";
import { describe, expect, it } from "vitest";
import { clientIpOptions } from "./client-ip";

describe("clientIpOptions", () => {
  it("defaults to the header every reverse proxy sets", () => {
    expect(clientIpOptions({})).toEqual({
      ipAddressHeaders: ["x-forwarded-for"],
    });
  });

  it("takes the header and proxies the operator names", () => {
    expect(
      clientIpOptions({
        CLIENT_IP_HEADER: " CF-Connecting-IP ",
        TRUSTED_PROXIES: "172.16.0.0/12, 10.0.0.1,fd00::/8",
      }),
    ).toEqual({
      ipAddressHeaders: ["cf-connecting-ip"],
      trustedProxies: ["172.16.0.0/12", "10.0.0.1", "fd00::/8"],
    });
  });

  it("refuses settings that would silently trust nothing", () => {
    expect(() => clientIpOptions({ CLIENT_IP_HEADER: "x real ip" })).toThrow(
      "CLIENT_IP_HEADER",
    );
    for (const bad of ["traefik", "10.0.0.0/33", "10.0.0.0/", "1.2.3"]) {
      expect(() => clientIpOptions({ TRUSTED_PROXIES: bad })).toThrow(
        "TRUSTED_PROXIES",
      );
    }
  });
});

/** Five password guesses, each sent with its own headers; the last status. */
async function guess(
  env: Record<string, string>,
  headers: (attempt: number) => Record<string, string>,
) {
  const auth = betterAuth({
    baseURL: "http://localhost:3000",
    secret: "test-secret-test-secret-test-secret-0000",
    emailAndPassword: { enabled: true },
    rateLimit: { enabled: true, storage: "memory" },
    advanced: { ipAddress: clientIpOptions(env) },
    logger: { disabled: true },
  });
  let status = 0;
  for (let attempt = 1; attempt <= 5; attempt++) {
    const response = await auth.handler(
      new Request("http://localhost:3000/api/auth/sign-in/email", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "http://localhost:3000",
          ...headers(attempt),
        },
        body: JSON.stringify({ email: "a@example.com", password: "wrong-pw" }),
      }),
    );
    status = response.status;
  }
  return status;
}

describe("sign-in limits", () => {
  it("cannot be dodged with a Cloudflare header the install doesn't use", async () => {
    expect(
      await guess({}, (n) => ({
        "x-forwarded-for": "203.0.113.1",
        "cf-connecting-ip": `198.51.100.${n}`,
      })),
    ).toBe(429);
  });

  it("cannot be dodged by adding addresses in front of the proxy's", async () => {
    expect(
      await guess({ TRUSTED_PROXIES: "10.0.0.0/8" }, (n) => ({
        "x-forwarded-for": `198.51.100.${n}, 203.0.113.2, 10.0.0.1`,
      })),
    ).toBe(429);
  });

  it("counts each caller on their own", async () => {
    expect(
      await guess({}, (n) => ({ "x-forwarded-for": `203.0.113.${10 + n}` })),
    ).toBe(401);
  });
});
