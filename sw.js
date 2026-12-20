// Service worker for Shark Ad admin alerts. It exists so a notification can
// arrive while the panel is closed: the Worker pushes, the phone's push service
// wakes this file, and it shows the notification.
self.addEventListener('install', (e) => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  let data = { title: 'Shark Ad', body: '', url: './' };
  try { data = { ...data, ...(event.data ? event.data.json() : {}) }; } catch (e) { /* plain text */ }
  event.waitUntil(self.registration.showNotification(data.title || 'Shark Ad', {
    body: data.body || '',
    icon: './icon-192.png',
    badge: './icon-192.png',
    tag: 'sharkad-admin',
    data: { url: data.url || './' },
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || './';
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    for (const c of list) { if ('focus' in c) { c.focus(); return; } }
    return self.clients.openWindow(url);
  }));
});
