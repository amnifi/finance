import { createRemoteJWKSet, decodeJwt, jwtVerify } from "jose";

/**
 * Gmail push notifications, delivered by a Cloud Pub/Sub push subscription.
 *
 * Gmail publishes to `GMAIL_PUSH_TOPIC`; the subscription POSTs each message
 * to `/api/integrations/google/gmail-push` with an OIDC token Google signs
 * for `GMAIL_PUSH_SERVICE_ACCOUNT`, and the audience set on the
 * subscription, `GMAIL_PUSH_AUDIENCE`. Without the topic, nothing watches a
 * mailbox and the 15-minute poll is the only trigger.
 */
export type MailPushConfig = {
  topic: string;
  audience: string | null;
  serviceAccount: string | null;
};

export function mailPushConfig(): MailPushConfig | null {
  const topic = process.env.GMAIL_PUSH_TOPIC?.trim();
  if (!topic) return null;
  return {
    topic,
    audience: process.env.GMAIL_PUSH_AUDIENCE?.trim() || null,
    serviceAccount: process.env.GMAIL_PUSH_SERVICE_ACCOUNT?.trim() || null,
  };
}

const GOOGLE_JWKS = createRemoteJWKSet(
  new URL("https://www.googleapis.com/oauth2/v3/certs"),
);

/**
 * Null when `authorization` carries a Google-signed token for this
 * subscription's audience and service account, otherwise why not. Both must
 * be configured: the endpoint is public, and a token Google signed for
 * anyone else's subscription would otherwise pass. The reason names what
 * the token claimed, never the token, so it is safe to log.
 */
export async function pushTokenProblem(
  config: MailPushConfig,
  authorization: string | null,
): Promise<string | null> {
  if (!config.audience || !config.serviceAccount) {
    return "GMAIL_PUSH_AUDIENCE or GMAIL_PUSH_SERVICE_ACCOUNT is not set";
  }
  const token = authorization?.match(/^Bearer\s+(\S+)$/i)?.[1];
  if (!token) {
    return "no bearer token: turn on authentication on the subscription";
  }
  let claimed = "";
  try {
    const { aud, email } = decodeJwt(token);
    claimed = ` (token: audience ${JSON.stringify(aud)}, service account ${JSON.stringify(email)})`;
  } catch {
    return "the bearer token is not a JWT";
  }
  try {
    const { payload } = await jwtVerify(token, GOOGLE_JWKS, {
      issuer: ["https://accounts.google.com", "accounts.google.com"],
      audience: config.audience,
    });
    if (payload.email !== config.serviceAccount) {
      return `service account is not GMAIL_PUSH_SERVICE_ACCOUNT${claimed}`;
    }
    if (payload.email_verified !== true) {
      return `service account email is not verified${claimed}`;
    }
    return null;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return `${reason}${claimed}`;
  }
}

/**
 * The mailbox a push is about. The Pub/Sub envelope wraps Gmail's JSON,
 * base64-encoded: `{ "emailAddress": "...", "historyId": 1234 }`.
 */
export function parsePushBody(body: unknown): { emailAddress: string } | null {
  const data = (body as { message?: { data?: unknown } } | null)?.message?.data;
  if (typeof data !== "string" || data.length > 4096) return null;
  try {
    const inner = JSON.parse(Buffer.from(data, "base64").toString("utf8")) as {
      emailAddress?: unknown;
    };
    const email =
      typeof inner.emailAddress === "string"
        ? inner.emailAddress.trim().toLowerCase()
        : "";
    return email.includes("@") ? { emailAddress: email } : null;
  } catch {
    return null;
  }
}
