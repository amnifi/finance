import { describe, expect, it } from "vitest";
import { crumbsForPathname } from "./breadcrumbs";

describe("crumbsForPathname", () => {
  it("starts at the page's own nav entry, with no launcher crumb", () => {
    expect(crumbsForPathname("/app/finance", null)).toEqual([
      { label: "Overview", href: "/app/finance" },
    ]);
    expect(crumbsForPathname("/app/profile", null)).toEqual([
      { label: "Profile", href: "/app/profile" },
    ]);
  });

  it("adds a crumb for every registered ancestor route, then the matched route", () => {
    // "/app/finance" is itself the Overview page, so it appears as an
    // ancestor crumb for its sibling routes (Transactions, Mail, ...).
    expect(crumbsForPathname("/app/finance/transactions", null)).toEqual([
      { label: "Overview", href: "/app/finance" },
      { label: "Transactions", href: "/app/finance/transactions" },
    ]);
  });

  it("humanizes an unregistered dynamic segment", () => {
    expect(crumbsForPathname("/app/finance/assistant/chat-123", null)).toEqual([
      { label: "Overview", href: "/app/finance" },
      { label: "Assistant", href: "/app/finance/assistant" },
      { label: "Chat 123", href: "/app/finance/assistant/chat-123" },
    ]);
  });

  it("uses the registered leaf label for the last segment when set", () => {
    expect(
      crumbsForPathname("/app/finance/assistant/chat-123", "Card fees"),
    ).toEqual([
      { label: "Overview", href: "/app/finance" },
      { label: "Assistant", href: "/app/finance/assistant" },
      { label: "Card fees", href: "/app/finance/assistant/chat-123" },
    ]);
  });

  it("skips an intermediate segment that has no nav entry", () => {
    const crumbs = crumbsForPathname("/app/finance/family/transactions", null);
    expect(crumbs.map((c) => c.href)).toEqual([
      "/app/finance",
      "/app/finance/family/transactions",
    ]);
  });

  it("only applies the leaf label to the last segment, not an intermediate one", () => {
    const crumbs = crumbsForPathname(
      "/app/finance/assistant/chat-123",
      "Card fees",
    );
    expect(crumbs[1]).toEqual({
      label: "Assistant",
      href: "/app/finance/assistant",
    });
  });
});
