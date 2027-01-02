const CACHE = "jarvis-shell-v2";
const base = new URL("./", self.location.href);
const shell = new URL("./", base).href;
const manifest = new URL("manifest.webmanifest", base).href;
const icon = new URL("jarvis-192.png", base).href;

self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    const response = await fetch(shell);
    if (!response.ok) throw new Error("Workspace unavailable");
    const html = await response.clone().text();
    const assets = Array.from(html.matchAll(/(?:src|href)="([^"]+\.(?:js|css))"/g), match => new URL(match[1], shell))
      .filter(url => url.origin === base.origin && url.pathname.startsWith(base.pathname))
      .map(url => url.href);
    await cache.put(shell, response);
    await cache.addAll([manifest, icon, ...assets]);
  })());
});
self.addEventListener("activate", event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(
    keys.filter(key => key.startsWith("jarvis-shell-") && key !== CACHE).map(key => caches.delete(key))
  )).then(() => self.clients.claim()));
});
self.addEventListener("fetch", event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== base.origin || !url.pathname.startsWith(base.pathname)) return;
  const relative = url.pathname.slice(base.pathname.length);
  if (relative === "api" || relative.startsWith("api/")) return;
  if (request.mode === "navigate") {
    event.respondWith(fetch(request).then(response => {
      if (response.ok && url.pathname === base.pathname) {
        const copy = response.clone();
        void caches.open(CACHE).then(cache => cache.put(shell, copy));
      }
      return response;
    }).catch(() => caches.match(shell).then(response => response || Response.error())));
  } else if (relative.startsWith("assets/") || /^jarvis-(192|512|maskable)\.png$/.test(relative)) {
    event.respondWith(caches.match(request).then(cached => cached || fetch(request).then(response => {
      if (response.ok) {
        const copy = response.clone();
        void caches.open(CACHE).then(cache => cache.put(request, copy));
      }
      return response;
    })));
  }
});
