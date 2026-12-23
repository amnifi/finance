import type { MetadataRoute } from "next";

// Only the sign-in pages are public; everything behind them is a person's
// own data.
export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: "*",
      allow: "/",
      disallow: ["/app", "/api/", "/consent", "/reset-password"],
    },
  };
}
