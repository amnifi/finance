import { type NextRequest, NextResponse } from "next/server";
import { requireSiteAdmin } from "@/lib/admin/guard";
import { clientIp, recordAudit } from "@/lib/audit";
import { auth } from "@/lib/auth";
import { encryptString } from "@/lib/crypto/secretbox";
import { requireFinanceAccess } from "@/lib/finance/access";
import { upsertMailbox } from "@/lib/finance/mailboxes";
import {
  findGoogleConnectionByEmail,
  upsertGoogleConnection,
  upsertGoogleDriveConnector,
} from "@/lib/google/connections";
import { createDriveFolder } from "@/lib/google/drive";
import {
  exchangeCodeForTokens,
  fetchGoogleUserInfo,
  GoogleOAuthError,
} from "@/lib/google/oauth";
import {
  type GoogleService,
  isServiceGranted,
  parseGoogleServices,
} from "@/lib/google/services";
import { originFromRequest } from "@/lib/origin";

export const dynamic = "force-dynamic";

const STATE_COOKIE = "g_oauth_state";
const VERIFIER_COOKIE = "g_oauth_verifier";
const SERVICES_COOKIE = "g_oauth_services";
/** See `/connect`: marks a flow that adds a Finance mailbox. */
const PURPOSE_COOKIE = "g_oauth_purpose";
const FINANCE_MAIL_PURPOSE = "finance-mail";
const COOKIE_PATH = "/api/integrations/google";
const CONNECTORS_PATH = "/app/admin/connectors";
const FINANCE_MAIL_PATH = "/app/finance/automation";
const TOKEN_ENV_VAR = "GOOGLE_TOKEN_ENCRYPTION_KEY";

function redirectToConnectors(request: NextRequest, error?: string) {
  const url = new URL(CONNECTORS_PATH, originFromRequest(request));
  if (error) url.searchParams.set("google_error", error);
  const response = NextResponse.redirect(url);
  response.cookies.delete(STATE_COOKIE);
  response.cookies.delete(VERIFIER_COOKIE);
  response.cookies.delete(SERVICES_COOKIE);
  return response;
}

/** Ends a mailbox flow back on the Mail page, its cookies cleared on their own path. */
function redirectToFinanceMail(
  request: NextRequest,
  outcome: { error: string } | { added: string },
) {
  const url = new URL(FINANCE_MAIL_PATH, originFromRequest(request));
  if ("error" in outcome) url.searchParams.set("mail_error", outcome.error);
  else url.searchParams.set("mail_added", outcome.added);
  const response = NextResponse.redirect(url);
  for (const name of [
    STATE_COOKIE,
    VERIFIER_COOKIE,
    SERVICES_COOKIE,
    PURPOSE_COOKIE,
  ]) {
    response.cookies.set(name, "", { path: COOKIE_PATH, maxAge: 0 });
  }
  return response;
}

/**
 * The finance half of the callback: the same state and PKCE checks, then the
 * grant is stored as a mailbox of the caller's Finance account instead of a
 * site-wide connection. No admin role is needed — the mailbox is visible to
 * that account alone.
 */
async function completeFinanceMailbox(
  request: NextRequest,
  sessionUser: { id: string },
) {
  const access = await requireFinanceAccess(
    sessionUser,
    "finance.mailbox.connect",
  );
  if (!access) return redirectToFinanceMail(request, { error: "forbidden" });

  const params = request.nextUrl.searchParams;
  if (params.get("error")) {
    return redirectToFinanceMail(request, { error: "denied" });
  }
  const code = params.get("code");
  const returnedState = params.get("state");
  const expectedState = request.cookies.get(STATE_COOKIE)?.value;
  const verifier = request.cookies.get(VERIFIER_COOKIE)?.value;
  if (
    !code ||
    !returnedState ||
    !expectedState ||
    !verifier ||
    returnedState !== expectedState
  ) {
    return redirectToFinanceMail(request, { error: "invalid_state" });
  }

  let tokens: Awaited<ReturnType<typeof exchangeCodeForTokens>>;
  try {
    tokens = await exchangeCodeForTokens({ code, codeVerifier: verifier });
  } catch (error) {
    console.error("[google] mailbox token exchange failed", error);
    const errorCode =
      error instanceof GoogleOAuthError ? error.code : undefined;
    return redirectToFinanceMail(request, {
      error: errorCode ?? "token_exchange_failed",
    });
  }
  if (!isServiceGranted(tokens.scope, "gmail") || !tokens.refresh_token) {
    return redirectToFinanceMail(request, { error: "insufficient_grant" });
  }

  let email: string;
  try {
    ({ email } = await fetchGoogleUserInfo(tokens.access_token));
  } catch (error) {
    console.error("[google] mailbox userinfo failed", error);
    return redirectToFinanceMail(request, { error: "userinfo_failed" });
  }

  const mailbox = await upsertMailbox({
    ownerId: access.ownerId,
    addedBy: sessionUser.id,
    email,
    refreshToken: tokens.refresh_token,
    scope: tokens.scope,
  });
  // The address stays out of the audit log, like every Finance record.
  await recordAudit({
    actorType: "user",
    actorId: sessionUser.id,
    userId: access.ownerId,
    action: "finance.mailbox.connected",
    targetType: "finance_mailbox",
    targetId: mailbox.id,
    ipAddress: clientIp(request),
    userAgent: request.headers.get("user-agent"),
  });
  return redirectToFinanceMail(request, { added: mailbox.id });
}

