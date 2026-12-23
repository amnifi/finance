"use client";

import { Cloud, HardDrive, Paperclip } from "lucide-react";
import { useId, useState, useTransition } from "react";
import { PendingLink } from "@/components/app-shell/nav-progress";
import { IconTile, StatusPill } from "@/components/brand/primitives";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldLabel,
} from "@/components/ui/field";
import { InlineAlert } from "@/components/ui/inline-alert";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toast";
import {
  BILL_MAX_FILE_SIZE_MB_LIMIT,
  BILL_MAX_FILES_LIMIT,
  type BillUploadSettings,
} from "@/lib/settings/bill-uploads";
import { cn } from "@/lib/utils";
import { saveBillUploadSettings } from "../settings-actions";
import { SettingsCardHeader, SettingsFormFooter } from "./settings-card";

export type BillConnectorOption = {
  id: string;
  name: string;
  type: string;
  status: string | null;
};

const TYPE_LABEL: Record<string, string> = {
  google_drive: "Google Drive",
  s3: "S3",
};

export function BillUploadSettingsForm({
  settings,
  options,
}: {
  settings: BillUploadSettings;
  options: BillConnectorOption[];
}) {
  const id = useId();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [chosen, setChosen] = useState(
    () =>
      new Set(
        settings.connectorIds.filter((c) => options.some((o) => o.id === c)),
      ),
  );

  function toggleConnector(optionId: string, nextChecked: boolean) {
    setChosen((current) => {
      const next = new Set(current);
      if (nextChecked) next.add(optionId);
      else next.delete(optionId);
      return next;
    });
  }

  function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    setError(null);
    startTransition(async () => {
      const result = await saveBillUploadSettings(formData);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      toast.add({ type: "success", title: "Bill upload settings saved" });
    });
  }

  const destinationCount = chosen.size;

  return (
    <Card className="h-full">
      <SettingsCardHeader
        icon={Paperclip}
        tone="amber"
        title="Finance bills"
        description="Bills and receipts people attach to their transactions."
        status={
          <StatusPill tone={destinationCount > 0 ? "emerald" : "slate"} dot>
            {destinationCount > 0
              ? `${destinationCount} ${destinationCount === 1 ? "destination" : "destinations"}`
              : "Uploads off"}
          </StatusPill>
        }
      />

      <CardContent className="flex flex-1 flex-col">
        <form onSubmit={onSubmit} className="flex flex-1 flex-col gap-5">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field>
              <FieldLabel
                htmlFor={`${id}-files`}
                className="text-xs font-semibold"
              >
                Files per transaction
              </FieldLabel>
              <FieldContent>
                <Input
                  id={`${id}-files`}
                  name="maxFiles"
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={BILL_MAX_FILES_LIMIT}
                  defaultValue={settings.maxFiles}
                  required
                  className="h-11 sm:h-10"
                />
                <FieldDescription>
                  1 to {BILL_MAX_FILES_LIMIT} attachments.
                </FieldDescription>
              </FieldContent>
            </Field>

            <Field>
              <FieldLabel
                htmlFor={`${id}-size`}
                className="text-xs font-semibold"
              >
                Largest file (MB)
              </FieldLabel>
              <FieldContent>
                <Input
                  id={`${id}-size`}
                  name="maxFileSizeMb"
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={BILL_MAX_FILE_SIZE_MB_LIMIT}
                  defaultValue={settings.maxFileSizeMb}
                  required
                  className="h-11 sm:h-10"
                />
                <FieldDescription>
                  1 to {BILL_MAX_FILE_SIZE_MB_LIMIT}&nbsp;MB. Held in memory
                  while writing.
                </FieldDescription>
              </FieldContent>
            </Field>
          </div>

          <fieldset className="space-y-2.5">
            <div className="space-y-1">
              <legend className="text-xs font-semibold text-foreground">
                Store bills in
              </legend>
              <p className="text-xs text-pretty text-muted-foreground">
                Every bill is written to each destination you pick, so choosing
                two keeps a second copy. With none chosen, uploads are off.
              </p>
            </div>
            {options.length === 0 ? (
              <InlineAlert tone="info" title="No storage connectors yet">
                Connect Google Drive or add an S3 bucket on the{" "}
                <PendingLink
                  href="/app/admin/connectors"
                  className="font-semibold underline underline-offset-2 hover:text-foreground"
                >
                  Connectors
                </PendingLink>{" "}
                page first.
              </InlineAlert>
            ) : (
              <ul className="space-y-2">
                {options.map((option) => {
                  const checked = chosen.has(option.id);
                  const Icon = option.type === "s3" ? HardDrive : Cloud;
                  const needsReauth =
                    option.status && option.status !== "active";
                  return (
                    <li key={option.id}>
                      {/* biome-ignore lint/a11y/noLabelWithoutControl: the Checkbox renders the control. */}
                      <label
                        className={cn(
                          "flex min-h-13 cursor-pointer items-center gap-3 rounded-xl border px-3.5 py-2.5 transition-colors",
                          checked
                            ? "border-primary/45 bg-accent/55 dark:bg-accent/30"
                            : "border-border/80 bg-muted/25 hover:border-border hover:bg-muted/50 dark:bg-muted/15",
                        )}
                      >
                        <Checkbox
                          checked={checked}
                          onCheckedChange={(next) =>
                            toggleConnector(option.id, next === true)
                          }
                        />
                        {checked ? (
                          <input
                            type="hidden"
                            name="connectorIds"
                            value={option.id}
                          />
                        ) : null}
                        <IconTile
                          icon={Icon}
                          tone={checked ? "brand" : "slate"}
                          size="xs"
                        />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-medium text-foreground">
                            {option.name}
                          </span>
                          <span className="block text-xs text-muted-foreground">
                            {TYPE_LABEL[option.type] ?? option.type}
                          </span>
                        </span>
                        {needsReauth ? (
                          <StatusPill tone="amber" dot>
                            {option.status?.replace("_", " ")}
                          </StatusPill>
                        ) : null}
                      </label>
                    </li>
                  );
                })}
              </ul>
            )}
          </fieldset>

          <div className="mt-auto">
            <SettingsFormFooter
              error={error}
              hint="Changes take effect immediately in Finance."
            >
              <Button
                type="submit"
                size="sm"
                loading={pending}
                className="w-full text-xs sm:w-auto"
              >
                {pending ? "Saving…" : "Save bill settings"}
              </Button>
            </SettingsFormFooter>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
