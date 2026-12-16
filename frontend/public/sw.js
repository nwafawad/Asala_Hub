// Bump this version when the cached home page references new JS or CSS bundles.
const CACHE_NAME = 'asala-lms-v10';
const STATIC_ASSETS = [
  '/',
  '/icon-32.png',
  '/asala.webp',
  '/manifest.json',
];

// Install Service Worker and pre-cache static assets
self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      // Cache each asset individually so one missing/failing asset (e.g. favicon.ico)
      // doesn't abort caching of the rest of the shell (cache.addAll is all-or-nothing).
      return Promise.all(
        STATIC_ASSETS.map((asset) =>
          cache.add(asset).catch((err) => {
            console.warn(`PWA Pre-cache asset failed (${asset}):`, err);
          })
        )
      );
    })
  );
});

// Activate Service Worker and clean up stale caches
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((cacheNames) => {
      return Promise.all(
        cacheNames.map((cache) => {
          // Older versions could store a module file in the public audio cache.
          if (cache === 'asala-audio-v1') {
            return caches.open(cache).then(async audio => {
              const entries = await audio.keys();
              await Promise.all(entries.filter(r => new URL(r.url).pathname.startsWith('/uploads/'))
                .map(r => audio.delete(r)));
            });
          }
          if (cache.startsWith('asala-lms-') && cache !== CACHE_NAME) {
            return caches.delete(cache);
          }
        })
      );
    }).then(() => self.clients.claim())
  );
});

// Fetch event listener: Only cache public assets
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);

  // Skip non-GET requests or browser extension URLs
  if (event.request.method !== 'GET' || !url.protocol.startsWith('http')) {
    return;
  }

  // Authenticated responses belong in the active account's IndexedDB.
  // Cache Storage otherwise matches by URL even after a change of student.
  const isApiRequest = /^\/(api|auth|courses|assignments|admin|sync|health|healthz|modules|uploads)(\/|$)/.test(url.pathname);
  if (isApiRequest || event.request.headers.has('Authorization')) {
    event.respondWith(fetch(event.request, { cache: 'no-store' }));
    return;
  }
  if (url.origin !== self.location.origin || (!STATIC_ASSETS.includes(url.pathname)
      && !url.pathname.startsWith('/_next/static/') && event.request.destination !== 'document')) return;

  // Static Assets & Audio: Cache-First with Network Fallback
  event.respondWith(
    caches.match(event.request).then((cachedResponse) => {
      if (cachedResponse) {
        return cachedResponse;
      }
      return fetch(event.request).then((networkResponse) => {
        if (networkResponse.ok) {
          const cloned = networkResponse.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, cloned));
        }
        return networkResponse;
      }).catch(async error => {
        // Search parameters select a local tab. The same public shell serves
        // all tabs even when that exact URL has never been opened online.
        if (event.request.mode === 'navigate' && url.pathname === '/') {
          const shell = await caches.match('/');
          if (shell) return shell;
        }
        throw error;
      });
    })
  );
});

// Background Sync event listener for offline log flushing (NFR-PWA)
self.addEventListener('sync', (event) => {
  if (event.tag === 'asala-bg-sync') {
    event.waitUntil(
      self.clients.matchAll({ type: 'window' }).then((clientList) => {
        for (const client of clientList) {
          client.postMessage({ type: 'ASALA_TRIGGER_BACKGROUND_SYNC' });
        }
      })
    );
  }
});
