/* KickOff Manager web app: starts offline, shows chat notifications, opens the chat when one is tapped.
 * Build __BUILD__ (filled in by web/build.sh, so every release installs a fresh copy). */
'use strict';
const CACHE = 'kickoff-__BUILD__';
const SHELL = ['/', '/app.js', '/firebase-sdk.js', '/config.json', '/logo.webp', '/manifest.webmanifest',
  '/icons/icon-192.png', '/icons/apple-touch-icon.png', '/icons/badge-96.png'];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith('kickoff-') && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// Network first (always the newest version when online), the saved copy when offline.
// Only this site's own files: Firebase and the Worker are never cached here.
self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  const key = req.mode === 'navigate' ? '/' : url.pathname;
  if (req.mode !== 'navigate' && !SHELL.includes(key) && !key.startsWith('/icons/')) return;
  event.respondWith(fetch(req, { cache: 'no-store' }).then(res => {
    if (res.ok && res.type === 'basic') { const copy = res.clone(); caches.open(CACHE).then(c => c.put(key, copy)); }
    return res;
  }).catch(() => caches.match(key).then(hit => hit || Response.error())));
});

const clip = (v, n) => (typeof v === 'string' ? v : '').replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, n);
const ID = /^[A-Za-z0-9]{1,40}$/;

// Every push must show a notification (iPhone and Safari stop delivering pushes otherwise).
self.addEventListener('push', event => {
  let p = {};
  try { p = event.data ? event.data.json() : {}; } catch (e) { p = {}; }
  const d = (p && typeof p.data === 'object' && p.data) ? p.data : (p || {});
  const leagueId = ID.test(d.leagueId || '') ? d.leagueId : '';
  const title = clip(d.title, 120) || 'KickOff Manager';
  const body = clip(d.body, 240) || 'New activity in your league';
  event.waitUntil(self.registration.showNotification(title, {
    body, icon: '/icons/icon-192.png', badge: '/icons/badge-96.png',
    tag: leagueId ? 'league-' + leagueId + '-' + (clip(d.messageId, 40) || Date.now()) : 'kickoff',
    data: { leagueId },
  }));
});

// Tapping a notification opens (or focuses) the app on that league's chat.
self.addEventListener('notificationclick', event => {
  event.notification.close();
  const leagueId = (event.notification.data && ID.test(event.notification.data.leagueId || '')) ? event.notification.data.leagueId : '';
  const url = leagueId ? '/?chat=' + leagueId : '/';
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    for (const c of list) {
      if (new URL(c.url).origin === self.location.origin && 'focus' in c) {
        if (leagueId) c.postMessage({ type: 'openChat', leagueId });
        return c.focus();
      }
    }
    return self.clients.openWindow(url);
  }));
});
