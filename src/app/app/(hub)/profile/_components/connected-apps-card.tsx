"use client";

import { formatDistanceToNow } from "date-fns";
import { PlugZap, Unplug } from "lucide-react";
import {
  type ConnectedApp,
  disconnectApp,
} from "@/app/app/(hub)/profile/connected-apps-actions";
import { IconTile } from "@/components/brand/primitives";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  Empty,
  EmptyDescription,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { scopeLabel } from "@/lib/oauth-scopes";

function ago(date: Date | null) {
  return date ? formatDistanceToNow(new Date(date), { addSuffix: true }) : null;
}

export function ConnectedAppsCard({ apps }: { apps: ConnectedApp[] }) {
  return (
    <Card>
      <CardHeader>
        <div className="flex min-w-0 items-start gap-3">
          <IconTile icon={PlugZap} tone="violet" />
          <div className="min-w-0 space-y-1">
            <CardTitle>Connected apps</CardTitle>
            <CardDescription>
              MCP clients you allowed to use Finance on your behalf.
            </CardDescription>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-2.5">
        {apps.length === 0 ? (
          <Empty className="rounded-xl border border-dashed border-border py-8">
            <EmptyMedia variant="icon">
              <PlugZap />
            </EmptyMedia>
            <EmptyTitle>No connected apps</EmptyTitle>
            <EmptyDescription>
              Apps appear here after you approve them on the consent screen.
            </EmptyDescription>
          </Empty>
        ) : (
          apps.map((app) => {
            const connected = ago(app.connectedAt);
            const lastToken = ago(app.lastTokenAt);
            return (
              <div
                key={app.clientId}
                className="flex flex-col gap-3 rounded-xl border border-border/80 bg-muted/30 p-3 transition-colors hover:border-border sm:flex-row sm:items-center sm:justify-between dark:bg-muted/20"
              >
                <div className="flex min-w-0 items-start gap-3">
                  {app.logoUri ? (
                    // biome-ignore lint/performance/noImgElement: arbitrary client-supplied host, not worth an images.remotePatterns entry
                    <img
                      src={app.logoUri}
                      alt=""
                      width={36}
                      height={36}
                      className="size-9 shrink-0 rounded-lg object-cover"
                    />
                  ) : (
                    <IconTile icon={PlugZap} tone="slate" size="sm" />
                  )}
                  <div className="min-w-0 space-y-0.5">
                    <p className="truncate text-xs font-semibold text-foreground">
                      {app.name}
                    </p>
                    <p
                      className="text-xs text-muted-foreground"
                      suppressHydrationWarning
                    >
                      {[
                        connected && `Connected ${connected}`,
                        lastToken && `last active ${lastToken}`,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                    {app.scopes.length ? (
                      <p className="text-xs text-muted-foreground">
                        {app.scopes.map(scopeLabel).join(", ")}
                      </p>
                    ) : null}
                  </div>
                </div>
                <ConfirmDialog
                  trigger={
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="w-full shrink-0 gap-1.5 text-xs text-muted-foreground hover:bg-destructive/10 hover:text-destructive sm:w-auto "
                    >
                      <Unplug className="size-3.5" />
                      Disconnect
                    </Button>
                  }
                  title={`Disconnect ${app.name}?`}
                  description="It loses access to your Finance data right away. You can approve it again later."
                  confirmLabel="Disconnect"
                  tone="destructive"
                  successMessage={`${app.name} disconnected.`}
                  action={() => disconnectApp(app.clientId)}
                />
              </div>
            );
          })
        )}
      </CardContent>
    </Card>
  );
}
