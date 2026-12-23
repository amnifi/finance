import { oauthProviderClient } from "@better-auth/oauth-provider/client";
import { createAuthClient } from "better-auth/react";

export const authClient = createAuthClient({
  baseURL: process.env.NEXT_PUBLIC_BETTER_AUTH_URL,
  // Forwards the signed OAuth query from /login and /consent so a sign-in
  // started by an MCP client resumes its authorization afterwards.
  plugins: [oauthProviderClient()],
});

export const {
  signIn,
  signUp,
  signOut,
  useSession,
  updateUser,
  changeEmail,
  changePassword,
  deleteUser,
  listSessions,
  revokeSession,
  revokeOtherSessions,
  revokeSessions,
  listAccounts,
  linkSocial,
  unlinkAccount,
} = authClient;