/**
 * Verifies `state`, exchanges the code (with PKCE), rejects the grant unless
 * it covers every service `/connect` asked for and carries a refresh token,
 * and upserts the connection with that token encrypted at rest.
 *
 * Drive is handled as one service among several rather than as the point of
 * the flow: the app's Drive folder and the `google_drive` connector
 * row are created only when Drive is in play, so connecting an account for
 * Gmail alone leaves no empty folder behind in it.
 */
export async function GET(request: NextRequest) {
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session?.user) {
    return NextResponse.redirect(new URL("/login", originFromRequest(request)));
  }
  if (request.cookies.get(PURPOSE_COOKIE)?.value === FINANCE_MAIL_PURPOSE) {
    return completeFinanceMailbox(request, session.user);
  }
  // Mirrors the guard on /connect — re-checked here because the callback is
  // reachable on its own, not only as that route's continuation.
  const admin = await requireSiteAdmin("google.connect");
  if (!admin) return redirectToConnectors(request, "forbidden");

  const params = request.nextUrl.searchParams;
  if (params.get("error")) return redirectToConnectors(request, "denied");

  const code = params.get("code");
  const returnedState = params.get("state");
  const expectedState = request.cookies.get(STATE_COOKIE)?.value;
  const verifier = request.cookies.get(VERIFIER_COOKIE)?.value;

  if (
    !code ||
    !returnedState ||
    !expectedState ||
    !verifier ||
    returnedState !== expectedState
  ) {
    return redirectToConnectors(request, "invalid_state");
  }

  let tokens: Awaited<ReturnType<typeof exchangeCodeForTokens>>;
  try {
    tokens = await exchangeCodeForTokens({ code, codeVerifier: verifier });
  } catch (error) {
    console.error("[google] token exchange failed", error);
    const errorCode =
      error instanceof GoogleOAuthError ? error.code : undefined;
    return redirectToConnectors(request, errorCode ?? "token_exchange_failed");
  }

  // What this run asked for. A grant is only accepted when it covers all of
  // it — Google's consent screen lets a user clear individual checkboxes, and
  // a half-granted service would fail later at the API call instead of here.
  const requested = parseGoogleServices(
    request.cookies.get(SERVICES_COOKIE)?.value ?? null,
  );
  const missing = requested.filter(
    (service) => !isServiceGranted(tokens.scope, service),
  );
  if (missing.length > 0 || !tokens.refresh_token) {
    return redirectToConnectors(request, "insufficient_grant");
  }

  let email: string;
  try {
    ({ email } = await fetchGoogleUserInfo(tokens.access_token));
  } catch (error) {
    console.error("[google] userinfo failed", error);
    return redirectToConnectors(request, "userinfo_failed");
  }

  const existing = await findGoogleConnectionByEmail(email);
  // Adding Gmail to an account must not switch Drive off, so the stored set
  // is widened, never replaced. `include_granted_scopes` keeps `scope` itself
  // cumulative in the same way.
  const servicesEnabled: GoogleService[] = [
    ...new Set([...(existing?.servicesEnabled ?? []), ...requested]),
  ];

  // Reconnecting an account reuses its folder rather than creating a second
  // app folder under drive.file's isolated view. An account
  // without Drive gets none at all until Drive is added.
  let driveFolderId = existing?.driveFolderId ?? null;
  if (!driveFolderId && servicesEnabled.includes("drive")) {
    try {
      driveFolderId = await createDriveFolder(tokens.access_token);
    } catch (error) {
      console.error("[google] folder creation failed", error);
      return redirectToConnectors(request, "folder_failed");
    }
  }

  const refreshTokenEncrypted = encryptString(
    tokens.refresh_token,
    TOKEN_ENV_VAR,
  );
  const connection = await upsertGoogleConnection({
    createdBy: admin.id,
    googleAccountEmail: email,
    refreshTokenEncrypted,
    scope: tokens.scope,
    servicesEnabled,
    driveFolderId,
  });
  if (servicesEnabled.includes("drive")) {
    await upsertGoogleDriveConnector({
      createdBy: admin.id,
      connectionId: connection.id,
      name: `Google Drive (${email})`,
    });
  }

  await recordAudit({
    actorType: "user",
    actorId: admin.id,
    userId: admin.id,
    action: "google.connected",
    targetType: "google_connection",
    targetId: connection.id,
    metadata: { email, services: servicesEnabled, granted: requested },
    ipAddress: clientIp(request),
    userAgent: request.headers.get("user-agent"),
  });

  const response = NextResponse.redirect(
    new URL(CONNECTORS_PATH, originFromRequest(request)),
  );
  response.cookies.delete(STATE_COOKIE);
  response.cookies.delete(VERIFIER_COOKIE);
  response.cookies.delete(SERVICES_COOKIE);
  return response;
}
