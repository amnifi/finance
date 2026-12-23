"use client";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** Icon-only row action, labelled for screen readers and on hover. */
export function IconButton({
  label,
  destructive,
  ...props
}: React.ComponentProps<typeof Button> & {
  label: string;
  destructive?: boolean;
}) {
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label={label}
      title={label}
      className={cn(
        "text-muted-foreground",
        destructive && "hover:text-destructive",
      )}
      {...props}
    />
  );
}
