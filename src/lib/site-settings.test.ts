import { expect, it } from "vitest";
import {
  forgetEndpoint,
  policyRedirect,
  readSiteSettings,
} from "@/lib/site-settings";

it("nothing is added unless the install sets it", () => {
  expect(readSiteSettings({ TERMS_URL: "", ANALYTICS_SITE: "x" })).toEqual({
    termsUrl: null,
    privacyUrl: null,
    analytics: null,
  });
});

it("reads links and analytics from the environment", () => {
  expect(
    readSiteSettings({
      TERMS_URL: " https://a.example/terms ",
      PRIVACY_URL: "https://a.example/privacy",
      ANALYTICS_SRC: "https://b.example/s.js",
      ANALYTICS_SITE: "me",
    }),
  ).toEqual({
    termsUrl: "https://a.example/terms",
    privacyUrl: "https://a.example/privacy",
    analytics: {
      src: "https://b.example/s.js",
      site: "me",
      linksPeople: false,
    },
  });
});

it("only web addresses are used", () => {
  expect(
    readSiteSettings({
      TERMS_URL: "javascript:alert(1)",
      PRIVACY_URL: "/privacy",
      ANALYTICS_SRC: "data:text/javascript,1",
    }),
  ).toEqual({ termsUrl: null, privacyUrl: null, analytics: null });
});

it("/terms and /privacy go to the pages the install sets", () => {
  const set = readSiteSettings({ TERMS_URL: "https://a.example/terms" });
  expect(policyRedirect("/terms", set)).toBe("https://a.example/terms");
  expect(policyRedirect("/privacy", set)).toBe(null);
  expect(policyRedirect("/terms/more", set)).toBe(null);
});

it("links people only when their analytics can be deleted", () => {
  const env = {
    ANALYTICS_SRC: "https://b.example/s.js?v=1",
    ANALYTICS_SITE: "me",
  };
  const token = "t".repeat(32);
  expect(forgetEndpoint(env)).toEqual(null);
  expect(forgetEndpoint({ ...env, ANALYTICS_FORGET_TOKEN: "short" })).toEqual(
    null,
  );
  expect(
    forgetEndpoint({
      ...env,
      ANALYTICS_SITE: "",
      ANALYTICS_FORGET_TOKEN: token,
    }),
  ).toEqual(null);
  const on = { ...env, ANALYTICS_FORGET_TOKEN: token };
  expect(forgetEndpoint(on)).toEqual({
    url: "https://b.example/api/analytics/forget",
    site: "me",
    token,
  });
  expect(readSiteSettings(on).analytics?.linksPeople).toEqual(true);
});
