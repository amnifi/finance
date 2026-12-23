/// <reference lib="esnext" />
/// <reference lib="webworker" />
import type { PrecacheEntry, SerwistGlobalConfig } from "serwist";
import {
  CacheFirst,
  ExpirationPlugin,
  NetworkOnly,
  Serwist,
  StaleWhileRevalidate,
} from "serwist";

declare global {
  interface WorkerGlobalScope extends SerwistGlobalConfig {
    __SW_MANIFEST: (PrecacheEntry | string)[] | undefined;
  }
}

declare const self: ServiceWorkerGlobalScope;

const serwist = new Serwist({
  precacheEntries: self.__SW_MANIFEST,
  skipWaiting: true,
  clientsClaim: true,
  navigationPreload: true,
  // Only static assets are ever cached. Anything that can carry a person's
  // data (pages, RSC payloads, /api) goes to the network every time, so a
  // signed-out or expired session on a shared device leaves nothing to read
  // from the cache. Requests no rule matches are left to the browser.
  runtimeCaching: [
    // Nothing under /api/ is cached: finance attachments, avatars and the
    // assistant's streamed replies. Listed first so the image rule below
    // can't take /api/avatars/<id>/<file>.png.
    {
      matcher: ({ sameOrigin, url: { pathname } }) =>
        sameOrigin && pathname.startsWith("/api/"),
      handler: new NetworkOnly(),
    },
    // Navigations and RSC payloads: network only. If the network is down the
    // `fallbacks` entry below shows the precached offline page.
    {
      matcher: ({ request, sameOrigin }) =>
        sameOrigin &&
        (request.mode === "navigate" ||
          request.destination === "document" ||
          request.headers.get("RSC") === "1"),
      handler: new NetworkOnly(),
    },
    // Hashed build output never changes under its URL.
    {
      matcher: ({ sameOrigin, url: { pathname } }) =>
        sameOrigin && pathname.startsWith("/_next/static/"),
      handler: new CacheFirst({
        cacheName: "next-static",
        plugins: [
          new ExpirationPlugin({
            maxEntries: 128,
            maxAgeSeconds: 7 * 24 * 60 * 60,
            maxAgeFrom: "last-used",
          }),
        ],
      }),
    },
    // Fonts, and the images and icons shipped in public/.
    {
      matcher: ({ sameOrigin, url: { pathname } }) =>
        sameOrigin &&
        (/\.(?:woff2?|ttf|otf|eot)$/i.test(pathname) ||
          pathname.startsWith("/icons/") ||
          /\.(?:png|jpe?g|gif|svg|ico|webp|avif)$/i.test(pathname)),
      handler: new StaleWhileRevalidate({
        cacheName: "static-assets",
        plugins: [
          new ExpirationPlugin({
            maxEntries: 64,
            maxAgeSeconds: 7 * 24 * 60 * 60,
            maxAgeFrom: "last-used",
          }),
        ],
      }),
    },
  ],
  fallbacks: {
    entries: [
      {
        url: "/~offline",
        matcher({ request }) {
          return request.destination === "document";
        },
      },
    ],
  },
});

// Earlier versions of this worker kept pages, RSC payloads and API responses
// in runtime caches. Drop every cache that isn't one of the static ones (or
// Serwist's own precache, which holds only the offline page).
const KEEP_CACHES = new Set(["next-static", "static-assets"]);
self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) =>
        Promise.all(
          names
            .filter((name) => !KEEP_CACHES.has(name) && !/precache/i.test(name))
            .map((name) => caches.delete(name)),
        ),
      ),
  );
});

serwist.addEventListeners();
