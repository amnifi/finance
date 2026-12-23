/**
 * Whether the worker sends alert emails at all, set by a site admin. Pure:
 * the stored jsonb goes through `parseNotificationSettings`, so a missing
 * row reads as on — alerts work out of the box, as they did before this
 * switch existed.
 *
 * Account emails (verifying an address, approving an email change) are not
 * covered: sign-in depends on them, so they always send.
 */

export const NOTIFICATION_SETTINGS_KEY = "notifications.email";

export type NotificationSettings = {
  /** Alert emails: connectors and finance. */
  emailEnabled: boolean;
};

export const DEFAULT_NOTIFICATION_SETTINGS: NotificationSettings = {
  emailEnabled: true,
};

export function parseNotificationSettings(
  value: unknown,
): NotificationSettings {
  const raw = (value ?? {}) as Partial<
    Record<keyof NotificationSettings, unknown>
  >;
  return {
    emailEnabled:
      typeof raw.emailEnabled === "boolean"
        ? raw.emailEnabled
        : DEFAULT_NOTIFICATION_SETTINGS.emailEnabled,
  };
}
