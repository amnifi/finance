import { eq } from "drizzle-orm";
import { CloudUpload, ShieldCheck } from "lucide-react";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { Suspense } from "react";
import { PageHeader, StatusPill } from "@/components/brand/primitives";
import { getSiteAdminSession } from "@/lib/admin/guard";
import { db } from "@/lib/db";
import { connectors } from "@/lib/db/schema/connectors";
import { listGoogleConnections } from "@/lib/google/connections";
import { DriveQuota } from "../_components/drive-quota";
import { GoogleConnectionsPanel } from "../_components/google-connections-panel";
import { GoogleErrorAlert } from "../_components/google-error-alert";
import { S3ConnectorsPanel } from "../_components/s3-connectors-panel";

export const metadata: Metadata = {
  title: "Connectors",
};

export const dynamic = "force-dynamic";

const ERROR_MESSAGES: Record<string, string> = {
  denied: "Google sign-in was cancelled.",
  invalid_state: "That connection attempt expired. Try connecting again.",
  token_exchange_failed: "Google could not be reached. Try again.",
  insufficient_grant:
    "A permission wasn’t granted. Connect again and approve every one that was asked for.",
  userinfo_failed: "Could not read the connected Google account.",
  folder_failed: "Could not create the Finance Bills folder in Drive.",
  forbidden: "Only a site admin can connect a connector.",
};

/** Drive's quota is only worth fetching for an account actually using Drive. */
function usesDrive(connection: { servicesEnabled: string[] }): boolean {
  return connection.servicesEnabled.includes("drive");
}

export default async function ConnectorsPage({
  searchParams,
}: PageProps<"/app/admin/connectors">) {
  // Site admins only, and bounced to the hub rather than shown a 403 — the
  // same rule as the users dashboard next door. Every action behind this
  // page re-checks server-side (`admin/connector-actions.ts`).
  const session = await getSiteAdminSession();
  if (!session) redirect("/app");

  const [connections, s3Connectors, params] = await Promise.all([
    listGoogleConnections(),
    db.select().from(connectors).where(eq(connectors.type, "s3")),
    searchParams,
  ]);
  const errorParam = params.google_error;
  const errorCode = typeof errorParam === "string" ? errorParam : null;

  const quotaSlots: Record<string, ReactNode> = {};
  for (const connection of connections) {
    if (connection.status !== "active" || !usesDrive(connection)) continue;
    quotaSlots[connection.id] = (
      <Suspense
        key={connection.id}
        fallback={
          <span className="h-3 w-20 animate-pulse rounded-full bg-muted motion-reduce:animate-none" />
        }
      >
        <DriveQuota connection={connection} />
      </Suspense>
    );
  }

  return (
    <div className="space-y-4 lg:space-y-6">
      <PageHeader
        icon={CloudUpload}
        tone="sky"
        title="Connectors"
        badge={
          <StatusPill tone="violet" icon={ShieldCheck}>
            Site admin
          </StatusPill>
        }
        description="Everything this install connects to on the outside: cloud storage bills are saved to, and the Google accounts Drive, Gmail and other Google services run through. Only a site admin can add or remove one."
      />
      {errorCode ? (
        <GoogleErrorAlert
          message={
            ERROR_MESSAGES[errorCode] ??
            "Something went wrong connecting the Google account."
          }
        />
      ) : null}
      <GoogleConnectionsPanel
        connections={connections}
        quotaSlots={quotaSlots}
      />
      <S3ConnectorsPanel connectors={s3Connectors} />
    </div>
  );
}
