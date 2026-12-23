"use client";

import {
  Bell,
  Globe,
  Paperclip,
  SlidersHorizontal,
  Sparkles,
  UserPlus,
  UsersRound,
} from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { IconTile, StatusPill } from "@/components/brand/primitives";
import type { Tone } from "@/components/brand/tone";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import {
  DEFAULT_SETTINGS_TAB,
  parseSettingsTab,
  type SettingsSummary,
  type SettingsTab,
} from "./settings-tabs";

const TRIGGER_CLASS =
  "gap-1.5 px-2.5 pointer-coarse:min-h-11 [&_svg]:size-4 data-active:[&_svg]:text-primary";

type OverviewTile = {
  tab: SettingsTab;
  label: string;
  icon: typeof Sparkles;
  tone: Tone;
  pillText: string;
  caption: string;
};

/**
 * Interactive settings shell: a live install-overview hero card with
 * quick-jump status tiles, URL-synced category tabs, and every form kept
 * mounted so switching tabs never drops unsaved edits.
 */
export function AdminSettingsWorkspace({
  initialTab,
  summary,
  ai,
  webSearch,
  billUploads,
  notifications,
  families,
  signup,
}: {
  initialTab: SettingsTab;
  summary: SettingsSummary;
  ai: React.ReactNode;
  webSearch: React.ReactNode;
  billUploads: React.ReactNode;
  notifications: React.ReactNode;
  families: React.ReactNode;
  signup: React.ReactNode;
}) {
  const searchParams = useSearchParams();
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  const [syncedTab, setSyncedTab] = useState<SettingsTab>(initialTab);

  if (initialTab !== syncedTab) {
    setSyncedTab(initialTab);
    setTab(initialTab);
  }

  function selectTab(next: SettingsTab) {
    setTab(next);
    const params = new URLSearchParams(searchParams.toString());
    if (next === DEFAULT_SETTINGS_TAB) {
      params.delete("tab");
    } else {
      params.set("tab", next);
    }
    const query = params.toString();
    window.history.replaceState(
      null,
      "",
      query ? `?${query}` : window.location.pathname,
    );
  }

  const overviewTiles: OverviewTile[] = [
    {
      tab: "ai",
      label: "AI providers",
      icon: Sparkles,
      tone:
        summary.ai.configuredProviders > 0 && summary.ai.textModel
          ? "emerald"
          : summary.ai.configuredProviders > 0
            ? "amber"
            : "slate",
      pillText:
        summary.ai.configuredProviders > 0
          ? `${summary.ai.configuredProviders} ${summary.ai.configuredProviders === 1 ? "key" : "keys"}`
          : "No key",
      caption: summary.ai.textModel ?? "No text model",
    },
    {
      tab: "search",
      label: "Web search",
      icon: Globe,
      tone: !summary.webSearch.configured
        ? "amber"
        : summary.webSearch.enabled
          ? "emerald"
          : "slate",
      pillText: !summary.webSearch.configured
        ? "Needs env"
        : summary.webSearch.enabled
          ? "Enabled"
          : "Off",
      caption: summary.webSearch.host ?? "SearXNG",
    },
    {
      tab: "finance",
      label: "Finance bills",
      icon: Paperclip,
      tone: summary.billUploads.activeCount > 0 ? "emerald" : "slate",
      pillText:
        summary.billUploads.activeCount > 0
          ? `${summary.billUploads.activeCount} ${summary.billUploads.activeCount === 1 ? "target" : "targets"}`
          : "Off",
      caption: `${summary.billUploads.maxFiles} files · ${summary.billUploads.maxFileSizeMb} MB`,
    },
    {
      tab: "notifications",
      label: "Notifications",
      icon: Bell,
      tone: summary.notifications.emailEnabled ? "emerald" : "amber",
      pillText: summary.notifications.emailEnabled ? "Enabled" : "Paused",
      caption: "Alert emails",
    },
    {
      tab: "families",
      label: "Families",
      icon: UsersRound,
      tone: summary.families.enabled ? "emerald" : "slate",
      pillText: summary.families.enabled ? "Enabled" : "Hidden",
      caption: "Family sharing",
    },
    {
      tab: "signup",
      label: "Sign-up",
      icon: UserPlus,
      tone: summary.signup.enabled ? "emerald" : "slate",
      pillText: summary.signup.enabled ? "Open" : "Closed",
      caption: summary.signup.googleConfigured ? "Email · Google" : "Email",
    },
  ];

  return (
    <div className="space-y-4 lg:space-y-6">
      <section className="rounded-2xl bg-hero p-5 text-hero-foreground sm:p-6">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex min-w-0 items-start gap-3.5 sm:items-center">
            <IconTile icon={SlidersHorizontal} tone="brand" size="md" />
            <div className="min-w-0 space-y-0.5">
              <h2 className="text-lg font-bold tracking-tight text-foreground sm:text-xl">
                Site configuration
              </h2>
              <p className="text-xs text-pretty text-hero-muted sm:text-[13px]">
                Install-wide defaults, AI providers, storage limits, and feature
                flags applied across every account.
              </p>
            </div>
          </div>
        </div>

        <div className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
          {overviewTiles.map((tile) => {
            const Icon = tile.icon;
            const active = tab === tile.tab;
            return (
              <button
                key={tile.label}
                type="button"
                onClick={() => selectTab(tile.tab)}
                aria-pressed={active}
                className={cn(
                  "group flex min-h-14 min-w-0 flex-col justify-between gap-2 rounded-xl border px-3 py-2.5 text-left transition-all outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/30",
                  active
                    ? "border-primary/40 bg-accent/60 shadow-xs dark:bg-accent/40"
                    : "border-border/75 bg-card/85 hover:border-border hover:bg-card dark:bg-card/60 dark:hover:bg-card/90",
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="flex min-w-0 items-center gap-1.5 text-xs font-semibold text-foreground">
                    <Icon className="size-3.5 shrink-0 text-muted-foreground group-hover:text-foreground" />
                    <span className="truncate">{tile.label}</span>
                  </span>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <StatusPill
                    tone={tile.tone}
                    dot
                    className="h-5 px-2 text-[11px]"
                  >
                    {tile.pillText}
                  </StatusPill>
                  <span className="min-w-0 truncate font-mono text-[11px] text-muted-foreground">
                    {tile.caption}
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      </section>

      <Tabs
        value={tab}
        onValueChange={(next) => selectTab(parseSettingsTab(next))}
        className="gap-4"
      >
        <TabsList
          variant="line"
          className="flex w-full items-center gap-1 overflow-x-auto border-b border-border/60 sm:w-fit"
        >
          <TabsTrigger value="ai" className={TRIGGER_CLASS}>
            <Sparkles />
            AI
          </TabsTrigger>
          <TabsTrigger value="search" className={TRIGGER_CLASS}>
            <Globe />
            Search
          </TabsTrigger>
          <TabsTrigger value="finance" className={TRIGGER_CLASS}>
            <Paperclip />
            Finance bills
          </TabsTrigger>
          <TabsTrigger value="notifications" className={TRIGGER_CLASS}>
            <Bell />
            Notifications
          </TabsTrigger>
          <TabsTrigger value="families" className={TRIGGER_CLASS}>
            <UsersRound />
            Families
          </TabsTrigger>
          <TabsTrigger value="signup" className={TRIGGER_CLASS}>
            <UserPlus />
            Sign-up
          </TabsTrigger>
        </TabsList>

        <section aria-label="Settings" className="space-y-4 lg:space-y-6">
          <div className={cn(tab !== "ai" && "hidden")}>{ai}</div>
          <div className={cn(tab !== "search" && "hidden")}>{webSearch}</div>
          <div className={cn(tab !== "finance" && "hidden")}>{billUploads}</div>
          <div className={cn(tab !== "notifications" && "hidden")}>
            {notifications}
          </div>
          <div className={cn(tab !== "families" && "hidden")}>{families}</div>
          <div className={cn(tab !== "signup" && "hidden")}>{signup}</div>
        </section>
      </Tabs>
    </div>
  );
}
