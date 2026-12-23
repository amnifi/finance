import { getGoogleAccessToken } from "@/lib/connectors/google-drive";
import type { GoogleConnection } from "@/lib/db/schema/google";
import { formatBytes } from "@/lib/format";
import {
  type DriveQuota as DriveQuotaData,
  getDriveQuota,
} from "@/lib/google/drive";

/**
 * Streamed per-connection: fetches one Google Drive account's quota and
 * renders it inline. Rendered from `connectors/page.tsx` (a Server
 * Component) wrapped in its own `<Suspense>` so one slow/failing account
 * never blocks the rest of the page — a thrown error or a `null` quota both
 * surface as a visible "Quota unavailable" note instead of silently
 * rendering nothing.
 */
export async function DriveQuota({
  connection,
}: {
  connection: GoogleConnection;
}) {
  let quota: DriveQuotaData | null = null;
  try {
    const accessToken = await getGoogleAccessToken(connection);
    quota = await getDriveQuota(accessToken);
  } catch {
    quota = null;
  }

  if (quota?.limitBytes == null || quota?.usageBytes == null) {
    return (
      <span className="text-xs text-muted-foreground italic">
        Quota unavailable
      </span>
    );
  }

  return (
    <span className="text-xs text-muted-foreground tabular-nums">
      {formatBytes(quota.usageBytes)} / {formatBytes(quota.limitBytes)}
    </span>
  );
}
