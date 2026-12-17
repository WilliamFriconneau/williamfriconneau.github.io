self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", e => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) {
      if (k.startsWith("pisu44new-")) await caches.delete(k);
    }
    await self.registration.unregister();
    for (const c of await self.clients.matchAll({ type: "window" })) {
      const u = new URL(c.url);
      c.navigate(new URL("../pisu44/" + u.hash, u).href);
    }
  })());
});
