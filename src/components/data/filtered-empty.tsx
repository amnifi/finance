import type { LucideIcon } from "lucide-react";
import type { Route } from "next";
import { PendingLink } from "@/components/app-shell/nav-progress";
import { buttonVariants } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";

/**
 * List empty-state, built on `ui/empty.tsx`. Distinguishes a genuinely empty
 * list ("No users yet") from a filtered one with no matches ("No users match
 * these filters" + a Clear-filters link).
 */
export function FilteredEmpty({
  icon: Icon,
  itemLabel,
  hasFilters,
  clearHref,
  emptyDescription,
}: {
  icon: LucideIcon;
  /** Plural noun used in the generated copy, e.g. "users". */
  itemLabel: string;
  hasFilters: boolean;
  clearHref: Route | string;
  emptyDescription: string;
}) {
  return (
    <Empty className="rounded-2xl border border-dashed border-border">
      <EmptyMedia variant="icon" className="size-14 rounded-2xl">
        <Icon className="size-6" />
      </EmptyMedia>
      <EmptyTitle className="text-base">
        {hasFilters
          ? `No ${itemLabel} match these filters`
          : `No ${itemLabel} yet`}
      </EmptyTitle>
      <EmptyDescription className="max-w-md text-sm/relaxed">
        {hasFilters
          ? "Try a different status or server, or clear the filters to see everything."
          : emptyDescription}
      </EmptyDescription>
      {hasFilters ? (
        <EmptyContent>
          <PendingLink
            href={clearHref as Route}
            className={buttonVariants({ variant: "outline", size: "sm" })}
          >
            Clear filters
          </PendingLink>
        </EmptyContent>
      ) : null}
    </Empty>
  );
}
