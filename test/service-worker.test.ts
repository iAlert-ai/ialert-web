import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { createContext, runInContext } from "node:vm";

const RECEIPT = "https://api.ialert.ir/api/v1/receipts/abc.def";
const source = readFileSync(new URL("../service-worker.js", import.meta.url), "utf8");

/** Runs the shipped service worker against fake browser APIs. */
function start(options: { windows?: number; statuses?: (number | "offline")[]; icon?: string } = {}) {
    const listeners: Record<string, (event: unknown) => void> = {};
    const log: string[] = [];
    const posted: Record<string, unknown>[] = [];
    const shown: { title: string; options: Record<string, unknown> }[] = [];
    const statuses = [...(options.statuses ?? [])];
    const windows = Array.from({ length: options.windows ?? 0 }, () => ({ postMessage: (data: Record<string, unknown>) => posted.push(data), focus: async () => windows[0] }));
    const self = {
        IALERT_ICON: options.icon,
        location: { origin: "https://shop.example" },
        addEventListener: (type: string, listener: (event: unknown) => void) => (listeners[type] = listener),
        skipWaiting: () => undefined,
        clients: {
            claim: () => undefined,
            matchAll: async () => windows,
            openWindow: async (url: string) => {
                log.push(`open ${url}`);
                return null;
            },
        },
        registration: {
            showNotification: async (title: string, shownOptions: Record<string, unknown>) => {
                log.push("shown");
                shown.push({ title, options: shownOptions });
            },
        },
    };
    const fetch = async (url: string, init: { method: string; body: string; credentials: string }) => {
        const status = statuses.shift() ?? 204;
        log.push(`${init.method} ${url} ${init.body} ${init.credentials}`);

        if (status === "offline") {
            throw new TypeError("Failed to fetch");
        }

        return { ok: status < 300, status };
    };

    runInContext(source, createContext({ self, fetch, URL, setTimeout: (run: () => void) => queueMicrotask(run) }));

    const dispatch = async (type: string, event: Record<string, unknown>) => {
        const pending: Promise<unknown>[] = [];
        listeners[type]?.({ ...event, waitUntil: (work: Promise<unknown>) => pending.push(work) });
        await Promise.all(pending);
    };

    return {
        log,
        posted,
        shown,
        push: (message: Record<string, unknown>) => dispatch("push", { data: { json: () => message } }),
        click: (message: Record<string, unknown>) => dispatch("notificationclick", { notification: { close: () => undefined, data: { ialert: message } } }),
    };
}

const message = { id: "n1", title: "Shipped", body: "Order 42", receipt_url: RECEIPT };
const receipt = (event: string) => `POST ${RECEIPT} {"event":"${event}"} omit`;

describe("service worker", () => {
    it("confirms delivery after showing the notification, with no page open", async () => {
        const worker = start();
        await worker.push(message);
        assert.deepEqual(worker.log, ["shown", receipt("delivered")]);
    });

    it("tries a confirmation once more when offline or the server is busy", async () => {
        for (const failure of ["offline", 503, 429] as const) {
            const worker = start({ statuses: [failure, 204] });
            await worker.push(message);
            assert.equal(worker.log.filter((line) => line === receipt("delivered")).length, 2);
        }
    });

    it("does not repeat a refused confirmation", async () => {
        const worker = start({ statuses: [404] });
        await worker.push(message);
        assert.equal(worker.log.length, 2);
    });

    it("shows messages without a usable receipt address and sends nothing", async () => {
        for (const receipt_url of [undefined, null, "http://insecure.example/x", "http://localhost.evil.example/x", "javascript:alert(1)"]) {
            const worker = start();
            await worker.push({ ...message, receipt_url });
            assert.deepEqual(worker.log, ["shown"]);
        }
    });

    it("confirms a click that opens the site", async () => {
        const worker = start();
        await worker.click({ ...message, url: "/orders/42" });
        assert.ok(worker.log.includes(receipt("clicked")));
        assert.ok(worker.log.includes("open /orders/42"));
    });

    it("asks an open page to report the click only when its own confirmation failed", async () => {
        const reached = start({ windows: 1 });
        await reached.click(message);
        assert.equal(reached.posted.at(-1)?.confirmed, true);

        const failed = start({ windows: 1, statuses: ["offline", "offline"] });
        await failed.click(message);
        assert.equal(failed.posted.at(-1)?.confirmed, false);
    });

    it("uses the site's icon unless the message has a sender photo", async () => {
        const worker = start({ icon: "/icon.png" });
        await worker.push(message);
        await worker.push({ ...message, sender: { name: "Sara", avatar: "https://cdn.example/7.jpg" } });
        assert.deepEqual(worker.shown.map((item) => item.options.icon), ["/icon.png", "https://cdn.example/7.jpg"]);
    });
});
