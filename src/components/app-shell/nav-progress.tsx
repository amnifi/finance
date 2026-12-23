"use client";

import type { Route } from "next";
import NextLink, { useLinkStatus } from "next/link";
import { useRouter } from "next/navigation";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  useTransition,
} from "react";
import { cn } from "@/lib/utils";

type NavProgressContextValue = {
  pending: boolean;
  registerPending: (pending: boolean) => void;
  leaf: string | null;
  setLeaf: (label: string | null) => void;
};

const NavProgressContext = createContext<NavProgressContextValue | null>(null);

/**
 * Shell-wide navigation state: a pending counter (incremented by every
 * `PendingLink`/`useNavigate` in flight) that drives `NavProgressBar`, and a
 * breadcrumb "leaf" label that pages can override (e.g. a chat title)
 * via `BreadcrumbLeaf`.
 */
export function NavProgressProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const [pendingCount, setPendingCount] = useState(0);
  const [leaf, setLeaf] = useState<string | null>(null);

  const registerPending = useCallback((pending: boolean) => {
    setPendingCount((count) => Math.max(0, count + (pending ? 1 : -1)));
  }, []);

  const value = useMemo<NavProgressContextValue>(
    () => ({ pending: pendingCount > 0, registerPending, leaf, setLeaf }),
    [pendingCount, registerPending, leaf],
  );

  return (
    <NavProgressContext.Provider value={value}>
      {children}
    </NavProgressContext.Provider>
  );
}

function useNavProgress() {
  const ctx = useContext(NavProgressContext);
  if (!ctx) {
    throw new Error(
      "useNavProgress must be used within a NavProgressProvider.",
    );
  }
  return ctx;
}

/** Registers a dynamic breadcrumb leaf label (e.g. a chat title)
 * with the shell. Rendered by pages as `<BreadcrumbLeaf label={...}/>`. */
export function useShellBreadcrumbLeaf() {
  const { leaf, setLeaf } = useNavProgress();
  return { leaf, setLeaf };
}

/**
 * 2px progress strip under the top bar. Stays invisible for the first
 * ~120ms of a pending navigation (CSS `transition-delay`) so fast or
 * already-prefetched transitions never flash it. The indeterminate
 * animation is defined in `globals.css` and frozen under
 * `prefers-reduced-motion` by the global media query there.
 */
export function NavProgressBar() {
  const { pending } = useNavProgress();
  return (
    <div
      aria-hidden="true"
      className={cn(
        "relative h-0.5 w-full overflow-hidden bg-transparent transition-opacity duration-150",
        pending ? "opacity-100 delay-[120ms]" : "opacity-0 delay-0",
      )}
    >
      <div className="nav-progress-indicator absolute inset-y-0 w-1/3 bg-primary" />
    </div>
  );
}

function LinkStatusReporter() {
  const { pending } = useLinkStatus();
  const { registerPending } = useNavProgress();

  useEffect(() => {
    if (!pending) return;
    registerPending(true);
    return () => registerPending(false);
  }, [pending, registerPending]);

  return null;
}

/**
 * `next/link` wrapper that reports its pending state into the shared
 * `NavProgressProvider` counter. `prefetch={false}` by default — per the
 * Next 16 docs, `useLinkStatus` skips the pending phase entirely for an
 * already-prefetched route otherwise.
 */
export function PendingLink({
  children,
  prefetch = false,
  ...props
}: React.ComponentProps<typeof NextLink>) {
  return (
    <NextLink prefetch={prefetch} {...props}>
      {children}
      <LinkStatusReporter />
    </NextLink>
  );
}

/** Small dot that lights up while its enclosing `PendingLink` is pending —
 * e.g. next to a bottom-nav tab icon or a pagination link. Must be rendered
 * inside a `PendingLink`. */
export function PendingDot({ className }: { className?: string }) {
  const { pending } = useLinkStatus();
  return (
    <span
      aria-hidden="true"
      className={cn(
        "size-1 rounded-full bg-primary opacity-0 transition-opacity duration-150 data-pending:opacity-100",
        className,
      )}
      data-pending={pending || undefined}
    />
  );
}

/**
 * Imperative navigation (filters, dialogs, post-login redirect) that reports
 * pending state the same way `PendingLink` does, via `useTransition`.
 */
export function useNavigate() {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const { registerPending } = useNavProgress();

  useEffect(() => {
    if (!isPending) return;
    registerPending(true);
    return () => registerPending(false);
  }, [isPending, registerPending]);

  return useCallback(
    (href: Route | string, options?: { replace?: boolean }) => {
      startTransition(() => {
        if (options?.replace) {
          router.replace(href as Route);
        } else {
          router.push(href as Route);
        }
      });
    },
    [router],
  );
}
