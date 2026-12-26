/** Plain-language names for the OAuth scopes an MCP client can be granted,
 * shown on /consent and in the profile's connected apps. */
export const SCOPE_LABELS: Record<string, string> = {
  openid: "Confirm who you are",
  profile: "See your name and avatar",
  email: "See your email address",
  offline_access: "Stay connected when you are not signed in",
  "finance:read": "See your Finance accounts, transactions and settlements",
  "finance:write": "Add, change and delete your Finance records",
  "family:read":
    "See your family, its members and invitations. Its Family book and shared accounts also need Finance access",
  "family:write":
    "Manage your family (people, invitations, roles). Recording or approving family spending also needs Finance access",
  "admin:read":
    "Site administrators only: see families, app access, AI settings and available models",
  "admin:write":
    "Site administrators only: change families, app access and site-wide AI providers and models, including removal of keys",
  "web:search": "Search the web through Finance's search server",
};

/** Granted to MCP clients for the Finance tools on /api/mcp. Reads need
 * FINANCE_READ; anything that changes a record needs FINANCE_WRITE too. */
export const FINANCE_READ = "finance:read";
export const FINANCE_WRITE = "finance:write";

/** Granted for the family tools on /api/mcp. Reads need FAMILY_READ; anything
 * that changes a family or its spending needs FAMILY_WRITE too. */
export const FAMILY_READ = "family:read";
export const FAMILY_WRITE = "family:write";

/** For the site-admin tools. A ceiling only: a client holding these scopes
 * still sees and runs the tools only when its user is a site admin. */
export const ADMIN_READ = "admin:read";
export const ADMIN_WRITE = "admin:write";

/** Granted for the web_search tool on /api/mcp, when the install has
 * SearXNG set up. Separate from Finance: it reads no records. */
export const WEB_SEARCH = "web:search";

/** Every scope the authorization server issues. */
export const OAUTH_SCOPES = [
  "openid",
  "profile",
  "email",
  "offline_access",
  FINANCE_READ,
  FINANCE_WRITE,
  FAMILY_READ,
  FAMILY_WRITE,
  ADMIN_READ,
  ADMIN_WRITE,
  WEB_SEARCH,
];

export function scopeLabel(scope: string) {
  return SCOPE_LABELS[scope] ?? scope;
}
