"use client";

import { Cloud, Plug, Unplug, UserRoundCheck } from "lucide-react";
import type { ReactNode } from "react";
import { PendingLink } from "@/components/app-shell/nav-progress";
import { EmptyState, StatusPill } from "@/components/brand/primitives";
import { ConnectorRow } from "@/components/data/connector-row";
import { PanelHeader } from "@/components/data/panel-header";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import type { GoogleConnection } from "@/lib/db/schema/google";
import { cn } from "@/lib/utils";
import { disconnectGoogleConnection } from "../google-actions";
import { GoogleServiceChips } from "./google-service-chips";

/**
 * One connected Google account per row, with the services it is used for as
 * chips inside that row — Drive, Gmail, Calendar and Sheets all live here
 * rather than on a screen of their own. Drive doubles as a storage
 * connector, which is why this panel sits above the S3 one on the same page.
 */

export function GoogleConnectionsPanel({
  connections,
  quotaSlots,
}: {
  connections: GoogleConnection[];
  quotaSlots: Record<string, ReactNode>;
}) {
  return (
    <Card>
      <PanelHeader
        icon={Cloud}
        tone="sky"
        title="Google"
        count={connections.length}
        description={
          "One connection per Google account. Drive saves bills to a single app folder; other services are added to the same account as they are needed."
        }
        action={
          <PendingLink
            href="/api/integrations/google/connect"
            className={cn(buttonVariants({ size: "sm" }), "gap-1.5 text-xs")}
          >
            <Plug className="size-4" />
            Connect Google account
          </PendingLink>
        }
      />

      <CardContent>
        {connections.length === 0 ? (
          <EmptyState
            icon={Cloud}
            tone="sky"
            title="No Google account connected"
            description="Connect a Google account to store bills in Drive and read bank alerts from Gmail. The app only ever sees the Drive files it creates."
            className="py-8 sm:py-10"
          />
        ) : (
          <ul className="space-y-2">
            {connections.map((connection) => (
              <ConnectionRow
                key={connection.id}
                connection={connection}
                quotaSlot={quotaSlots[connection.id]}
              />
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function ConnectionRow({
  connection,
  quotaSlot,
}: {
  connection: GoogleConnection;
  quotaSlot?: ReactNode;
}) {
  const needsReauth = connection.status === "needs_reauth";

  return (
    <ConnectorRow
      icon={UserRoundCheck}
      tone={needsReauth ? "amber" : "sky"}
      name={connection.googleAccountEmail}
      badges={
        <>
          <StatusPill tone={needsReauth ? "amber" : "emerald"} dot>
            {needsReauth ? "Needs reconnect" : "Connected"}
          </StatusPill>
          <GoogleServiceChips connection={connection} quotaSlot={quotaSlot} />
        </>
      }
      subtitle="Turning a service off stops this install using it. Remove the permission itself at myaccount.google.com."
      subtitleMono={false}
      warning={needsReauth ? connection.lastError : undefined}
      actions={
        <>
          {needsReauth ? (
            <PendingLink
              href="/api/integrations/google/connect"
              className={cn(
                buttonVariants({ variant: "outline", size: "sm" }),
                "gap-1.5 text-xs",
              )}
            >
              Reconnect
            </PendingLink>
          ) : null}
          <ConfirmDialog
            trigger={
              <Button
                variant="outline"
                size="icon"
                aria-label={`Disconnect ${connection.googleAccountEmail}`}
              >
                <Unplug className="size-3.5 text-destructive " />
              </Button>
            }
            title="Disconnect this Google account?"
            tone="destructive"
            confirmLabel="Disconnect"
            successMessage="Google account disconnected"
            action={() => disconnectGoogleConnection(connection.id)}
          />
        </>
      }
    />
  );
}
