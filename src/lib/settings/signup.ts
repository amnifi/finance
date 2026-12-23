/**
 * Whether people may create their own account, with email and password or
 * with Google. Pure: the stored jsonb goes through `parseSignupSettings`, and a
 * missing row reads as **off**, so an install that never touched the switch
 * stays closed to strangers exactly as it was before sign-up existed.
 *
 * Only self-service creation is covered. A site admin creating an account and
 * an owner provisioning a family member go through `/admin/create-user`, which
 * this never refuses, and anyone who already has an account can always sign in,
 * Google included.
 */

import type { AppSlug } from "@/lib/app-slugs";

export const SIGNUP_SETTINGS_KEY = "auth.signup";

export type SignupSettings = { enabled: boolean };

export const DEFAULT_SIGNUP_SETTINGS: SignupSettings = { enabled: false };

/** What a person who signs themselves up may open. Admins change it per
 * person afterwards, as for anyone else. */
export const SIGNUP_DEFAULT_APPS: AppSlug[] = ["finance"];

export function parseSignupSettings(value: unknown): SignupSettings {
  const raw = (value ?? {}) as { enabled?: unknown };
  return {
    enabled:
      typeof raw.enabled === "boolean"
        ? raw.enabled
        : DEFAULT_SIGNUP_SETTINGS.enabled,
  };
}

/**
 * Better Auth endpoints that create a user on a stranger's say-so: the email
 * sign-up form, the OAuth callback that registers a first-time Google user,
 * and a social sign-in by ID token. Paths arrive either as the route template
 * (`/callback/:id`) or resolved (`/callback/google`), so both are matched.
 */
export function isSelfSignUpPath(path: string | undefined | null): boolean {
  if (!path) return false;
  return (
    path === "/sign-up/email" ||
    path === "/sign-in/social" ||
    path.startsWith("/callback/")
  );
}

/** Google sign-in is offered only when the OAuth client is configured. */
export function googleSignInConfigured(
  env: Record<string, string | undefined>,
): boolean {
  return Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);
}

/** The error code Better Auth returns, and the login page reads back from
 * `?error=`, when a sign-up is refused because the switch is off. */
export const SIGNUP_DISABLED_CODE = "SIGNUP_DISABLED";
