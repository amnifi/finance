import { SerwistProvider } from "@serwist/turbopack/react";
import type { Metadata, Viewport } from "next";
import Script from "next/script";
import "@/app/globals.css";
import { ThemeProvider } from "@/components/theme-provider";
import { Toaster } from "@/components/ui/toast";
import { fontVariables } from "@/lib/fonts";
import { cn } from "@/lib/utils";

export const metadata: Metadata = {
  title: {
    default: "Finance",
    template: "%s | Finance",
  },
  description:
    "Your banks, cards, bills and pay cycles, kept current from the alert emails your bank already sends.",
  applicationName: "Finance",
  appleWebApp: {
    capable: true,
    statusBarStyle: "default",
    title: "Finance",
  },
  formatDetection: {
    telephone: false,
  },
};

export const viewport: Viewport = {
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f6f7fb" },
    { media: "(prefers-color-scheme: dark)", color: "#0c0c14" },
  ],
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      suppressHydrationWarning
      className={cn("h-full antialiased font-sans", fontVariables)}
    >
      <body className="flex min-h-full flex-col bg-background text-foreground selection:bg-primary/20 selection:text-primary">
        {/* Off in dev, where a cached worker outlives the code it was built
            from. reloadOnOnline is off so regaining a connection never throws
            away a half-filled form; the offline page reloads itself. */}
        <SerwistProvider
          swUrl="/serwist/sw.js"
          disable={process.env.NODE_ENV === "development"}
          reloadOnOnline={false}
        >
          <ThemeProvider>
            {children}
            <Toaster />
          </ThemeProvider>
        </SerwistProvider>
        {/* Optional analytics, off unless the install sets a script. */}
        {process.env.NEXT_PUBLIC_ANALYTICS_SRC && (
          <Script
            src={process.env.NEXT_PUBLIC_ANALYTICS_SRC}
            data-site={process.env.NEXT_PUBLIC_ANALYTICS_SITE}
            strategy="afterInteractive"
          />
        )}
      </body>
    </html>
  );
}
