"use client";

import { MoreHorizontal } from "lucide-react";
import { usePathname } from "next/navigation";
import { useSidebar } from "@/components/ui/sidebar";
import { cn } from "@/lib/utils";
import { bottomNavItemsFor, type NavScope } from "./nav-config";
import { PendingDot, PendingLink } from "./nav-progress";

/** Fixed bottom tab bar for phones and small tablets: the scope's tabs from
 * `bottomNavItemsFor`, and a More tab that opens the sidebar sheet. */
export function BottomNav({ scope = "hub" }: { scope?: NavScope }) {
  const pathname = usePathname();
  const { setOpenMobile } = useSidebar();
  const items = bottomNavItemsFor(scope);

  return (
    <nav
      aria-label="Quick navigation"
      className="pb-safe fixed inset-x-0 bottom-0 z-40 bg-card shadow-[0_-2px_12px_-2px_rgb(20_33_61/0.08)] md:hidden dark:shadow-[0_-1px_0_0_var(--border)]"
    >
      <ul
        className="mx-auto grid max-w-md px-2 pt-1.5 pb-1.5"
        style={{
          gridTemplateColumns: `repeat(${items.length + 1}, minmax(0, 1fr))`,
        }}
      >
        {items.map((item) => {
          const active = item.match(pathname);
          return (
            <li key={item.href}>
              <PendingLink
                href={item.href}
                aria-current={active ? "page" : undefined}
                className="group relative flex min-h-14 flex-col items-center justify-center gap-1 rounded-2xl text-xs font-semibold outline-none focus-visible:ring-3 focus-visible:ring-ring/40"
              >
                <span
                  className={cn(
                    "flex h-8 w-14 items-center justify-center rounded-full transition-colors",
                    active
                      ? "bg-accent text-accent-foreground"
                      : "text-muted-foreground group-hover:bg-muted group-hover:text-foreground",
                  )}
                >
                  <item.icon className="size-[18px]" />
                </span>
                <span
                  className={
                    active ? "text-foreground" : "text-muted-foreground"
                  }
                >
                  {item.label}
                </span>
                <PendingDot className="absolute top-1 right-1/2 translate-x-4" />
              </PendingLink>
            </li>
          );
        })}
        <li>
          <button
            type="button"
            onClick={() => setOpenMobile(true)}
            className="group flex min-h-14 w-full flex-col items-center justify-center gap-1 rounded-2xl text-xs font-semibold text-muted-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/40"
          >
            <span className="flex h-8 w-14 items-center justify-center rounded-full transition-colors group-hover:bg-muted group-hover:text-foreground">
              <MoreHorizontal className="size-[18px]" />
            </span>
            More
          </button>
        </li>
      </ul>
    </nav>
  );
}
