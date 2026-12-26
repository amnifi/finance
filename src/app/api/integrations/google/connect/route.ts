import { type NextRequest, NextResponse } from "next/server";
import { requireSiteAdmin } from "@/lib/admin/guard";
import { auth } from "@/lib/auth";
import { requireFinanceAccess } from "@/lib/finance/access";
import {
  buildAuthorizationUrl,
  generateOAuthState,
  generatePkce,
} from "@/lib/google/oauth";
import {
  type GoogleService,
  parseGoogleServices,
  serializeGoogleServices,
} from "@/lib/google/services";
import { originFromRequest } from "@/lib/origin";

export const dynamic = "force-dynamic";

const STATE_COOKIE = "g_oauth_state";
const VERIFIER_COOKIE = "g_oauth_verifier";
/**
 * Which services this run asked for, so the callback can tell a grant that
 * covers them from one the user trimmed on the consent screen. A cookie
 * rather than the `state` parameter: `state` is compared byte-for-byte
 * against the cookie, and packing data into it would mean parsing something
 * that came back from a redirect before it has been authenticated.
 */
const SERVICES_COOKIE = "g_oauth_services";
/**
 * Set to `finance-mail` when the flow adds a Finance mailbox rather than a
 * site-wide connection. The callback is shared because Google redirects only
 * to registered URIs; this is how it knows which of the two to store.
 */
const PURPOSE_COOKIE = "g_oauth_purpose";
const FINANCE_MAIL_PURPOSE = "finance-mail";
/** Long enough to complete Google's consent screen, short enough not to matter if abandoned. */
const COOKIE_MAX_AGE_SECONDS = 600;

/**
 * Starts a Google connection flow: a separate OAuth2 grant from better-auth
 * sign-in, with its own scopes and its own short-lived state/PKCE cookies.
 * `/api/*` is excluded from `proxy.ts`, so the session is checked here.
 *
 * `?services=gmail` asks for one service on its own. The grant is
 * incremental (see `buildAuthorizationUrl`), so this both connects a new
 * account and adds a service to an existing one — the callback sorts out
 * which. With no parameter it connects for Drive, which is what the
 * "Connect Google account" button does.
 */
export async function GET(request: NextRequest) {
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session?.user) {
    return NextResponse.redirect(new URL("/login", originFromRequest(request)));
  }
  const forFinanceMail =
    request.nextUrl.searchParams.get("for") === FINANCE_MAIL_PURPOSE;

  let services: GoogleService[];
  if (forFinanceMail) {
    // A mailbox is private to the Finance ledger it is added to, so the gate
    // is the same one that guards the rest of that ledger.
    const access = await requireFinanceAccess(
      session.user,
      "finance.mailbox.connect",
    );
    if (!access) {
      return NextResponse.redirect(
        new URL(
          "/app/finance/automation?mail_error=forbidden",
          originFromRequest(request),
        ),
      );
    }
    services = ["gmail"];
  } else {
    // Site admins only: the connection this flow creates is shared by every
    // account on the install, so an account admin connecting their own Drive
    // would be handing it to everyone.
    const admin = await requireSiteAdmin("google.connect");
    if (!admin) {
      return NextResponse.redirect(
        new URL(
          "/app/admin/connectors?google_error=forbidden",
          originFromRequest(request),
        ),
      );
    }
    services = parseGoogleServices(
      request.nextUrl.searchParams.get("services"),
    );
  }

  const state = generateOAuthState();
  const { verifier, challenge } = generatePkce();
  const authorizationUrl = buildAuthorizationUrl({
    state,
    codeChallenge: challenge,
    services,
  });

  const response = NextResponse.redirect(authorizationUrl);
  const cookieOptions = {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
    maxAge: COOKIE_MAX_AGE_SECONDS,
    path: "/api/integrations/google",
  };
  response.cookies.set(STATE_COOKIE, state, cookieOptions);
  response.cookies.set(VERIFIER_COOKIE, verifier, cookieOptions);
  response.cookies.set(
    SERVICES_COOKIE,
    serializeGoogleServices(services),
    cookieOptions,
  );
  if (forFinanceMail) {
    response.cookies.set(PURPOSE_COOKIE, FINANCE_MAIL_PURPOSE, cookieOptions);
  } else {
    // Cleared on its own path: a leftover from an abandoned mailbox flow
    // must not turn this admin connect into a mailbox.
    response.cookies.set(PURPOSE_COOKIE, "", { ...cookieOptions, maxAge: 0 });
  }
  return response;
}
