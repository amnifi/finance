import type { LucideIcon } from "lucide-react";
import {
  ArrowLeftRight,
  CalendarCheck,
  Landmark,
  LayoutDashboard,
  Lightbulb,
  Sparkles,
  Tags,
  Wallet,
  Workflow,
} from "lucide-react";
import type { Route } from "next";
import type { Tone } from "@/components/brand/tone";
import type { AppSlug } from "@/lib/app-slugs";

export type SubAppNavItem = {
  label: string;
  href: Route;
  icon: LucideIcon;
};

export type SubApp = {
  /** URL segment under /app, e.g. "finance" -> /app/finance */
  slug: AppSlug;
  name: string;
  description: string;
  icon: LucideIcon;
  /** Accent colour for the module's icon tile and highlights. */
  tone: Tone;
  category?: string;
  status?: "active" | "beta" | "maintenance";
  badge?: string;
  /** Sidebar/bottom-nav entries this module contributes, consumed by
   * `components/app-shell/nav-config.ts`. */
  nav: SubAppNavItem[];
};

/**
 * Registry of sub applications shown on the hub. Each sub app is a module: a
 * sidebar group plus a segment layout under `src/app/app/<slug>/` that
 * inherits the shared shell from `src/app/app/layout.tsx`.
 */
export const subApps: SubApp[] = [
  {
    slug: "finance",
    name: "Finance",
    description:
      "Pay cycles, budgets and where your money goes, across your banks and cards.",
    icon: Wallet,
    tone: "amber",
    category: "Business",
    status: "active",
    nav: [
      {
        label: "Overview",
        href: "/app/finance" as Route,
        icon: LayoutDashboard,
      },
      {
        label: "Transactions",
        href: "/app/finance/transactions" as Route,
        icon: ArrowLeftRight,
      },
      {
        label: "Settlement",
        href: "/app/finance/settlement" as Route,
        icon: CalendarCheck,
      },
      {
        label: "Insights",
        href: "/app/finance/insights" as Route,
        icon: Lightbulb,
      },
      {
        label: "Assistant",
        href: "/app/finance/assistant" as Route,
        icon: Sparkles,
      },
      {
        label: "Accounts",
        href: "/app/finance/accounts" as Route,
        icon: Landmark,
      },
      {
        label: "Categories",
        href: "/app/finance/categories" as Route,
        icon: Tags,
      },
      {
        label: "Automation",
        href: "/app/finance/automation" as Route,
        icon: Workflow,
      },
    ],
  },
];

export function subAppHref(app: Pick<SubApp, "slug">) {
  return `/app/${app.slug}` as const;
}
