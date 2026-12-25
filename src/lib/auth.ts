import { cimd } from "@better-auth/cimd";
import { fetchClientMetadataResource } from "@better-auth/cimd/node";
import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { mcp } from "@better-auth/mcp";
import { betterAuth } from "better-auth";
import {
  APIError,
  createAuthMiddleware,
  getSessionFromCtx,
} from "better-auth/api";
import { nextCookies } from "better-auth/next-js";
import { admin, captcha, jwt, organization } from "better-auth/plugins";
import { eq } from "drizzle-orm";
import { forgetAnalytics } from "@/lib/analytics-forget";
import { recordAudit } from "./audit";
import { db } from "./db";
import { appAccess } from "./db/schema/access";
import * as authSchema from "./db/schema/auth";
import { sendEmail } from "./email";
import { familyHooks } from "./family/hooks";
import { FAMILY_MEMBER_LIMIT } from "./family/limits";
import { prepareUserDeletion } from "./family/user-deletion";
import { revokeUserOAuthTokens } from "./mcp-grant";
import { OAUTH_SCOPES } from "./oauth-scopes";
import { noteResetEmail } from "./reset-email";
import { clientIpOptions } from "./security/client-ip";
import { turnstileConfig } from "./security/turnstile";
import {
  googleSignInConfigured,
  isSelfSignUpPath,
  SIGNUP_DEFAULT_APPS,
  SIGNUP_DISABLED_CODE,
} from "./settings/signup";
import { getSignupSettings } from "./settings/store";

/**
 * The MCP endpoint's canonical resource identifier (RFC 8707 / RFC 9728).
 * Access tokens are audience-bound to it, so it must be the public URL MCP
 * clients connect to. The localhost fallback keeps `next build` working when
 * the env is absent; mcp() rejects plain HTTP on any non-loopback host.
 */
const baseURL = process.env.BETTER_AUTH_URL;

// Reset and verification links are built from this. Left unset, better-auth
// falls back to the request's Host header, which a caller can forge to point a
// reset email at their own domain. `next build` runs with NODE_ENV=production
// but has no deployment env, so it is exempt.
if (
  !baseURL &&
  process.env.NODE_ENV === "production" &&
  process.env.NEXT_PHASE !== "phase-production-build"
) {
  throw new Error(
    "BETTER_AUTH_URL is required in production: reset and verification links must not be built from the Host header.",
  );
}

export const mcpResource = `${(baseURL ?? "http://localhost:3000").replace(
  /\/+$/,
  "",
)}/api/mcp`;

/**
 * Endpoints only this app's server code may call. Families are created and
 * edited through `lib/family/service.ts`, which checks the caller's role and
 * writes the audit entry; every site-admin operation (users, roles, bans, passwords,
 * impersonation) goes through `admin/actions.ts` for the same reason, and no
 * browser code calls the plugin's /admin/* routes. Left reachable at
 * /api/auth/*, any signed-in user could mint an organization, or an admin
 * could change accounts without the audit trail.
 */
function isServerOnlyPath(path: string | undefined): boolean {
  if (!path) return false;
  return path.startsWith("/organization/") || path.startsWith("/admin/");
}

/**
 * The steps that hand an MCP client its tokens. A connected app stays
 * connected, so an admin impersonating someone must not get this far: the
 * access would outlast the impersonation. `authorize` is among them because
 * it skips the consent page for an app the person already approved.
 */
const CONNECT_APP_PATHS = new Set([
  "/oauth2/authorize",
  "/oauth2/consent",
  "/oauth2/continue",
]);

/**
 * An avatar this user uploaded through the profile action: the app route plus
 * their own id (see uploadAvatar in lib/storage/s3.ts). Anything else, such as
 * an external URL, would be fetched by every admin who views the user list.
 */
function isOwnAvatarUrl(image: string, userId: string): boolean {
  return (
    image.startsWith(`/api/avatars/${userId}/`) &&
    /^\/api\/avatars\/[A-Za-z0-9_-]+\/[a-z0-9]+\.(png|jpg|webp|gif)$/.test(
      image,
    )
  );
}

const turnstile = turnstileConfig();

const SIGNUP_DISABLED_ERROR = {
  code: SIGNUP_DISABLED_CODE,
  message:
    "Sign-up is turned off. Ask an administrator to create your account.",
};

/**
 * Google sign-in, when the install has an OAuth client. It is the same client
 * the mailbox and Drive connections use; Better Auth's callback is
 * `<BETTER_AUTH_URL>/api/auth/callback/google`, which must be listed among the
 * client's authorized redirect URIs. Only `openid email profile` is asked for
 * here: mailbox and Drive access stay their own, separate grants.
 *
 * A Google account whose verified email matches an existing, verified user is
 * linked to that user on first use, so people who already have a password can
 * sign in either way. Creating a new user this way is refused while sign-up
 * is off (see `databaseHooks.user.create`).
 */
const socialProviders = googleSignInConfigured(process.env)
  ? {
      google: {
        clientId: process.env.GOOGLE_CLIENT_ID as string,
        clientSecret: process.env.GOOGLE_CLIENT_SECRET as string,
        prompt: "select_account" as const,
      },
    }
  : undefined;

