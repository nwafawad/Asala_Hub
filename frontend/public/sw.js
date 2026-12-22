// New releases are picked up without editing this file. Bump the version when
// precached assets change.
const CACHE_NAME = 'asala-lms-v11';
// A newer home page waits here until the page confirms that its scripts loaded.
const PENDING_SHELL = '/?asala-pending';
const NETWORK_TIMEOUT_MS = 3000;
let savingShell;

const isHtml = (response) => (response.headers.get('content-type') || '').includes('text/html');

// Server errors and slow links use the saved copy. Without one, wait for the network.
async function networkFirst(network, fallback) {
  let timer;
  const slow = new Promise((resolve) => { timer = setTimeout(resolve, NETWORK_TIMEOUT_MS); });
  const response = await Promise.race([network.catch(() => undefined), slow]);
  clearTimeout(timer);
  if (response && !(response.status >= 500)) return response;
  return (await fallback()) || network;
}

async function confirmShell({ runtime, assets }) {
  if (typeof runtime !== 'string' || !runtime.startsWith('/_next/static/chunks/webpack-')
      || !Array.isArray(assets)) return;
  await savingShell;
  const cache = await caches.open(CACHE_NAME);
  const pending = await cache.match(PENDING_SHELL);
  const shell = pending || await cache.match('/');
  const html = shell ? await shell.clone().text() : '';
  if (!html.includes(runtime)) return;
  // The runtime only changes with lazy chunks, so an older page can report the same
  // one. Also require every script and stylesheet this shell names.
  const named = html.match(/\/_next\/static\/[^"'\\\s<>?]+\.(?:js|css)/g) || [];
  await Promise.all([...new Set([...named, ...assets])].map(async (asset) => {
    const url = new URL(asset, self.location.origin);
    if (url.origin !== self.location.origin || !url.pathname.startsWith('/_next/static/')) return;
    if (!await cache.match(url.pathname)) await cache.add(url.pathname);
  }));
  if (!pending) return;
  const previous = await cache.match('/');
  const old = previous ? await previous.text() : '';
  await cache.put('/', pending);
  await cache.delete(PENDING_SHELL);
  // A new release has replaced the old one, so drop chunks that only the old one used.
  if (named.every((asset) => old.includes(asset))) return;
  const keep = new Set([...named, ...assets]);
  await Promise.all((await cache.keys()).map((request) => {
    const { pathname } = new URL(request.url);
    return pathname.startsWith('/_next/static/') && !keep.has(pathname) && cache.delete(request);
  }));
}

// Carry the saved app over, so going offline during an update still opens it.
async function keepPreviousShell(cache) {
  for (const name of await caches.keys()) {
    if (!name.startsWith('asala-lms-') || name === CACHE_NAME) continue;
    const previous = await caches.open(name);
    await Promise.all((await previous.keys()).map(async (request) => {
      const { pathname, search } = new URL(request.url);
      if ((pathname === '/' && !search) || pathname.startsWith('/_next/static/')) {
        await cache.put(request, await previous.match(request));
      }
    }));
  }
}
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
    caches.open(CACHE_NAME).then(async (cache) => {
      await keepPreviousShell(cache).catch(() => {});
      // An existing shell is only replaced once its scripts are saved (see confirmShell).
      const saved = await cache.match('/');
      // Cache each asset individually so one missing/failing asset (e.g. favicon.ico)
      // doesn't abort caching of the rest of the shell (cache.addAll is all-or-nothing).
      return Promise.all(
        STATIC_ASSETS.filter((asset) => asset !== '/' || !saved).map((asset) =>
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

self.addEventListener('message', (event) => {
  if (event.data?.type !== 'ASALA_SHELL_READY') return;
  event.waitUntil(confirmShell(event.data).catch((err) => {
    console.warn('PWA kept the previous app shell:', err);
  }));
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
  const isStatic = url.pathname.startsWith('/_next/static/');
  const isDocument = !isStatic && (event.request.mode === 'navigate' || event.request.destination === 'document');
  if (url.origin !== self.location.origin || (!STATIC_ASSETS.includes(url.pathname)
      && !isStatic && !isDocument)) return;

  // Documents: network first, so a release reaches returning visitors.
  if (isDocument) {
    // Search parameters select a local tab, so every home URL shares one shell.
    const home = url.pathname === '/';
    const key = home ? '/' : event.request;
    const network = fetch(event.request);
    // Saved even when the timeout has already answered from the cache.
    const saved = network.then(async (response) => {
      if (!response.ok || response.redirected || !isHtml(response)) return;
      const copy = response.clone();
      const cache = await caches.open(CACHE_NAME);
      await cache.put(home ? PENDING_SHELL : key, copy);
    }).catch(() => {});
    if (home) savingShell = saved;
    event.waitUntil(saved);
    event.respondWith(networkFirst(network, async () => {
      const cache = await caches.open(CACHE_NAME);
      return await cache.match(key) || (home ? cache.match(PENDING_SHELL) : undefined);
    }));
    return;
  }

  // Next.js RSC payloads share the home path but are not the home document.
  if (url.pathname === '/' && (event.request.headers.has('RSC') || url.searchParams.has('_rsc'))) {
    event.respondWith(
      fetch(event.request).then((networkResponse) => {
        // Without a query this is the shell's key, which a payload must never take.
        if (url.search && networkResponse.ok && !isHtml(networkResponse)) {
          const cloned = networkResponse.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, cloned));
        }
        return networkResponse;
      }).catch(async (error) => {
        const cached = await caches.match(event.request);
        if (cached && !isHtml(cached)) return cached;
        throw error;
      })
    );
    return;
  }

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
