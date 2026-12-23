"use client";

import { useTheme } from "next-themes";
import {
  type Ref,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import { InlineAlert } from "@/components/ui/inline-alert";

type TurnstileApi = {
  render(container: HTMLElement, options: Record<string, unknown>): string;
  reset(widgetId: string): void;
  remove(widgetId: string): void;
};

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

const SCRIPT_SRC =
  "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

let loading: Promise<void> | null = null;

/** Loads Cloudflare's script once per page, however many widgets mount. */
function loadTurnstile(): Promise<void> {
  if (window.turnstile) return Promise.resolve();
  loading ??= new Promise<void>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = SCRIPT_SRC;
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => {
      script.remove();
      loading = null;
      reject(new Error("Turnstile failed to load"));
    };
    document.head.appendChild(script);
  });
  return loading;
}

export type TurnstileHandle = {
  /** Fetch a fresh token: each one is accepted by the server only once. */
  reset(): void;
};

/**
 * A Cloudflare Turnstile challenge. Reports its token through `onToken`, and
 * `null` whenever there is no usable one (loading, expired, failed, reset).
 * The token goes to Better Auth in the `x-captcha-response` header.
 */
export function Turnstile({
  siteKey,
  action,
  onToken,
  ref,
}: {
  siteKey: string;
  action?: string;
  onToken: (token: string | null) => void;
  ref?: Ref<TurnstileHandle>;
}) {
  const container = useRef<HTMLDivElement>(null);
  const widgetId = useRef<string | null>(null);
  const onTokenRef = useRef(onToken);
  const [failed, setFailed] = useState(false);
  const { resolvedTheme } = useTheme();
  // Follow the app's theme toggle, not the system preference "auto" reads.
  const theme = resolvedTheme === "dark" ? "dark" : "light";

  useEffect(() => {
    onTokenRef.current = onToken;
  });

  useImperativeHandle(
    ref,
    () => ({
      reset() {
        onTokenRef.current(null);
        if (widgetId.current && window.turnstile) {
          window.turnstile.reset(widgetId.current);
        }
      },
    }),
    [],
  );

  useEffect(() => {
    let cancelled = false;
    setFailed(false);

    loadTurnstile().then(
      () => {
        if (cancelled || !container.current || !window.turnstile) return;
        widgetId.current = window.turnstile.render(container.current, {
          sitekey: siteKey,
          action,
          theme,
          size: "flexible",
          callback: (token: string) => onTokenRef.current(token),
          "expired-callback": () => onTokenRef.current(null),
          "timeout-callback": () => onTokenRef.current(null),
          "error-callback": () => {
            onTokenRef.current(null);
          },
        });
      },
      () => {
        if (!cancelled) setFailed(true);
      },
    );

    return () => {
      cancelled = true;
      if (widgetId.current) window.turnstile?.remove(widgetId.current);
      widgetId.current = null;
      onTokenRef.current(null);
    };
  }, [siteKey, action, theme]);

  if (failed) {
    return (
      <InlineAlert tone="error">
        The security check couldn’t load. Check your connection or any content
        blocker, then reload the page.
      </InlineAlert>
    );
  }

  // 65px is the widget's own height, reserved so the form doesn't jump.
  return <div ref={container} className="min-h-[65px] w-full" />;
}
