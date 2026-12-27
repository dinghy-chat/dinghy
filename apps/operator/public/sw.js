// Shows every push as a notification, because browsers end a subscription that stays silent.
const FALLBACK = { title: "Dinghy", body: "You have a new message.", tag: "dinghy", url: "/" };

function parse(data) {
  try {
    return { ...FALLBACK, ...data.json() };
  } catch {
    return FALLBACK;
  }
}

self.addEventListener("push", (event) => {
  const alert = event.data === null ? FALLBACK : parse(event.data);
  event.waitUntil(
    self.registration.showNotification(alert.title, {
      body: alert.body,
      // The event's ID, so a send repeated after a crash replaces the first one.
      tag: alert.tag,
      icon: "/assets/icon.svg",
      data: { url: alert.url },
    }),
  );
});

// A new version replaces the old one at once, so an app left open for days gets its fixes. It is safe
// because this worker has no fetch handler and no cache: nothing a page loaded can disagree with it.
self.addEventListener("install", (event) => {
  event.waitUntil(self.skipWaiting());
});

// The tab that turned on alerts has no worker until now, and an uncontrolled tab cannot navigate.
self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

// On an iPhone a home screen app can start on its home page instead of the click's address.
// Each click waits for its own window, even if another click opens one at the same time.
const pending = new Map();
const PENDING_MS = 10_000;

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = new URL(event.notification.data?.url ?? "/", self.location.origin);
  const url = target.origin === self.location.origin ? target.href : self.location.origin;
  event.waitUntil(
    (async () => {
      const open = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const first = open[0];
      if (first !== undefined) {
        // The open app moves to the conversation itself, with no reload. A home screen app on an
        // iPhone ignores navigate() and stays on the page it showed.
        first.postMessage({ type: "dinghy:open", url });
        return first.focus();
      }
      const opening = self.clients.openWindow(url);
      let timeout;
      const asked = new Promise((resolve) => {
        pending.set(opening, resolve);
        timeout = setTimeout(resolve, PENDING_MS);
      });
      try {
        await opening;
        const source = await asked;
        source?.postMessage({ type: "dinghy:open", url, started: true });
      } finally {
        clearTimeout(timeout);
        pending.delete(opening);
      }
    })(),
  );
});

// A window can ask before openWindow returns its client ID.
self.addEventListener("message", (event) => {
  const source = event.source;
  if (event.data?.type !== "dinghy:ready" || !source) return;
  for (const [opening, resolve] of pending) {
    opening.then((client) => {
      if (client?.id === source.id) resolve(source);
    }, resolve);
  }
});
