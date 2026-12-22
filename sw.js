/* Daybook service worker: lets the app open without internet.
   App files: try the network first (so updates show up). If it fails or takes
   over 3 seconds (weak signal), use the saved copy.
   Firebase library files from Google's CDN: use the saved copy (they never change). */
const CACHE = "daybook-v4";
const APP_FILES = [
  "./", "index.html", "styles.css", "app.js", "db.js", "prompts.js", "firebase-config.js",
  "manifest.webmanifest", "SETUP-GUIDE.html",
  "icons/icon-192.png", "icons/icon-512.png", "icons/apple-touch-icon.png",
];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(APP_FILES)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});
self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);

  if (url.origin === location.origin) {
    const saved = () => caches.match(req, { ignoreSearch: true });
    const net = fetch(req);
    // keep the saved copy fresh, even when the slow answer arrives after we used the old one
    e.waitUntil(net.then((res) => {
      if (!res.ok) return;
      const copy = res.clone();
      return caches.open(CACHE).then((c) => c.put(req, copy));
    }).catch(() => {}));
    const slow = new Promise((r) => setTimeout(r, 3000)).then(saved).then((hit) => hit || net);
    e.respondWith(
      Promise.race([net, slow]).catch(() => saved().then((r) => r || (req.mode === "navigate" ? caches.match("index.html") : Response.error())))
    );
    return;
  }
  if (url.hostname === "www.gstatic.com" && url.pathname.startsWith("/firebasejs/")) {
    e.respondWith(
      caches.match(req).then((hit) => hit || fetch(req).then((res) => {
        const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); return res;
      }))
    );
  }
  // Everything else (Firebase sync traffic) goes straight to the network.
});
