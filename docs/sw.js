const BASE = "/pirtuk/";
const PREFIX = "pirtuk-shell-";
const SHELL = PREFIX + "0e144d7fc92a7427";
const DOWNLOADS = "pirtuk-books-v1";
const CORE = [
  "", "app.js", "reader.js", "storage.js", "epub.js", "search.js", "theme.js",
  "style.css", "manifest.webmanifest", "icon-192.png", "vazirmatn.woff2", "data/home.json",
  "data/list/all/1.json",
].map(path => BASE + path);

self.addEventListener("install", event => {
  event.waitUntil(caches.open(SHELL).then(cache => cache.addAll(CORE)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith(PREFIX) && key !== SHELL) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin || !url.pathname.startsWith(BASE)) return;
  event.respondWith((async () => {
    const shell = await caches.open(SHELL);
    if (request.mode === "navigate") {
      try {
        return await fetch(request);
      } catch {
        const path = url.pathname.endsWith("/") ? url.pathname : url.pathname + "/";
        return await (await caches.open(DOWNLOADS)).match(path) || await shell.match(BASE);
      }
    }
    if (url.pathname.startsWith(BASE + "text/")) {
      const saved = await (await caches.open(DOWNLOADS)).match(request);
      if (saved) return saved;
      try {
        return await fetch(request, { cache: "no-store" });
      } catch {
        return new Response("Offline", { status: 503 });
      }
    }
    const saved = await shell.match(request);
    if (saved) return saved;
    try {
      const response = await fetch(request);
      if (response.ok && url.pathname.startsWith(BASE + "data/")) await shell.put(request, response.clone());
      return response;
    } catch {
      return new Response("Offline", { status: 503 });
    }
  })());
});
