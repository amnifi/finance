/**
 * Which Google services one connected account can be used for.
 *
 * A `google_connections` row is a Google *account*, not a Drive link: Drive
 * is one service among several, and the rest (Gmail, Calendar, Sheets) are
 * added to the same account later through incremental authorization rather
 * than as separate connections. Keeping the scope strings in one table is
 * what lets `/connect?services=gmail` ask for exactly one service without
 * every caller reassembling a scope string by hand.
 *
 * `tier` is Google's own classification, and it is the difference between a
 * service that can ship and one that cannot:
 *
 * - `non-sensitive` — no review needed.
 * - `sensitive` — OAuth verification (brand review, scope justification).
 * - `restricted` — verification *plus* a CASA Tier 2 security assessment,
 *   repeated annually. Until that passes the OAuth client stays in Testing,
 *   where every refresh token expires after 7 days (see `oauth.ts`).
 *
 * So a restricted service is usable in development the day it is added here
 * and unusable in production until the assessment clears. The tier is
 * surfaced in the UI rather than hidden, so nobody enables Gmail on a
 * production install and discovers the 7-day expiry a week later.
 */

export type GoogleService = "drive" | "gmail" | "calendar" | "sheets";

export type GoogleServiceTier = "non-sensitive" | "sensitive" | "restricted";

export type GoogleServiceDefinition = {
  id: GoogleService;
  label: string;
  /** One line, shown under the service in the connectors UI. */
  description: string;
  /** Everything this service needs, beyond the base identity scopes. */
  scopes: readonly string[];
  tier: GoogleServiceTier;
};

/** Identifies the connected account. Requested with every service. */
export const GOOGLE_BASE_SCOPES = ["openid", "email"] as const;

export const GOOGLE_DRIVE_FILE_SCOPE =
  "https://www.googleapis.com/auth/drive.file";

export const GOOGLE_SERVICES: Record<GoogleService, GoogleServiceDefinition> = {
  drive: {
    id: "drive",
    label: "Drive",
    description: "Save bills to a Finance Bills folder in this account.",
    scopes: [GOOGLE_DRIVE_FILE_SCOPE],
    tier: "non-sensitive",
  },
  gmail: {
    id: "gmail",
    label: "Gmail",
    description: "Read messages, for tracking and finance workflows.",
    scopes: ["https://www.googleapis.com/auth/gmail.readonly"],
    tier: "restricted",
  },
  calendar: {
    id: "calendar",
    label: "Calendar",
    description: "Read events from this account's calendars.",
    scopes: ["https://www.googleapis.com/auth/calendar.readonly"],
    tier: "sensitive",
  },
  sheets: {
    id: "sheets",
    label: "Sheets",
    description: "Read and write spreadsheets in this account.",
    scopes: ["https://www.googleapis.com/auth/spreadsheets"],
    tier: "sensitive",
  },
};

export const GOOGLE_SERVICE_IDS = Object.keys(
  GOOGLE_SERVICES,
) as GoogleService[];

/** The service every connection starts with — the one Drive connector depends on. */
export const DEFAULT_GOOGLE_SERVICES: GoogleService[] = ["drive"];

export function isGoogleService(value: unknown): value is GoogleService {
  return typeof value === "string" && value in GOOGLE_SERVICES;
}

/**
 * Parses a `services=drive,gmail` query parameter. Unknown names are
 * dropped rather than rejected: the parameter reaches Google's consent
 * screen, so a stale bookmark should fall back to the default rather than
 * turn into an error page.
 */
export function parseGoogleServices(raw: string | null): GoogleService[] {
  if (!raw) return [...DEFAULT_GOOGLE_SERVICES];
  const parsed = raw
    .split(",")
    .map((part) => part.trim())
    .filter(isGoogleService);
  const unique = [...new Set(parsed)];
  return unique.length > 0 ? unique : [...DEFAULT_GOOGLE_SERVICES];
}

/** Round-trips through the state cookie and back out of it. */
export function serializeGoogleServices(services: GoogleService[]): string {
  return services.join(",");
}

/** Space-separated, the way Google's `scope` parameter wants it. */
export function scopesForServices(services: GoogleService[]): string {
  const scopes = new Set<string>(GOOGLE_BASE_SCOPES);
  for (const service of services) {
    for (const scope of GOOGLE_SERVICES[service].scopes) scopes.add(scope);
  }
  return [...scopes].join(" ");
}

/**
 * Which services a grant actually covers, read back from the `scope` string
 * Google returned. A service counts as granted only when *every* scope it
 * needs is present — a partial grant is not a working service.
 */
export function grantedServices(scope: string): GoogleService[] {
  const granted = new Set(scope.split(/\s+/).filter(Boolean));
  return GOOGLE_SERVICE_IDS.filter((service) =>
    GOOGLE_SERVICES[service].scopes.every((needed) => granted.has(needed)),
  );
}

export function isServiceGranted(
  scope: string,
  service: GoogleService,
): boolean {
  const granted = new Set(scope.split(/\s+/).filter(Boolean));
  return GOOGLE_SERVICES[service].scopes.every((needed) => granted.has(needed));
}
