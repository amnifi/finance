import { describe, expect, it } from "vitest";
import {
  bottomNavItemsFor,
  findNavItemByHref,
  hubNavGroups,
  type NavScope,
  navGroupsFor,
  navItems,
} from "./nav-config";

function itemByLabel(label: string) {
  const item = navItems.find((i) => i.label === label);
  if (!item) throw new Error(`No nav item labelled ${label}`);
  return item;
}

describe("Finance item in the hub", () => {
  const finance = navGroupsFor("user")[0].items[0];

  it("links home to Finance", () => {
    expect(finance.label).toBe("Finance");
    expect(finance.href).toBe("/app/finance");
  });

  it("never lights up on a hub page", () => {
    expect(finance.match("/app/profile")).toBe(false);
    expect(finance.match("/app/admin")).toBe(false);
  });

  it("is not a breadcrumb entry: Overview owns /app/finance", () => {
    expect(findNavItemByHref("/app/finance")?.label).toBe("Overview");
  });
});

describe("Overview match", () => {
  const overview = itemByLabel("Overview");

  it("matches its own route", () => {
    expect(overview.match("/app/finance")).toBe(true);
  });

  it("matches a sub-route no sibling claims", () => {
    expect(overview.match("/app/finance/family")).toBe(true);
  });

  // Regression test: the Overview item's href ("/app/finance") is the shared
  // parent of its sibling routes. A naive prefix match would light up
  // "Overview" whenever any sibling (Transactions, Assistant, ...) is
  // active, showing two nav items active at once.
  it("does not match sibling module routes", () => {
    expect(overview.match("/app/finance/transactions")).toBe(false);
    expect(overview.match("/app/finance/assistant")).toBe(false);
    expect(overview.match("/app/finance/assistant/chat-1")).toBe(false);
    expect(overview.match("/app/finance/automation")).toBe(false);
  });
});

describe("Assistant / Automation match", () => {
  it("matches its own route and nested routes, not its siblings", () => {
    const assistant = itemByLabel("Assistant");
    expect(assistant.match("/app/finance/assistant")).toBe(true);
    expect(assistant.match("/app/finance/assistant/chat-1")).toBe(true);
    expect(assistant.match("/app/finance/automation")).toBe(false);
    expect(assistant.match("/app/finance")).toBe(false);

    const mail = itemByLabel("Automation");
    expect(mail.match("/app/finance/automation")).toBe(true);
    expect(mail.match("/app/finance/assistant")).toBe(false);
  });
});

describe("Profile match", () => {
  const profile = itemByLabel("Profile");

  it("matches the profile route and its tabs/query strings", () => {
    expect(profile.match("/app/profile")).toBe(true);
    expect(profile.match("/app/profile/")).toBe(true);
  });

  it("does not match unrelated routes", () => {
    expect(profile.match("/app")).toBe(false);
    expect(profile.match("/app/finance")).toBe(false);
  });
});

describe("Family match", () => {
  const family = itemByLabel("Family");

  it("matches its route and nothing else", () => {
    expect(family.match("/app/organization")).toBe(true);
    expect(family.match("/app/profile")).toBe(false);
  });

  it("is in the hub's Account group for everyone", () => {
    const account = navGroupsFor("user").find((g) => g.label === "Account");
    expect(account?.items.map((i) => i.label)).toEqual(["Profile", "Family"]);
  });
});

describe("Family nav while Families are off", () => {
  it("hides the item from everyone but site admins", () => {
    const labels = (role: string, families: boolean) =>
      navGroupsFor(role, "hub", families)
        .flatMap((g) => g.items)
        .map((i) => i.label);
    expect(labels("user", false)).not.toContain("Family");
    expect(labels("user", true)).toContain("Family");
    expect(labels("admin", false)).toContain("Family");
  });
});

describe("navItems", () => {
  it("lists every scope's items, admin items last", () => {
    expect(navItems.map((i) => i.label)).toEqual([
      "Overview",
      "Transactions",
      "Settlement",
      "Insights",
      "Assistant",
      "Accounts",
      "Categories",
      "Automation",
      "Profile",
      "Family",
      "Users",
      "Connectors",
      "Settings",
    ]);
  });
});

describe("navGroupsFor", () => {
  it("gives the hub Home and Account, plus Administration for a site admin", () => {
    expect(navGroupsFor("user").map((g) => g.label)).toEqual([
      "Home",
      "Account",
    ]);
    expect(navGroupsFor(null).map((g) => g.label)).toEqual(
      hubNavGroups.map((g) => g.label),
    );
    expect(navGroupsFor("admin").map((g) => g.label)).toEqual([
      "Home",
      "Account",
      "Administration",
    ]);
  });

  // Each sub app has its own shell: its sidebar shows its own module and
  // never another app's items.
  it("scopes a sub app's sidebar to that app", () => {
    expect(
      navGroupsFor(null, "finance")
        .flatMap((g) => g.items)
        .map((i) => i.label),
    ).toEqual([
      "Overview",
      "Transactions",
      "Settlement",
      "Insights",
      "Assistant",
      "Accounts",
      "Categories",
      "Automation",
    ]);
  });

  it("falls back to the hub for an unknown scope", () => {
    expect(navGroupsFor(null, "nope" as NavScope).map((g) => g.label)).toEqual([
      "Home",
      "Account",
    ]);
  });
});

describe("bottomNavItemsFor", () => {
  it("gives the hub Finance and Profile", () => {
    expect(bottomNavItemsFor("hub").map((i) => i.label)).toEqual([
      "Finance",
      "Profile",
    ]);
  });

  it("gives a sub app its first four items", () => {
    expect(bottomNavItemsFor("finance").map((i) => i.label)).toEqual([
      "Overview",
      "Transactions",
      "Settlement",
      "Insights",
    ]);
  });

  it("keeps the same non-overlapping match behaviour as the sidebar items", () => {
    const overview = bottomNavItemsFor("finance").find(
      (i) => i.label === "Overview",
    );
    expect(overview?.match("/app/finance/transactions")).toBe(false);
    expect(overview?.match("/app/finance")).toBe(true);
  });
});

// Connectors is site-wide and admin-only, so it sits in the Administration
// group rather than under Finance — and "Users" (/app/admin) is its
// route's parent, which a prefix match would light up alongside it.
describe("Administration group", () => {
  it("carries Users, Connectors and Settings, admins only", () => {
    const admin = navGroupsFor("admin").find(
      (g) => g.label === "Administration",
    );
    expect(admin?.items.map((i) => i.label)).toEqual([
      "Users",
      "Connectors",
      "Settings",
    ]);
    expect(hubNavGroups.some((g) => g.label === "Administration")).toBe(false);
  });

  it("does not light up Users when Connectors is active", () => {
    const users = itemByLabel("Users");
    const connectors = itemByLabel("Connectors");
    expect(users.match("/app/admin")).toBe(true);
    expect(users.match("/app/admin/connectors")).toBe(false);
    expect(connectors.match("/app/admin/connectors")).toBe(true);
    expect(connectors.match("/app/admin")).toBe(false);
  });

  it("keeps Connectors out of the Finance sidebar", () => {
    const items = navGroupsFor("admin", "finance").flatMap((g) => g.items);
    expect(items.map((i) => i.label)).not.toContain("Connectors");
  });
});

describe("findNavItemByHref", () => {
  it("finds an item by its exact href", () => {
    expect(findNavItemByHref("/app/finance/automation")?.label).toBe(
      "Automation",
    );
  });

  it("returns undefined for an unregistered href", () => {
    expect(findNavItemByHref("/app/finance/assistant/chat-1")).toBeUndefined();
  });
});
