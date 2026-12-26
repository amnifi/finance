import { ChevronRight, type LucideIcon } from "lucide-react";
import Link from "next/link";
import { IconTile } from "@/components/brand/primitives";

const ROW =
  "flex min-w-0 items-center gap-2.5 px-3 py-3.5 md:gap-3.5 md:px-4 md:py-4";

type NeedRowProps = {
  tone: "rose" | "amber" | "indigo" | "emerald" | "slate";
  icon: LucideIcon;
  text: string;
  detail: React.ReactNode;
} & (
  | { href: React.ComponentProps<typeof Link>["href"]; action: string }
  | { href?: never; action?: React.ReactNode }
);

/** A summary row with either a full-row link or independent action controls. */
export function NeedRow({
  tone,
  icon,
  text,
  detail,
  action,
  href,
}: NeedRowProps) {
  const summary = (
    <>
      <IconTile icon={icon} tone={tone} className="md:size-10" />
      <div className="min-w-0 flex-1 space-y-0.5">
        <p className="text-sm font-semibold wrap-anywhere">{text}</p>
        <p className="text-xs wrap-anywhere text-muted-foreground">{detail}</p>
      </div>
    </>
  );

  return (
    <li>
      {href ? (
        <Link
          href={href}
          className={`${ROW} min-h-11 rounded-xl transition-colors hover:bg-accent/70 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring`}
        >
          {summary}
          <span className="flex shrink-0 items-center gap-1 text-xs font-semibold text-accent-foreground">
            <span className="sr-only md:not-sr-only">{action}</span>
            <ChevronRight aria-hidden="true" className="size-4" />
          </span>
        </Link>
      ) : (
        <div className="flex flex-col md:flex-row md:items-center md:gap-3.5 md:px-4">
          <div className={`${ROW} flex-1 md:px-0`}>{summary}</div>
          {action ? (
            <div className="mx-3 -mt-2 mb-2 pl-[2.875rem] md:m-0 md:pl-0">
              {action}
            </div>
          ) : null}
        </div>
      )}
    </li>
  );
}
