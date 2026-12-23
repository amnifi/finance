import {
  GoogleNeedsReauthError,
  getGoogleAccessToken,
} from "@/lib/connectors/google-drive";
import { listActiveGoogleConnections } from "@/lib/google/connections";

export type GoogleValidationStats = {
  validated: number;
  needsReauth: number;
};

/**
 * Refreshes every active connection once a day. This is what catches a
 * revocation early — without it, a connection could sit unused for months
 * and only surface as broken the next time a bill upload tries to use it — and
 * keeps a Testing-mode token (7-day expiry) from going stale through disuse.
 */
export async function runGoogleConnectionValidation(): Promise<GoogleValidationStats> {
  const connections = await listActiveGoogleConnections();
  let validated = 0;
  let needsReauth = 0;

  for (const connection of connections) {
    try {
      await getGoogleAccessToken(connection);
      validated++;
    } catch (error) {
      if (error instanceof GoogleNeedsReauthError) {
        needsReauth++;
        continue;
      }
      console.error(
        `[google] validation failed for connection ${connection.id}`,
        error,
      );
    }
  }

  return { validated, needsReauth };
}
