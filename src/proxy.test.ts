import { describe, expect, it } from "vitest";
import { config } from "./proxy";

// Next compiles each matcher entry into an anchored regular expression.
const proxied = (path: string) =>
  config.matcher.some((m) => new RegExp(`^${m}$`).test(path));

describe("proxy matcher", () => {
  it("guards app pages", () => {
    expect(proxied("/login")).toBe(true);
    expect(proxied("/app/finance")).toBe(true);
  });

  it("lets signed-out browsers fetch the tab and install icons", () => {
    expect(proxied("/icon.svg")).toBe(false);
    expect(proxied("/favicon.ico")).toBe(false);
    expect(proxied("/apple-icon.png")).toBe(false);
    expect(proxied("/icons/maskable-512.png")).toBe(false);
  });

  it("lets crawlers read the root text files signed out", () => {
    expect(proxied("/robots.txt")).toBe(false);
    expect(proxied("/humans.txt")).toBe(false);
    expect(proxied("/llms.txt")).toBe(false);
    expect(proxied("/.well-known/security.txt")).toBe(false);
  });

  it("still guards app pages that end in .txt", () => {
    expect(proxied("/app/finance/export.txt")).toBe(true);
  });
});
