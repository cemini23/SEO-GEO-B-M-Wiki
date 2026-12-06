// Service worker for the /mfg study app.
// Static icons and the manifest are cache-first. Live data and every API call
// go to the network and are never stored, so a deploy or a lock cannot be
// masked by a stale cache. Admin routes are not intercepted at all.
const SHELL_CACHE = "mfg-shell-v1";
const SHELL_URLS = [
  "/mfg-icon.svg",
  "/mfg-icon-180.png",
  "/mfg-icon-192.png",
  "/mfg-icon-512.png",
  "/mfg-manifest.json",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE)
      .then((cache) => cache.addAll(SHELL_URLS))
      .catch(() => null)
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== SHELL_CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }
  if (url.origin !== self.location.origin) return;

  // Never intercept admin pages, auth, or any API response.
  if (url.pathname === "/mfg/admin" || url.pathname.startsWith("/mfg/api/") || url.pathname.startsWith("/mfg/login") || url.pathname === "/mfg/logout") {
    return;
  }

  // Network-first for live data, with no cache fallback.
  if (url.pathname === "/mfg/data.json" || url.pathname === "/mfg" || url.pathname === "/mfg/") {
    event.respondWith(fetch(request));
    return;
  }

  // Cache-first for the public static shell.
  if (SHELL_URLS.includes(url.pathname) || url.pathname.startsWith("/mfg-icon")) {
    event.respondWith(
      caches.open(SHELL_CACHE).then((cache) =>
        cache.match(request).then((hit) => {
          if (hit) return hit;
          return fetch(request).then((response) => {
            if (response && response.ok) cache.put(request, response.clone());
            return response;
          });
        })
      )
    );
  }
});
