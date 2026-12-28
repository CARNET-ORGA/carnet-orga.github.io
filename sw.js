// Reçoit les notifications du Vestiaire, même quand il est fermé. Ne garde aucune page ni donnée en mémoire.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("push", (e) => {
  let d = {}; try { d = e.data.json(); } catch {}
  e.waitUntil(self.registration.showNotification((d.t && d.t !== "Carnet RMBB" ? d.t : "Le Vestiaire"), { body: d.m || "Ouvre Le Vestiaire pour voir les nouveautés.", icon: "icone-192.png" }));
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((l) => { const w = l.find((c) => c.url.startsWith(self.registration.scope)); return w ? w.focus() : self.clients.openWindow(self.registration.scope); }));
});
