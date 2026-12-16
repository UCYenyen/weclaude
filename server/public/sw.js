// weclaude service worker: shows web push notifications and opens the right topic when one is tapped.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { body: e.data ? e.data.text() : '' }; }
  // Tell open weclaude pages the push arrived, so Settings can say where a missing notification went.
  const tell = self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((ws) => ws.forEach((w) => w.postMessage({ type: 'push-received', tag: d.tag || '' })));
  e.waitUntil(tell.then(() => self.registration.showNotification(d.title || 'weclaude', {
    body: d.body || '',
    icon: '/static/icon-192.png',
    tag: d.tag || undefined,
    renotify: !!d.tag,
    timestamp: Date.now(),
    data: { url: d.url || '/', approval: d.approval || null },
    // An agent asking for permission: answer straight from the notification.
    actions: d.approval ? [{ action: 'allow', title: 'Approve' }, { action: 'deny', title: 'Deny' }] : [],
    requireInteraction: !!d.approval,
  })));
});

// Tapping a notification focuses an open weclaude window and takes it to the topic, or opens a new one.
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const ap = e.notification.data?.approval;
  if (ap && (e.action === 'allow' || e.action === 'deny')) {
    e.waitUntil(fetch(`/web/api/approvals/${ap}`, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ decision: e.action }) })
      .then((r) => self.registration.showNotification(r.ok ? (e.action === 'allow' ? 'Approved' : 'Denied') : 'Could not answer', { body: r.ok ? 'The agent goes on.' : 'It was already answered, or it expired. Open weclaude to check.', tag: `ap${ap}-done` })));
    return;
  }
  const url = new URL(e.notification.data?.url || '/', self.location.origin).href;
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const path = new URL(url).pathname;
    const win = wins.find((w) => new URL(w.url).pathname === path) || wins.find((w) => new URL(w.url).origin === self.location.origin);
    if (win) {
      await win.focus();
      if (win.url !== url && 'navigate' in win) await win.navigate(url);
      return;
    }
    await self.clients.openWindow(url);
  })());
});

// The browser can replace a subscription (key rotation, expiry). Re-register the new one; the cookie signs it.
self.addEventListener('pushsubscriptionchange', (e) => {
  e.waitUntil((async () => {
    const sub = e.newSubscription || (e.oldSubscription && await self.registration.pushManager.subscribe(e.oldSubscription.options));
    if (sub) await fetch('/web/api/push/subscribe', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ subscription: sub.toJSON() }) });
  })());
});
