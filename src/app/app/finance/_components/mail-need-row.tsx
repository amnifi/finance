import type { LucideIcon } from "lucide-react";
import { IconTile } from "@/components/brand/primitives";

/** One thing on Mail's Overview that needs the owner, and what fixes it. */
export function NeedRow({
  tone,
  icon,
  text,
  detail,
  action,
}: {
  tone: "rose" | "amber" | "indigo";
  icon: LucideIcon;
  text: string;
  detail: string;
  action: React.ReactNode;
}) {
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
      <IconTile icon={icon} tone={tone} size="sm" />
      <div className="min-w-48 flex-1">
        <p className="text-sm font-medium break-words text-pretty">{text}</p>
        <p className="text-xs break-words text-muted-foreground text-pretty">
          {detail}
        </p>
      </div>
      {action}
    </li>
  );
}
