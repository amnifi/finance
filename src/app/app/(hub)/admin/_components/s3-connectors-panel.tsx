"use client";

import {
  CloudCog,
  Database,
  LoaderCircle,
  PlugZap,
  Trash2,
} from "lucide-react";
import { useState, useTransition } from "react";
import {
  EmptyState,
  IconTile,
  StatusPill,
} from "@/components/brand/primitives";
import { ConnectorRow } from "@/components/data/connector-row";
import { PanelHeader } from "@/components/data/panel-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { InlineAlert } from "@/components/ui/inline-alert";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { Connector, S3ConnectorConfig } from "@/lib/db/schema/connectors";
import {
  createS3Connector,
  deleteGlobalConnector,
  testS3ConnectionAction,
} from "../connector-actions";

export function S3ConnectorsPanel({ connectors }: { connectors: Connector[] }) {
  return (
    <Card>
      <PanelHeader
        icon={CloudCog}
        tone="violet"
        title="S3-compatible storage"
        count={connectors.length}
        description="Backblaze B2, Cloudflare R2, MinIO, or AWS — any bucket bills can be saved to."
        action={<AddS3ConnectorDialog />}
      />

      <CardContent>
        {connectors.length === 0 ? (
          <EmptyState
            icon={Database}
            tone="violet"
            title="No S3 connector yet"
            description="Add a bucket to store bills in, on any S3-compatible provider."
            className="py-8 sm:py-10"
          />
        ) : (
          <ul className="space-y-2">
            {connectors.map((connector) => {
              const config = connector.config as S3ConnectorConfig;
              return (
                <ConnectorRow
                  key={connector.id}
                  icon={Database}
                  tone="violet"
                  name={connector.name}
                  subtitle={`${config.bucket}${config.prefix ? `/${config.prefix}` : ""} · ${config.region}${config.endpoint ? ` · ${config.endpoint}` : ""}`}
                  actions={
                    <ConfirmDialog
                      trigger={
                        <Button
                          variant="outline"
                          size="icon"
                          aria-label={`Delete connector ${connector.name}`}
                        >
                          <Trash2 className="size-3.5 text-destructive " />
                        </Button>
                      }
                      title="Delete this connector?"
                      tone="destructive"
                      confirmLabel="Delete"
                      successMessage="Connector deleted"
                      action={() => deleteGlobalConnector(connector.id)}
                    />
                  }
                />
              );
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function AddS3ConnectorDialog() {
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [testing, startTesting] = useTransition();
  const [testResult, setTestResult] = useState<
    { ok: true } | { ok: false; error: string } | null
  >(null);

  function testConnection(formData: FormData) {
    setTestResult(null);
    startTesting(async () => {
      const result = await testS3ConnectionAction(formData);
      setTestResult(
        result.ok ? { ok: true } : { ok: false, error: result.error },
      );
    });
  }

  function onSubmit(formData: FormData) {
    setError(null);
    startTransition(async () => {
      const result = await createS3Connector(formData);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setOpen(false);
      setTestResult(null);
    });
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) {
          setError(null);
          setTestResult(null);
        }
      }}
    >
      <DialogTrigger
        render={
          <Button variant="outline" size="sm" className="gap-1.5 text-xs" />
        }
      >
        <Database className="size-4" />
        Add connector
      </DialogTrigger>
      <DialogContent className="sm:max-w-lg">
        <form
          // onSubmit, not action: a form action resets every uncontrolled
          // field when it settles, so a failed save would wipe the inputs.
          onSubmit={(event) => {
            event.preventDefault();
            onSubmit(new FormData(event.currentTarget));
          }}
          className="grid gap-5"
        >
          <div className="flex items-start gap-3 pr-8">
            <IconTile icon={CloudCog} tone="violet" variant="solid" size="md" />
            <DialogHeader className="min-w-0 flex-1 pt-0.5">
              <DialogTitle>Add an S3-compatible connector</DialogTitle>
              <DialogDescription>
                AWS, Backblaze B2, Cloudflare R2 or MinIO. The access key and
                secret are encrypted at rest and never leave the server.
              </DialogDescription>
            </DialogHeader>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-2 sm:col-span-2">
              <Label htmlFor="s3-name" className="text-xs font-semibold">
                Name
              </Label>
              <Input
                id="s3-name"
                name="name"
                placeholder="Backblaze B2"
                maxLength={80}
                autoComplete="off"
                required
                className="h-11 sm:h-10"
              />
            </div>

            <div className="space-y-2 sm:col-span-2">
              <Label htmlFor="s3-endpoint" className="text-xs font-semibold">
                Endpoint{" "}
                <span className="text-muted-foreground">
                  (optional — leave blank for AWS)
                </span>
              </Label>
              <Input
                id="s3-endpoint"
                name="endpoint"
                type="url"
                inputMode="url"
                autoComplete="off"
                spellCheck={false}
                placeholder="https://s3.us-west-002.backblazeb2.com"
                className="h-11 font-mono text-xs sm:h-10"
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="s3-region" className="text-xs font-semibold">
                Region
              </Label>
              <Input
                id="s3-region"
                name="region"
                autoComplete="off"
                spellCheck={false}
                placeholder="us-west-002"
                required
                className="h-11 font-mono text-xs sm:h-10"
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="s3-bucket" className="text-xs font-semibold">
                Bucket
              </Label>
              <Input
                id="s3-bucket"
                name="bucket"
                autoComplete="off"
                spellCheck={false}
                placeholder="finance-bills"
                required
                className="h-11 font-mono text-xs sm:h-10"
              />
            </div>

            <div className="space-y-2 sm:col-span-2">
              <Label htmlFor="s3-prefix" className="text-xs font-semibold">
                Prefix <span className="text-muted-foreground">(optional)</span>
              </Label>
              <Input
                id="s3-prefix"
                name="prefix"
                autoComplete="off"
                spellCheck={false}
                placeholder="finance"
                className="h-11 font-mono text-xs sm:h-10"
              />
            </div>

            <div className="space-y-2 sm:col-span-2">
              <Label htmlFor="s3-access-key" className="text-xs font-semibold">
                Access key ID
              </Label>
              <Input
                id="s3-access-key"
                name="accessKeyId"
                autoComplete="off"
                spellCheck={false}
                required
                className="h-11 font-mono text-xs sm:h-10"
              />
            </div>

            <div className="space-y-2 sm:col-span-2">
              <Label htmlFor="s3-secret-key" className="text-xs font-semibold">
                Secret access key
              </Label>
              <Input
                id="s3-secret-key"
                name="secretAccessKey"
                type="password"
                autoComplete="off"
                spellCheck={false}
                required
                className="h-11 font-mono text-xs sm:h-10"
              />
            </div>
          </div>

          <div className="space-y-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={testing}
              onClick={(event) => {
                const form = event.currentTarget.closest("form");
                if (form) testConnection(new FormData(form));
              }}
              className="gap-1.5 text-xs"
            >
              {testing ? (
                <LoaderCircle className="size-3.5 animate-spin" />
              ) : (
                <PlugZap className="size-3.5" />
              )}
              Test connection
            </Button>

            <div aria-live="polite">
              {testResult ? (
                <StatusPill
                  tone={testResult.ok ? "emerald" : "rose"}
                  className={
                    testResult.ok
                      ? undefined
                      : "h-auto min-h-6 max-w-full whitespace-normal break-words py-1 text-left"
                  }
                >
                  {testResult.ok ? "Connection succeeded" : testResult.error}
                </StatusPill>
              ) : null}
            </div>
          </div>

          {error ? <InlineAlert tone="error">{error}</InlineAlert> : null}

          <DialogFooter>
            <Button
              type="submit"
              size="sm"
              disabled={pending}
              className="w-full gap-1.5 text-xs sm:w-auto"
            >
              {pending ? (
                <LoaderCircle className="size-3.5 animate-spin" />
              ) : null}
              {pending ? "Adding…" : "Add connector"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
