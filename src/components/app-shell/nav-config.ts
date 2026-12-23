import {
  Cloud,
  type LucideIcon,
  Settings,
  UserCog,
  UserRound,
  UsersRound,
  Wallet,
} from "lucide-react";
import type { Route } from "next";
import { isSiteAdmin } from "@/lib/admin/roles";
import { type SubApp, subAppHref, subApps } from "@/lib/apps";

export type NavItem = {
  label: string;
  href: Route;
  icon: LucideIcon;
  /** Whether `pathname` should mark this item active — usually a prefix
   * match so nested routes (e.g. a chat in the assistant) keep their group's
   * entry highlighted. */
  match: (pathname: string) => boolean;
};

export type NavGroup = {
  label: string;
  items: NavItem[];
};

/** Which shell is rendering: the hub (profile, admin) or one
 * sub app, identified by its `slug`. Each scope gets its own sidebar and
 * bottom tabs, so a module's navigation never leaks into another's. */
export type NavScope = "hub" | SubApp["slug"];

/** The way back to Finance from the account and admin pages. Finance is the
 * only app, so it is home; no hub page is ever Finance, so it never lights
 * up there. Kept out of `navItems`: the Overview item owns `/app/finance`
 * for breadcrumbs. */
const financeItem: NavItem = {
  label: "Finance",
  href: "/app/finance" as Route,
  icon: Wallet,
  match: () => false,
};

const profileItem: NavItem = {
  label: "Profile",
  href: "/app/profile" as Route,
  icon: UserRound,
  match: (p) => p.startsWith("/app/profile"),
};

const familyItem: NavItem = {
  label: "Family",
  href: "/app/organization" as Route,
  icon: UsersRound,
  match: (p) => p.startsWith("/app/organization"),
};

/** Nav items a sub app contributes. A module's first item usually points at
 * the module's own base path, which is also the shared parent of its sibling
 * items — a plain prefix match would light it up alongside whichever sibling
 * is actually active. It gets a narrower match instead: itself, plus any
 * sub-route no sibling claims. */
function subAppNavItems(app: SubApp): NavItem[] {
  const base = subAppHref(app);
  const siblings = app.nav
    .map((item) => item.href as string)
    .filter((href) => href !== base);

  return app.nav.map((item) => ({
    ...item,
    match: (p: string) =>
      item.href === base
        ? p === base ||
          (p.startsWith(`${base}/`) &&
            !siblings.some((s) => p === s || p.startsWith(`${s}/`)))
        : p === item.href || p.startsWith(`${item.href}/`),
  }));
}

/** The hub shell's groups: the way back to Finance and the account pages. */
export const hubNavGroups: NavGroup[] = [
  { label: "Home", items: [financeItem] },
  { label: "Account", items: [profileItem, familyItem] },
];

/** The hub groups without Family: what a non-admin sees while a site admin
 * has Families turned off. */
const hubNavGroupsWithoutFamily: NavGroup[] = [
  { label: "Home", items: [financeItem] },
  { label: "Account", items: [profileItem] },
];

/** Site administration, appended to the hub only for users carrying the
 * `admin` role — see `navGroupsFor`. Kept out of `hubNavGroups` so a
 * non-admin never renders a link to a page that would only bounce them back.
 *
 * Connectors live here because a storage connector is site-wide: one Drive
 * or S3 target every account's bills are written to, so only a site admin
 * may create or delete one. */
export const adminNavGroup: NavGroup = {
  label: "Administration",
  items: [
    {
      label: "Users",
      href: "/app/admin" as Route,
      icon: UserCog,
      // Narrower than a plain prefix match: "/app/admin" is the parent of
      // "/app/admin/connectors", which would otherwise light up both.
      match: (p) => p === "/app/admin" || p.startsWith("/app/admin?"),
    },
    {
      label: "Connectors",
      href: "/app/admin/connectors" as Route,
      icon: Cloud,
      match: (p) => p.startsWith("/app/admin/connectors"),
    },
    {
      label: "Settings",
      href: "/app/admin/settings" as Route,
      icon: Settings,
      match: (p) => p.startsWith("/app/admin/settings"),
    },
  ],
};

/** The sidebar groups for one sub app: its own module group. Profile and
 * administration are reached from the user menu. */
export function subAppNavGroups(app: SubApp): NavGroup[] {
  return [{ label: app.name, items: subAppNavItems(app) }];
}

export function findSubApp(scope: NavScope): SubApp | undefined {
  return subApps.find((app) => app.slug === scope);
}

/** The nav groups a shell renders for `scope` and a given `user.role`. An
 * unknown scope falls back to the hub. */
export function navGroupsFor(
  role?: string | null,
  scope: NavScope = "hub",
  /** False while a site admin has Families off: the Family item is hidden
   * for everyone but site admins, who still manage families. */
  families = true,
): NavGroup[] {
  const app = scope === "hub" ? undefined : findSubApp(scope);
  if (app) return subAppNavGroups(app);
  if (isSiteAdmin(role)) return [...hubNavGroups, adminNavGroup];
  return families ? hubNavGroups : hubNavGroupsWithoutFamily;
}

/** Bottom-tab destinations for `scope` (a trailing "More" tab is rendered by
 * the caller, since it opens the sidebar sheet rather than navigating): the
 * hub gets Finance and Profile, a sub app its first four items. */
export function bottomNavItemsFor(scope: NavScope = "hub"): NavItem[] {
  const app = scope === "hub" ? undefined : findSubApp(scope);
  if (!app) return [financeItem, profileItem];
  return subAppNavItems(app).slice(0, 4);
}

/** Flat list of every nav item across every scope, for breadcrumb lookup.
 * Includes the admin items: breadcrumbs label whatever page is open, and a
 * non-admin never has one open. */
export const navItems: NavItem[] = [
  ...subApps.flatMap(subAppNavItems),
  profileItem,
  familyItem,
  ...adminNavGroup.items,
];

/** Finds the nav item whose href exactly matches a pathname, for breadcrumb
 * label lookup. */
export function findNavItemByHref(href: string): NavItem | undefined {
  return navItems.find((item) => item.href === href);
}
