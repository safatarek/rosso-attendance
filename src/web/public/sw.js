// Lets the home-screen app open without a connection. Never touches /api, so no
// attendance data is ever stored in the browser's cache.
const CACHE = "rosso-1";
self.addEventListener("install", (e) => e.waitUntil(caches.open(CACHE).then((c) => c.add("/")).then(() => self.skipWaiting())));
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin || url.pathname.startsWith("/api")) return;
  if (e.request.mode === "navigate") {
    e.respondWith(
      fetch(e.request)
        .then((r) => {
          const copy = r.clone();
          if (r.ok) caches.open(CACHE).then((c) => c.put("/", copy));
          return r;
        })
        .catch(() => caches.match("/")),
    );
  } else if (url.pathname.startsWith("/assets/")) {
    e.respondWith(
      caches.match(e.request).then((hit) => hit ?? fetch(e.request).then((r) => {
        const copy = r.clone();
        // A page in place of a script would break the app until the cache was cleared by hand.
        const isPage = (r.headers.get("content-type") ?? "").includes("text/html");
        if (r.ok && !isPage) caches.open(CACHE).then((c) => c.put(e.request, copy));
        return r;
      })),
    );
  }
});
