import { expect, it } from "vitest";
import { contentSecurityPolicy } from "@/lib/security/csp";

it("allows no other site for scripts or connections by default", () => {
  const policy = contentSecurityPolicy();
  expect(policy).toContain("connect-src 'self';");
  expect(policy).not.toContain("analytics.example");
});

it("allows the analytics origin, not the whole address", () => {
  const policy = contentSecurityPolicy("https://analytics.example/s.js?x=1");
  expect(policy).toContain("connect-src 'self' https://analytics.example;");
  expect(policy).toMatch(/script-src [^;]*https:\/\/analytics\.example /);
  expect(policy).not.toContain("s.js");
});
