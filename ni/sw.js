const prefix = 'isokratis-ni-';
const cacheName = prefix + 'v2';
const appUrl = new URL('./', self.location);
const audioFiles = ['g3','a3','b3','c4','d4','e4','f4','g4','a4'];
const files = [
  './', './manifest.webmanifest', './icon-192.png', './icon-512.png',
  './analysis-v2/voice-tuner.js', './analysis-v2/pitch.js', './analysis-v2/pitch-worklet.js',
  // Keep the lazy worklet available to tabs opened before the service worker update.
  './voice-tuner.js', './pitch.js', './pitch-worklet.js', './tuner.css',
  './metal_button2.png', './metal_button_pressed2.png',
  ...audioFiles.map(note => './audio/' + note + '.wav'),
];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(cacheName).then(cache => cache.addAll(files)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith(prefix) && key !== cacheName) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== appUrl.origin ||
      !url.pathname.startsWith(appUrl.pathname)) return;
  event.respondWith((async () => {
    const cache = await caches.open(cacheName);
    if (event.request.mode === 'navigate') {
      try {
        return await fetch(event.request);
      } catch {
        return await cache.match(appUrl.href);
      }
    }
    return await cache.match(event.request, {ignoreSearch: true}) ?? fetch(event.request);
  })());
});
