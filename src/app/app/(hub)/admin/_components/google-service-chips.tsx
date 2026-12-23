"use client";

import { Check, Plus, ShieldAlert } from "lucide-react";
import type { ReactNode } from "react";
import { useId, useTransition } from "react";
import { PendingLink } from "@/components/app-shell/nav-progress";
import { tonePill } from "@/components/brand/tone";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { toast } from "@/components/ui/toast";
import type { GoogleConnection } from "@/lib/db/schema/google";
import {
  GOOGLE_SERVICE_IDS,
  GOOGLE_SERVICES,
  type GoogleService,
  type GoogleServiceTier,
  isServiceGranted,
} from "@/lib/google/services";
import { cn } from "@/lib/utils";
import { setGoogleServiceEnabled } from "../google-actions";

/**
 * The services one connected Google account is used for, as a row of chips
 * on that account's row — the whole Google integration stays on the
 * connectors page rather than splitting into a second screen.
 *
 * A chip is in one of three states, and each has a different mechanism
 * behind it:
 *
 * - **On** — enabled and granted. Turning it off is a server action.
 * - **Off** — granted but not in use. Turning it back on is a server action
 *   too: the scope is already there, so no consent screen is needed.
 * - **Not granted** — a link into `/connect?services=<id>`, because only
 *   Google can widen a grant.
 *
 * Turning a chip off never narrows the grant; Google has no per-scope
 * revoke. The footnote under the row says where the grant itself is removed.
 */

/** 44px tall on touch, tightened to a pill on pointer devices. */
const CHIP_BASE =
  "inline-flex min-h-11 items-center gap-1.5 rounded-full border px-3 text-xs font-semibold transition-colors sm:min-h-8";

const TIER_NOTE: Record<GoogleServiceTier, string | null> = {
  "non-sensitive": null,
  sensitive: "Sensitive scope — needs Google OAuth verification in production.",
  restricted:
    "Restricted scope — needs OAuth verification plus an annual CASA security assessment. Until that clears, the OAuth client stays in Testing and refresh tokens expire after 7 days.",
};

export function GoogleServiceChips({
  connection,
  quotaSlot,
}: {
  connection: GoogleConnection;
  /** Rendered inside the Drive chip when Drive is on. */
  quotaSlot?: ReactNode;
}) {
  const enabled = new Set(connection.servicesEnabled);

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {GOOGLE_SERVICE_IDS.map((service) => (
        <ServiceChip
          key={service}
          connection={connection}
          service={service}
          enabled={enabled.has(service)}
          granted={isServiceGranted(connection.scope, service)}
          quotaSlot={service === "drive" ? quotaSlot : undefined}
        />
      ))}
    </div>
  );
}

function ServiceChip({
  connection,
  service,
  enabled,
  granted,
  quotaSlot,
}: {
  connection: GoogleConnection;
  service: GoogleService;
  enabled: boolean;
  granted: boolean;
  quotaSlot?: ReactNode;
}) {
  const [pending, startTransition] = useTransition();
  const descId = useId();
  const definition = GOOGLE_SERVICES[service];
  const tierNote = TIER_NOTE[definition.tier];

  function toggle(next: boolean) {
    startTransition(async () => {
      const result = await setGoogleServiceEnabled(
        connection.id,
        service,
        next,
      );
      if (result.ok) {
        toast.add({
          type: "success",
          title: `${definition.label} ${next ? "enabled" : "disabled"}.`,
        });
      } else {
        toast.add({ type: "error", title: result.error });
      }
    });
  }

  // Nothing granted yet: only Google can widen the grant, so this is a link
  // into the consent flow rather than an action.
  if (!granted) {
    const note = [definition.description, tierNote].filter(Boolean).join(" ");
    return (
      <>
        <PendingLink
          aria-describedby={descId}
          href={`/api/integrations/google/connect?services=${service}`}
          title={note}
          className={cn(
            CHIP_BASE,
            "border-dashed border-border text-muted-foreground hover:bg-muted",
          )}
        >
          <Plus className="size-3.5" />
          {definition.label}
          {definition.tier === "restricted" ? (
            <ShieldAlert className="size-3.5 text-warning " />
          ) : null}
        </PendingLink>
        <span id={descId} className="sr-only">
          {note}
        </span>
      </>
    );
  }

  if (!enabled) {
    const note = `${definition.description} Already authorized — enabling does not need Google again.`;
    return (
      <>
        <button
          type="button"
          disabled={pending}
          aria-pressed={false}
          aria-describedby={descId}
          onClick={() => toggle(true)}
          title={note}
          className={cn(
            CHIP_BASE,
            "border-border text-muted-foreground hover:bg-muted disabled:opacity-60",
          )}
        >
          <Plus className="size-3.5" />
          {definition.label}
        </button>
        <span id={descId} className="sr-only">
          {note}
        </span>
      </>
    );
  }

  const onNote = `${definition.label} is on. ${definition.description}`;
  const chip = (
    <button
      type="button"
      disabled={pending}
      aria-pressed={service === "drive" ? undefined : true}
      aria-describedby={descId}
      title={onNote}
      onClick={service === "drive" ? undefined : () => toggle(false)}
      className={cn(
        CHIP_BASE,
        tonePill.emerald,
        "hover:opacity-80 disabled:opacity-60",
      )}
    >
      <Check className="size-3.5" />
      {definition.label}
      {quotaSlot ? (
        <span className="font-normal opacity-80">{quotaSlot}</span>
      ) : null}
    </button>
  );

  // Drive is the one service with something attached to it — the connector
  // row bill uploads are written through — so switching it off is a
  // confirm, not a toggle.
  if (service === "drive") {
    return (
      <>
        <ConfirmDialog
          trigger={chip}
          title="Turn off Drive for this account?"
          description="The Google Drive connector is removed, so bills can no longer be saved to it. Files already saved stay in the account's Drive folder, and the Drive permission itself stays granted until it is removed at myaccount.google.com."
          tone="destructive"
          confirmLabel="Turn off Drive"
          successMessage="Drive disabled"
          action={() => setGoogleServiceEnabled(connection.id, "drive", false)}
        />
        <span id={descId} className="sr-only">
          {onNote}
        </span>
      </>
    );
  }

  return (
    <>
      {chip}
      <span id={descId} className="sr-only">
        {onNote}
      </span>
    </>
  );
}
