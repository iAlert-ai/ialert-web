/*
 * iAlert Web Push service worker. Copy this file to your site so it is served
 * from your origin (default URL: /ialert-sw.js) and pass its URL to
 * ialert.enableWebPush({ serviceWorkerUrl }). It shows each push as a system
 * notification, tells open pages about it (the SDK dedupes it against the
 * Gateway and Inbox), and confirms delivery and clicks to iAlert, also while no
 * page is open.
 *
 * To use your own icon, serve a file with these two lines instead:
 *   self.IALERT_ICON = "/icon-192.png";
 *   importScripts("/ialert-sw.js");
 *
 * Copyright 2026 iAlert.ir. Licensed under the Apache License, Version 2.0.
 */

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

// Tells iAlert what really happened on this device. The unguessable address came with the
// (encrypted) push and confirms only this delivery, so no key or cookie is involved.
async function confirmToIAlert(message, event) {
    // Plain http only for a server under development on this machine.
    if (typeof message.receipt_url !== "string" || !/^(https:\/\/|http:\/\/(localhost|127\.0\.0\.1)[:/])/.test(message.receipt_url)) {
        return false;
    }

    for (const pause of [0, 3000]) {
        await new Promise((resolve) => setTimeout(resolve, pause));

        try {
            const response = await fetch(message.receipt_url, {
                method: "POST",
                headers: { "Content-Type": "application/json", Accept: "application/json" },
                body: JSON.stringify({ event }),
                credentials: "omit",
                keepalive: true,
            });

            if (response.ok) {
                return true;
            }

            if (response.status < 500 && response.status !== 429) {
                return false;
            }
        } catch (error) {
            // offline or blocked: try once more
        }
    }

    return false;
}

self.addEventListener("push", (event) => {
    let message = {};

    try {
        message = event.data ? event.data.json() : {};
    } catch (error) {
        message = {};
    }

    event.waitUntil(
        (async () => {
            const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });

            for (const client of windows) {
                client.postMessage({ type: "ialert:message", message });
            }

            // Browsers require a visible notification for every push.
            // A message with a sender reads like a chat message: the sender's name and photo.
            const sender = message.sender && message.sender.name ? message.sender : null;
            await self.registration.showNotification(sender ? sender.name : message.title || message.body || "", {
                body: sender ? message.body || message.title || "" : message.title ? message.body || "" : "",
                icon: (sender && sender.avatar) || self.IALERT_ICON || undefined,
                image: message.image || undefined,
                tag: message.collapse_id || message.id,
                silent: message.sound === "none",
                data: { ialert: message },
            });
            // Only now, after the browser accepted it for display.
            await confirmToIAlert(message, "delivered");
        })(),
    );
});

self.addEventListener("notificationclick", (event) => {
    event.notification.close();
    const message = (event.notification.data && event.notification.data.ialert) || {};
    // `url` (or `data.url` of older messages): a page of this site, another site, or an app deep link.
    const link = (typeof message.url === "string" && message.url) || (message.data && typeof message.data.url === "string" && message.data.url) || null;
    const url = link && !/^(javascript|data|file|blob):/i.test(link) ? link : null;

    // Not awaited before opening the page: browsers only allow that right after the click.
    const confirmed = confirmToIAlert(message, "clicked");
    const tell = async (client) => client.postMessage({ type: "ialert:click", id: message.id, confirmed: await confirmed });

    event.waitUntil(
        (async () => {
            const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
            const target = windows.find((client) => "focus" in client);
            const sameOrigin = url !== null && new URL(url, self.location.origin).origin === self.location.origin;

            if (target && (url === null || sameOrigin)) {
                const focused = await target.focus();
                const client = url !== null && "navigate" in focused ? (await focused.navigate(new URL(url, self.location.origin).href).catch(() => null)) || focused : focused;
                await tell(client);

                return;
            }

            const opened = await self.clients.openWindow(url || "/");

            // A page that is still loading would miss this; the confirmation above does not depend on it.
            if (target || opened) {
                await tell(target || opened);
            } else {
                await confirmed;
            }
        })(),
    );
});
