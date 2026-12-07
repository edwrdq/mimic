// mimic service worker: makes the app installable and shows a small offline page.
// It never caches API responses or pages: they hold private messages.
const OFFLINE = "mimic-offline-v2";
const OFFLINE_HTML = `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
<title>mimic: offline</title>
<body style="margin:0;display:grid;place-items:center;min-height:100vh;background:#f7f3ec;color:#1a1a1a;font:16px system-ui">
<p>mimic needs a connection to its server. <a href="/" style="color:#ff3ea5">Retry</a></p></body>`;

self.addEventListener("install", (e) => {
  e.waitUntil(
    caches.open(OFFLINE).then((c) => c.put("/__offline", new Response(OFFLINE_HTML, { headers: { "content-type": "text/html" } }))),
  );
  self.skipWaiting();
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== OFFLINE).map((k) => caches.delete(k)))).then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (e) => {
  if (e.request.mode !== "navigate") return; // everything else goes straight to the network
  e.respondWith(fetch(e.request).catch(() => caches.match("/__offline")));
});
