const BASE = "/pirtuk/";
const PREFIX = "pirtuk-shell-";
const SHELL = PREFIX + "a1c9ed987ee822b3";
const DOWNLOADS = "pirtuk-books-v1";
const CORE = [
  "", "app.js", "reader.js", "storage.js", "epub.js", "search.js", "theme.js",
  "style.css", "manifest.webmanifest", "icon-192.png", "vazirmatn.woff2", "data/home.json",
  "data/list/all/pages.json", "data/blocked.json", "data/epubs.json", "404.html",
].map(path => BASE + path);

const routeID = pathname => pathname.slice(BASE.length).match(
  /^(?:book\/((?:guide|[0-9]+))\/?|epub\/((?:guide|[0-9]+))\.epub|text\/((?:guide|[0-9]+))\.json(?:\.gz)?)$/,
)?.slice(1).find(Boolean);
let blocks;
async function blocked() {
  blocks ??= (async () => {
    const shell = await caches.open(SHELL);
    return new Set(await (await shell.match(BASE + "data/blocked.json")).json());
  })();
  return blocks;
}

self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL);
    const request = url => new Request(url, { cache: "reload" });
    await cache.addAll(CORE.map(request));
    const folder = BASE + "data/list/all/";
    const shards = await (await cache.match(folder + "pages.json")).json();
    const first = [];
    let count = 0;
    for (const [id, length] of shards) {
      first.push(request(folder + id + ".json"));
      count += length;
      if (count >= 36) break;
    }
    await cache.addAll(first);
    await self.skipWaiting();
  })());
});
self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith(PREFIX) && key !== SHELL) await caches.delete(key);
    }
    const downloads = await caches.open(DOWNLOADS);
    const shell = await caches.open(SHELL);
    const available = new Set(await (await shell.match(BASE + "data/epubs.json")).json());
    const migrate = new Set();
    for (const request of await downloads.keys()) {
      const path = new URL(request.url).pathname;
      const id = routeID(path);
      if (path.startsWith(BASE + "text/") && available.has(id)) migrate.add(id);
      if (!available.has(id) || path.startsWith(BASE + "text/")) await downloads.delete(request);
    }
    for (const id of migrate) {
      const route = BASE + "book/" + id + "/";
      try {
        await downloads.addAll([route, BASE + "epub/" + id + ".epub"]
          .map(url => new Request(url, { cache: "reload" })));
      } catch {
        await downloads.delete(route);
      }
    }
    await self.clients.claim();
  })());
});

async function notFound(shell) {
  const page = await shell.match(BASE + "404.html");
  return new Response(page.body, { status: 404, headers: page.headers });
}

self.addEventListener("fetch", event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin || !url.pathname.startsWith(BASE)) return;
  event.respondWith((async () => {
    const shell = await caches.open(SHELL);
    if (request.mode === "navigate") {
      try {
        const response = await fetch(request);
        if (response.status === 404) return notFound(shell);
        return response;
      } catch {
        const path = url.pathname.endsWith("/") ? url.pathname : url.pathname + "/";
        if (!(await blocked()).has(routeID(path))) {
          const saved = await (await caches.open(DOWNLOADS)).match(path);
          if (saved) return saved;
        }
        if (path.startsWith(BASE + "book/")) return notFound(shell);
        return shell.match(BASE);
      }
    }
    if (url.pathname.startsWith(BASE + "text/")) return new Response(null, { status: 404 });
    if (url.pathname.startsWith(BASE + "epub/")) {
      if ((await blocked()).has(routeID(url.pathname))) return new Response(null, { status: 404 });
      const saved = request.cache !== "reload" && await (await caches.open(DOWNLOADS)).match(request);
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
