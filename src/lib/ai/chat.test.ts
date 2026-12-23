import { describe, expect, it } from "vitest";
import { failure, retryDelay } from "./chat";

describe("retryDelay", () => {
  it("waits as long as Retry-After asks, up to a cap", () => {
    expect(retryDelay("3", 0)).toBe(3000);
    expect(retryDelay("120", 0)).toBe(10_000);
  });

  it("backs off when the provider gives no wait", () => {
    expect(retryDelay(null, 0)).toBe(2000);
    expect(retryDelay(null, 1)).toBe(4000);
    expect(retryDelay("soon", 0)).toBe(2000);
  });
});

describe("failure", () => {
  it("explains a rate limit, naming a free model", () => {
    expect(failure(429, "vendor/model:free")).toMatch(/free model/);
    expect(failure(429, "vendor/model")).toMatch(/rate limiting/);
  });

  it("keeps the key and credit messages apart", () => {
    expect(failure(401, "m")).toBe("The AI provider rejected the API key.");
    expect(failure(402, "m")).toMatch(/credit/);
  });

  it("names a model the provider no longer serves", () => {
    expect(failure(404, "vendor/gone")).toMatch(/vendor\/gone.*Settings/);
  });
});
