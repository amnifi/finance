import { oauthProviderAuthServerMetadata } from "@better-auth/oauth-provider";
import { auth } from "@/lib/auth";

/**
 * RFC 8414 authorization server metadata. The issuer is `<origin>/api/auth`,
 * so clients look for it at `/.well-known/oauth-authorization-server/api/auth`,
 * outside the auth catch-all. The OpenID variant is path-appended and is
 * already served there, at `/api/auth/.well-known/openid-configuration`.
 */
export const GET = oauthProviderAuthServerMetadata(auth);
