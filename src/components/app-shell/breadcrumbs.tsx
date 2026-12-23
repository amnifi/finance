"use client";

import type { Route } from "next";
import { usePathname } from "next/navigation";
import { Fragment, useEffect } from "react";
import {
  Breadcrumb,
  BreadcrumbEllipsis,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";
import { navItems } from "./nav-config";
import { PendingLink, useShellBreadcrumbLeaf } from "./nav-progress";

type Crumb = { label: string; href: string };

function humanize(segment: string) {
  return segment.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

/** Pure breadcrumb derivation from a pathname + optional dynamic leaf label —
 * exported for unit testing in isolation from `usePathname()`/shell context. */
export function crumbsForPathname(
  pathname: string,
  leaf: string | null,
): Crumb[] {
  // No launcher crumb: Finance is the only app, and `/app` only redirects.
  const segments = pathname.split("/").filter(Boolean);
  const crumbs: Crumb[] = [];

  let href = "";
  for (let i = 0; i < segments.length; i++) {
    href += `/${segments[i]}`;
    if (href === "/app") continue;

    const navMatch = navItems.find((item) => item.href === href);
    if (navMatch) {
      crumbs.push({ label: navMatch.label, href });
      continue;
    }

    // Dynamic segment (e.g. a chat id) or a route-grouping folder with no
    // page/nav entry of its own. Only the *last* segment of the path gets a
    // crumb for these — an intermediate one would otherwise duplicate its
    // parent's label.
    const isLast = i === segments.length - 1;
    if (!isLast) continue;
    crumbs.push({ label: leaf ?? humanize(segments[i]), href });
  }

  return crumbs;
}

/** Derives breadcrumbs from the current pathname + `nav-config`, with an
 * optional dynamic leaf label set by the page via `BreadcrumbLeaf`. Below
 * `sm`, everything but the last two crumbs collapses into an ellipsis. */
export function Breadcrumbs() {
  const pathname = usePathname();
  const { leaf } = useShellBreadcrumbLeaf();
  const crumbs = crumbsForPathname(pathname, leaf);
  const hiddenCount = Math.max(0, crumbs.length - 2);

  return (
    <Breadcrumb className="min-w-0">
      <BreadcrumbList className="flex-nowrap">
        {crumbs.map((crumb, index) => {
          const isLast = index === crumbs.length - 1;
          const hiddenOnMobile = index < hiddenCount;

          return (
            <Fragment key={crumb.href}>
              {index > 0 ? (
                <BreadcrumbSeparator
                  className={hiddenOnMobile ? "hidden sm:flex" : undefined}
                />
              ) : null}
              {hiddenCount > 0 && index === hiddenCount ? (
                <>
                  <BreadcrumbItem className="sm:hidden">
                    <BreadcrumbEllipsis />
                  </BreadcrumbItem>
                  <BreadcrumbSeparator className="sm:hidden" />
                </>
              ) : null}
              <BreadcrumbItem
                className={hiddenOnMobile ? "hidden sm:inline-flex" : undefined}
              >
                {isLast ? (
                  <BreadcrumbPage className="max-w-[9rem] truncate sm:max-w-xs">
                    {crumb.label}
                  </BreadcrumbPage>
                ) : (
                  <BreadcrumbLink
                    render={<PendingLink href={crumb.href as Route} />}
                    className="max-w-[7rem] truncate sm:max-w-none"
                  >
                    {crumb.label}
                  </BreadcrumbLink>
                )}
              </BreadcrumbItem>
            </Fragment>
          );
        })}
      </BreadcrumbList>
    </Breadcrumb>
  );
}

/** Registers a dynamic breadcrumb leaf label (e.g. a chat title)
 * with the shell for as long as it's mounted. Renders nothing. */
export function BreadcrumbLeaf({ label }: { label: string }) {
  const { setLeaf } = useShellBreadcrumbLeaf();

  useEffect(() => {
    setLeaf(label);
    return () => setLeaf(null);
  }, [label, setLeaf]);

  return null;
}
