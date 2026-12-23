export const SETTINGS_TABS = [
  "ai",
  "search",
  "finance",
  "notifications",
  "families",
  "signup",
] as const;

export type SettingsTab = (typeof SETTINGS_TABS)[number];

export const DEFAULT_SETTINGS_TAB: SettingsTab = "ai";

export function parseSettingsTab(value: unknown): SettingsTab {
  return typeof value === "string" &&
    (SETTINGS_TABS as readonly string[]).includes(value)
    ? (value as SettingsTab)
    : DEFAULT_SETTINGS_TAB;
}

export type SettingsSummary = {
  ai: {
    configuredProviders: number;
    textModel: string | null;
  };
  webSearch: {
    enabled: boolean;
    configured: boolean;
    host: string | null;
  };
  billUploads: {
    activeCount: number;
    maxFiles: number;
    maxFileSizeMb: number;
  };
  notifications: {
    emailEnabled: boolean;
  };
  families: {
    enabled: boolean;
  };
  signup: {
    enabled: boolean;
    googleConfigured: boolean;
  };
};
