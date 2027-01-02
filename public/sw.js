'use strict';
const CACHE_NAME = 'ultrabarber-shell-v7.18.0';
const SHELL_ASSETS = [
  '/',
  '/index.html',
  '/barber.html',
  '/style.css',
  '/app.js',
  '/barber.js',
  '/i18n-auto.js',
  '/nexus-pais.js',
  '/nexus-telas.js',
  '/ub-dic.js',
  '/ub-mundo.js',
  '/buscar',
  '/buscar.js',
  '/buscar-lang.js',
  '/agendar.css',
  '/manifest.webmanifest',
  '/icon-192.png',
  '/icon-512.png',
  '/demo-barbershop-bg.jpg',
  '/birthday-cake-3d.jpg',
  '/podium-crown-1st.jpg',
  '/podium-trophy-2nd.jpg',
  '/podium-trophy-3rd.jpg',
  '/privacidade.html',
  '/termos.html'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.pathname.startsWith('/api/') || url.pathname === '/health') return;
  event.respondWith(
    fetch(event.request, { cache: 'no-store' })
      .then((res) => {
        if (res.ok && url.origin === self.location.origin && !url.searchParams.has('acesso')) {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
        }
        return res;
      })
      .catch(() => caches.match(event.request))
  );
});
