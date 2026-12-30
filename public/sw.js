// Keeps the kiosk page loadable when the iPad reloads without a connection.
// Punches themselves are queued by the page (IndexedDB), not here.
const CACHE = "kiosk-v1";

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(["/kiosk", "/clock.svg", "/logo.svg"])));
  self.skipWaiting();
});

self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))));
  self.clients.claim();
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== location.origin || url.pathname.startsWith("/api/")) return;

  // Built files never change once deployed (their names include a hash): cache first. The images too: change CACHE when one of them does.
  if (url.pathname.startsWith("/_next/static/") || url.pathname === "/clock.svg" || url.pathname === "/logo.svg") {
    e.respondWith(caches.match(req).then((hit) => hit || fetch(req).then((res) => {
      const copy = res.clone();
      if (res.ok) caches.open(CACHE).then((c) => c.put(req, copy));
      return res;
    })));
    return;
  }

  // The kiosk page: fresh when online, the saved copy when not.
  if (req.mode === "navigate" && url.pathname === "/kiosk") {
    e.respondWith(fetch(req).then((res) => {
      const copy = res.clone();
      if (res.ok) caches.open(CACHE).then((c) => c.put("/kiosk", copy));
      return res;
    }).catch(() => caches.match("/kiosk")));
  }
});
