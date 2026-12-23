"use client";

import type { Route } from "next";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";

const BOOKS = [
  { label: "My Finance", href: "/app/finance" as Route, family: false },
  { label: "Family", href: "/app/finance/family" as Route, family: true },
] as const;

/**
 * Moves between the person's own Finance and the family's book. It is
 * navigation only: each page reads for the signed-in person and every action
 * and tool names its own target, so nothing here chooses whose data is
 * touched. Two large segments so it is easy to hit with a thumb; the link to
 * the other book is a real link, so it works before the page is interactive.
 */
export function BookSwitcher() {
  const pathname = usePathname();
  const inFamily = pathname.startsWith("/app/finance/family");
  return (
    <nav aria-label="Finance book" className="mb-4 sm:mb-6">
      <div className="grid max-w-sm grid-cols-2 gap-1 rounded-xl bg-muted p-1">
        {BOOKS.map((book) => {
          const active = book.family === inFamily;
          return (
            <Link
              key={book.label}
              href={book.href}
              aria-current={active ? "page" : undefined}
              className={cn(
                "flex min-h-11 items-center justify-center rounded-lg px-3 text-sm font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
                active
                  ? "bg-background text-foreground shadow-soft"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {book.label}
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
