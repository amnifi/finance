/**
 * The site-wide Families switch. Only the switch is stored
 * (`parseFamilySettings`), and a missing row reads as on, so an install that
 * never touched it behaves as it always did. Turning it off hides the feature
 * for everyone; nothing is deleted.
 */

export const FAMILY_SETTINGS_KEY = "families";

export type FamilySiteSettings = { enabled: boolean };

export const DEFAULT_FAMILY_SITE_SETTINGS: FamilySiteSettings = {
  enabled: true,
};

export function parseFamilySettings(value: unknown): FamilySiteSettings {
  const raw = (value ?? {}) as { enabled?: unknown };
  return {
    enabled:
      typeof raw.enabled === "boolean"
        ? raw.enabled
        : DEFAULT_FAMILY_SITE_SETTINGS.enabled,
  };
}
