// Home Gym service worker: only used for the workout notification (no offline caching).
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("notificationclick", (event) => {
  const action = event.action || "open";
  if (action !== "open") {
    // Action buttons (Skip / +15s) keep the notification; the page re-renders it.
  } else {
    event.notification.close();
  }
  event.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const c of wins) c.postMessage({ type: "hg-workout-notif", action });
    if (action === "open") {
      const target = wins.find((c) => "focus" in c);
      if (target) {
        await target.focus();
      } else if (self.clients.openWindow) {
        await self.clients.openWindow(self.registration.scope);
      }
    }
  })());
});