export const auth = betterAuth({
  baseURL,
  advanced: {
    // Set per install with CLIENT_IP_HEADER and TRUSTED_PROXIES. Locally no
    // header is sent and better-auth falls back to 127.0.0.1 (development
    // and test), so limits still apply.
    ipAddress: clientIpOptions(process.env),
  },
  database: drizzleAdapter(db, {
    provider: "pg",
    schema: authSchema,
  }),
  emailAndPassword: {
    enabled: true,
    // Sign-up is open at the endpoint and gated at runtime by the admin's
    // switch (the request middleware and `databaseHooks.user.create.before`),
    // which a static option here could not follow.
    disableSignUp: false,
    requireEmailVerification: true,
    // Provisioned members have no password until they follow this link. The
    // default one-hour expiry stays: an owner can send a fresh link at any
    // time, so a long-lived one buys little and every forgotten-password
    // link would share the longer window.
    // A changed password ends every other sign-in of that account.
    revokeSessionsOnPasswordReset: true,
    sendResetPassword: async ({ user, url }) => {
      try {
        await sendEmail({
          to: user.email,
          subject: "Set your Finance password",
          html: `<p>Choose a password for your Finance account by clicking the link below. The link works for one hour.</p><p><a href="${url}">${url}</a></p><p>If you weren't expecting this, you can ignore this email.</p>`,
        });
        noteResetEmail(true);
      } catch (error) {
        // better-auth swallows this; `trackResetEmail` is how a caller that
        // needs to know (provisioning) finds out.
        noteResetEmail(false);
        throw error;
      }
    },
    // Following the emailed link proves the person controls the inbox, which
    // is all email verification asks. Without this a provisioned member would
    // set a password and still be refused at sign-in.
    onPasswordReset: async ({ user }) => {
      await revokeUserOAuthTokens(user.id);
      if (user.emailVerified) return;
      await db
        .update(authSchema.user)
        .set({ emailVerified: true })
        .where(eq(authSchema.user.id, user.id));
    },
  },
  socialProviders,
  emailVerification: {
    // A self-service sign-up proves its inbox before it can sign in, and the
    // link signs it straight in. Accounts an admin creates or an owner
    // provisions come through `/admin/create-user`, which sends nothing.
    sendOnSignUp: true,
    autoSignInAfterVerification: true,
    sendVerificationEmail: async ({ user, url }) => {
      await sendEmail({
        to: user.email,
        subject: "Verify your email address",
        html: `<p>Confirm your email address for Finance by clicking the link below.</p><p><a href="${url}">${url}</a></p>`,
      });
    },
  },
  user: {
    changeEmail: {
      enabled: true,
      sendChangeEmailConfirmation: async ({ user, newEmail, url }) => {
        await sendEmail({
          to: user.email,
          subject: "Approve your email change",
          html: `<p>Someone requested changing the email on your Finance account to <strong>${newEmail}</strong>.</p><p>If this was you, approve the change: <a href="${url}">${url}</a></p><p>If you didn't request this, you can ignore this email.</p>`,
        });
      },
    },
    deleteUser: {
      enabled: true,
      // Self-service deletion, before Better Auth touches sessions or
      // accounts, so a refusal (an owner with people in the family) leaves
      // the account fully intact.
      beforeDelete: async (user) => {
        await prepareUserDeletion(user.id, "self");
      },
    },
  },
  databaseHooks: {
    account: {
      update: {
        // A signed-in password change (`/change-password`, `/set-password`)
        // updates the one credential account row. A reset goes through
        // `onPasswordReset` above, and a site admin's set-password through
        // its server action; both revoke there.
        after: async (row) => {
          const changed = row as {
            userId?: string;
            providerId?: string;
          } | null;
          if (changed?.userId && changed.providerId === "credential") {
            await revokeUserOAuthTokens(changed.userId);
          }
        },
      },
    },
    user: {
      create: {
        // Self-service sign-up, by email or by a first Google sign-in, only
        // while the site admin's switch is on. Server-side creation (an
        // admin, a family owner provisioning someone) runs on other paths
        // and is never refused here.
        before: async (_user, ctx) => {
          if (!isSelfSignUpPath(ctx?.path)) return;
          if (!(await getSignupSettings()).enabled) {
            // Not FORBIDDEN: email sign-up answers a 403 from this hook with
            // a fake success (to hide which emails exist), which would tell
            // the person to check an inbox for a link that never comes. The
            // request middleware refuses email sign-up before it gets here;
            // this is what stops a first Google sign-in.
            throw APIError.from("BAD_REQUEST", SIGNUP_DISABLED_ERROR);
          }
        },
        // A person who signed themselves up gets the default apps, so they
        // land somewhere usable; an admin's creation grants its own. Runs
        // after the user row commits.
        after: async (user, ctx) => {
          if (!isSelfSignUpPath(ctx?.path)) return;
          const method = ctx?.path === "/sign-up/email" ? "email" : "google";
          try {
            await db
              .insert(appAccess)
              .values(
                SIGNUP_DEFAULT_APPS.map((app) => ({
                  userId: user.id,
                  app,
                  grantedBy: null,
                })),
              )
              .onConflictDoNothing();
          } catch (error) {
            console.error("[auth] granting sign-up apps failed", error);
          }
          await recordAudit({
            actorType: "user",
            actorId: user.id,
            userId: user.id,
            action: "auth.user.signed_up",
            targetType: "user",
            targetId: user.id,
            metadata: { method, apps: SIGNUP_DEFAULT_APPS },
          });
        },
      },
      delete: {
        // Fires for every deletion of a user row, including a site admin's
        // `removeUser`, which has no `beforeDelete`. Never refuses: an
        // owner's family passes to a successor or is deleted.
        before: async (user) => {
          await prepareUserDeletion(user.id, "admin");
        },
        after: async (user) => {
          forgetAnalytics(user.id);
        },
      },
    },
  },
  hooks: {
    // `ctx.request` is the incoming HTTP Request and is only set when the call
    // arrives through `auth.handler` (the /api/auth/* route). A direct
    // `auth.api.*({ headers, body })` call from a server action carries no
    // `request`, so it passes while the same endpoint over HTTP is refused.
    before: createAuthMiddleware(async (ctx) => {
      if (
        ctx.path === "/sign-up/email" &&
        !(await getSignupSettings()).enabled
      ) {
        throw APIError.from("FORBIDDEN", SIGNUP_DISABLED_ERROR);
      }
      if (ctx.request && isServerOnlyPath(ctx.path)) {
        throw APIError.from("FORBIDDEN", {
          code: "SERVER_ONLY_ENDPOINT",
          message: "This endpoint is not available over HTTP.",
        });
      }
      if (CONNECT_APP_PATHS.has(ctx.path)) {
        const current = await getSessionFromCtx(ctx);
        if (current?.session.impersonatedBy) {
          throw APIError.from("FORBIDDEN", {
            code: "IMPERSONATING",
            message:
              "Apps can't be connected while impersonating someone. Stop impersonating first.",
          });
        }
      }
      // Avatars are uploaded through the profile action, which stores the
      // image under /api/avatars/<user id>/. The built-in endpoint would also
      // accept any URL, to be loaded by whoever views the user.
      if (ctx.path === "/update-user") {
        const image = (ctx.body as { image?: unknown } | undefined)?.image;
        if (image !== undefined && image !== null && image !== "") {
          const session = await getSessionFromCtx(ctx);
          if (
            typeof image !== "string" ||
            !session ||
            !isOwnAvatarUrl(image, session.user.id)
          ) {
            throw APIError.from("BAD_REQUEST", {
              code: "INVALID_AVATAR",
              message: "Upload a picture from your profile instead.",
            });
          }
        }
      }
    }),
  },
  plugins: [
    admin({ adminRoles: ["admin"], defaultRole: "user" }),
    // A family is an organization with Better Auth's own owner / admin /
    // member roles, so the plugin's permission checks agree with ours.
    organization({
      // Only the family service creates organizations (as a system call that
      // names the user); the HTTP route is blocked above as well.
      allowUserToCreateOrganization: false,
      membershipLimit: FAMILY_MEMBER_LIMIT,
      // Invitations are written by the family service; if the plugin's own
      // accept route is ever reached, it still demands a verified email.
      requireEmailVerificationOnInvitation: true,
      organizationHooks: familyHooks,
    }),
    // Signing keys for the MCP access tokens, published at /api/auth/jwks.
    jwt(),
    // OAuth 2.1 authorization server for MCP clients. Tokens are bound to
    // mcpResource and checked by requireMcpAuth in app/api/mcp/route.ts.
    mcp({
      loginPage: "/login",
      consentPage: "/consent",
      resource: mcpResource,
      // Registered clients may ask for any of these; each grant is still
      // only what the person approves on /consent.
      scopes: OAUTH_SCOPES,
      // MCP deprecates dynamic registration in favour of CIMD (below), but
      // most clients in use today still register this way. Registered
      // clients are public and every grant still needs a signed-in user's
      // consent, so open registration only ever creates an unused row.
      allowDynamicClientRegistration: true,
      allowUnauthenticatedClientRegistration: true,
    }),
    // Client ID Metadata Documents: a client identifies itself by an HTTPS
    // URL instead of registering. The node transport pins DNS and refuses
    // private addresses, so a client_id cannot be used to probe the LAN.
    cimd({
      fetchClientMetadataResource,
      metadataProfile: "mcp-2026-07-28",
    }),
    // Cloudflare Turnstile on the plugin's default endpoints: password
    // sign-in (the login page and the profile's re-authenticate dialog),
    // sign-up (the /signup page, while the admin's switch is on) and
    // forgotten-password requests, which
    // no browser page sends; the app's own calls go through auth.api and
    // skip this check. Off when the keys are unset (lib/security/turnstile.ts).
    ...(turnstile
      ? [
          captcha({
            provider: "cloudflare-turnstile",
            secretKey: turnstile.secretKey,
          }),
        ]
      : []),
    nextCookies(),
  ],
});
