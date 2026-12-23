"use client";

import { fontVariables } from "@/lib/fonts";

/**
 * Handles errors thrown by the root layout itself. Must define its own
 * `<html>`/`<body>` (Next 16 docs: it replaces the root layout when active,
 * so it does not inherit `globals.css`, `ThemeProvider`, or fonts from it —
 * this is the one exception to "only one `<html>` in `src/app`").
 */
export default function GlobalError({
  retry,
}: {
  error: Error & { digest?: string };
  retry: () => void;
}) {
  return (
    <html lang="en" className={fontVariables} style={{ colorScheme: "dark" }}>
      <body
        style={{
          display: "flex",
          minHeight: "100svh",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          gap: "1rem",
          padding: "1.5rem",
          textAlign: "center",
          fontFamily: "sans-serif",
          background: "#0c0c14",
          color: "#eef0f8",
        }}
      >
        {/* display: contents keeps the body's centred flex layout. */}
        <main style={{ display: "contents" }}>
          <h1 style={{ fontSize: "1.25rem", fontWeight: 600 }}>
            Something went wrong
          </h1>
          <p
            style={{
              fontSize: "0.875rem",
              color: "#9097ad",
              maxWidth: "28rem",
            }}
          >
            An unexpected error stopped the app from loading. Try again, or
            reload the page.
          </p>
          <style>{`.ge-retry:hover{filter:brightness(1.1)}.ge-retry:focus-visible{outline:2px solid #eef0f8;outline-offset:2px}`}</style>
          <button
            type="button"
            className="ge-retry"
            onClick={() => retry()}
            style={{
              borderRadius: "0.5rem",
              border: "1px solid #252a3b",
              background: "#7c6cff",
              color: "#ffffff",
              padding: "0.5rem 1rem",
              fontSize: "0.875rem",
              fontWeight: 600,
              cursor: "pointer",
            }}
          >
            Try again
          </button>
        </main>
      </body>
    </html>
  );
}
