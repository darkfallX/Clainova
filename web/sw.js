// Clainova's service worker: makes the app installable and opens its shell
// without a connection. It never stores API answers, so balances, invitations
// and keys are never cached here. Pages and code come from the network first;
// only build-hashed code files, which never change, are served from the cache.
const CACHE = "clainova-shell-v1";
const SHELL = ["/", "/styles.css", "/app.js", "/outfit.woff2", "/pocket-fold.webp", "/icon-192.png"];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});
self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== location.origin || url.pathname.startsWith("/api/")) return;
  const hashed = /^\/(wallet|chunk|proof|mobile|assistant|lib)-[A-Z0-9]{8}\.js$/.test(url.pathname);
  if (hashed) {
    event.respondWith(
      caches.match(request).then(
        (hit) =>
          hit ||
          fetch(request).then((response) => {
            if (response.ok) caches.open(CACHE).then((cache) => cache.put(request, response.clone()));
            return response;
          }),
      ),
    );
    return;
  }
  // Every page is the same shell; an invitation's path is never stored.
  const key = request.mode === "navigate" ? "/" : request;
  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response.ok && (request.mode !== "navigate" || url.pathname === "/"))
          caches.open(CACHE).then((cache) => cache.put(key, response.clone()));
        return response;
      })
      .catch(() => caches.match(key).then((hit) => hit || Response.error())),
  );
});
