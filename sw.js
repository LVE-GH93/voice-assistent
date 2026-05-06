const CACHE = 'voice-v1';
const ASSETS = ['./', './index.html', './style.css', './app.js', './icon.svg', './manifest.json'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys =>
    Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))
  ).then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  if (e.request.url.includes('googleapis') || e.request.url.includes('anthropic') || e.request.url.includes('accounts.google')) return;
  e.respondWith(caches.match(e.request).then(r => r || fetch(e.request)));
});
