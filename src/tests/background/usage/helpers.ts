import { afterEach, beforeEach, jest, spyOn } from "bun:test";

import { toOrigin } from "@lib/domain";
import type { OptionalPermissionsApi } from "@lib/optionalPermissions";
import { fakeBrowser } from "@webext-core/fake-browser";
import { Dexie, type Table } from "dexie";

import { clearDatabaseData } from "@/db";
import {
    type CompletedRequestDetails,
    type DownloadApi,
    type UsageTrackerDeps,
    createUsageTracker,
} from "@/entrypoints/background/usage";

import { fakeWebRequest, installFakeWebRequest } from "../../fakeWebRequest";

export const DEFAULT_TIME_ISO = "2026-11-25T00:00:00.000Z";
const DEFAULT_TIME_MS = Date.parse(DEFAULT_TIME_ISO);

export function origin(url: string) {
    const parsed = toOrigin(url);
    if (!parsed) throw new Error(`Invalid test origin: ${url}`);
    return parsed;
}

export function makeCompletedDetails(
    overrides: Partial<CompletedRequestDetails> = {},
): CompletedRequestDetails {
    return {
        documentLifecycle: "active",
        frameId: 0,
        frameType: "outermost_frame",
        method: "GET",
        parentFrameId: -1,
        requestId: "req-1",
        tabId: 1,
        timeStamp: DEFAULT_TIME_MS,
        type: "script",
        url: "https://example.com/asset.js",
        fromCache: false,
        statusCode: 200,
        statusLine: "HTTP/1.1 200 OK",
        ...overrides,
    };
}

export function makeDownloadItem(
    overrides: Partial<chrome.downloads.DownloadItem> & { id: number },
): chrome.downloads.DownloadItem {
    return {
        bytesReceived: 0,
        canResume: false,
        danger: "safe",
        exists: true,
        fileSize: -1,
        filename: "/downloads/file.bin",
        finalUrl: overrides.url ?? "https://cdn.example.com/file.bin",
        incognito: false,
        mime: "application/octet-stream",
        paused: false,
        referrer: "",
        startTime: DEFAULT_TIME_ISO,
        state: "in_progress",
        totalBytes: -1,
        url: "https://cdn.example.com/file.bin",
        ...overrides,
    };
}

export class FakeDownloadsController {
    readonly items = new Map<number, chrome.downloads.DownloadItem>();
    private readonly createdListeners = new Set<(item: chrome.downloads.DownloadItem) => void>();
    private readonly changedListeners = new Set<(delta: chrome.downloads.DownloadDelta) => void>();
    private readonly erasedListeners = new Set<(downloadId: number) => void>();
    searchGate: Promise<void> | undefined;
    onSearchBlocked: (() => void) | undefined;

    readonly api: DownloadApi = {
        onCreated: {
            addListener: (cb) => {
                this.createdListeners.add(cb);
            },
            removeListener: (cb) => {
                this.createdListeners.delete(cb);
            },
        },
        onChanged: {
            addListener: (cb) => {
                this.changedListeners.add(cb);
            },
            removeListener: (cb) => {
                this.changedListeners.delete(cb);
            },
        },
        onErased: {
            addListener: (cb) => {
                this.erasedListeners.add(cb);
            },
            removeListener: (cb) => {
                this.erasedListeners.delete(cb);
            },
        },
        search: async (query) => {
            if (this.searchGate) {
                this.onSearchBlocked?.();
                await this.searchGate;
            }
            const results: chrome.downloads.DownloadItem[] = [];
            for (const item of this.items.values()) {
                if (query.id !== undefined && item.id !== query.id) continue;
                if (query.state !== undefined && item.state !== query.state) continue;
                results.push({ ...item });
            }
            return results;
        },
    };

    emitCreated(item: chrome.downloads.DownloadItem) {
        this.items.set(item.id, { ...item });
        for (const cb of Array.from(this.createdListeners)) cb({ ...item });
    }

    updateItem(id: number, patch: Partial<chrome.downloads.DownloadItem>) {
        const current = this.items.get(id);
        if (!current) throw new Error(`Unknown download id: ${id}`);
        this.items.set(id, { ...current, ...patch });
    }

    emitChanged(delta: chrome.downloads.DownloadDelta) {
        for (const cb of Array.from(this.changedListeners)) cb(delta);
    }

    emitErased(id: number) {
        this.items.delete(id);
        for (const cb of Array.from(this.erasedListeners)) cb(id);
    }
}

export class FakePermissionsController {
    granted: boolean;
    private readonly addedListeners = new Set<(perms: chrome.permissions.Permissions) => void>();
    private readonly removedListeners = new Set<(perms: chrome.permissions.Permissions) => void>();

    constructor(initialGranted = true) {
        this.granted = initialGranted;
    }

    readonly api: OptionalPermissionsApi = {
        contains: async (perms) =>
            this.granted && (perms.permissions?.includes("downloads") ?? false),
        onAdded: {
            addListener: (cb) => {
                this.addedListeners.add(cb);
            },
            removeListener: (cb) => {
                this.addedListeners.delete(cb);
            },
        },
        onRemoved: {
            addListener: (cb) => {
                this.removedListeners.add(cb);
            },
            removeListener: (cb) => {
                this.removedListeners.delete(cb);
            },
        },
    };

    grant() {
        this.granted = true;
        for (const cb of Array.from(this.addedListeners)) {
            cb({ permissions: ["downloads"] });
        }
    }

    revoke() {
        this.granted = false;
        for (const cb of Array.from(this.removedListeners)) {
            cb({ permissions: ["downloads"] });
        }
    }
}

export function setupUsageHarness(options: { fakeTimers?: boolean } = {}) {
    const cleanups: Array<() => void> = [];

    beforeEach(async () => {
        fakeBrowser.reset();
        installFakeWebRequest();
        await clearDatabaseData();
        if (options.fakeTimers) {
            jest.useFakeTimers();
        }
    });

    afterEach(async () => {
        while (cleanups.length > 0) cleanups.pop()?.();
        if (options.fakeTimers) {
            jest.useRealTimers();
        }
        fakeBrowser.reset();
        await clearDatabaseData();
    });

    return { cleanups };
}

export function startDownloadTracker(
    cleanups: Array<() => void>,
    options: {
        controller?: FakeDownloadsController;
        permissions?: FakePermissionsController;
        deps?: Omit<UsageTrackerDeps, "downloads" | "permissions">;
    } = {},
) {
    const controller = options.controller ?? new FakeDownloadsController();
    const permissions = options.permissions ?? new FakePermissionsController(true);
    const tracker = createUsageTracker({
        downloads: controller.api,
        permissions: permissions.api,
        recordMetadata: async () => {},
        ...options.deps,
    });
    const stop = tracker.start();
    cleanups.push(stop);
    return { controller, permissions, tracker, stop };
}

export function triggerCompletedRequest(
    contentLength: string,
    overrides: Partial<CompletedRequestDetails> = {},
) {
    fakeWebRequest.onCompleted.trigger(
        makeCompletedDetails({
            responseHeaders: [{ name: "Content-Length", value: contentLength }],
            ...overrides,
        }),
    );
}

export function interceptDbTransaction(
    cleanups: Array<() => void>,
    tableName: "siteUsage" | "watchHistory" | "downloadCheckpoints",
    beforeCommit: () => void | Promise<void>,
) {
    const realTransaction = Dexie.prototype.transaction;
    let matchCount = 0;
    const spy = spyOn(Dexie.prototype, "transaction").mockImplementation(function (
        this: Dexie,
        ...args: unknown[]
    ) {
        const tables = Array.isArray(args[1]) ? args[1] : [args[1]];
        const matches = tables.some(
            (table) =>
                typeof table === "object" &&
                table !== null &&
                "name" in table &&
                table.name === tableName,
        );
        if (matches) {
            matchCount += 1;
            return Promise.resolve()
                .then(() => beforeCommit())
                .then(() => Reflect.apply(realTransaction, this, args)) as ReturnType<
                Dexie["transaction"]
            >;
        }
        return Reflect.apply(realTransaction, this, args);
    } as Dexie["transaction"]);
    cleanups.push(() => spy.mockRestore());
    return {
        get callCount() {
            return matchCount;
        },
    };
}

export function interceptTableWriteInTransaction(
    cleanups: Array<() => void>,
    tableName: "siteUsage" | "watchHistory" | "downloadCheckpoints",
    onWrite: () => void,
) {
    const realTransaction = Dexie.prototype.transaction;
    let writeCount = 0;
    const spy = spyOn(Dexie.prototype, "transaction").mockImplementation(function (
        this: Dexie,
        ...args: unknown[]
    ) {
        const tables = Array.isArray(args[1]) ? args[1] : [args[1]];
        const targetTable = tables.find(
            (table): table is Table =>
                typeof table === "object" &&
                table !== null &&
                "name" in table &&
                table.name === tableName,
        );
        if (!targetTable) {
            return Reflect.apply(realTransaction, this, args);
        }

        const realAdd = targetTable.add.bind(targetTable);
        const realPut = targetTable.put.bind(targetTable);
        const addSpy = spyOn(targetTable, "add").mockImplementation((...addArgs) => {
            writeCount += 1;
            onWrite();
            return realAdd(...addArgs);
        });
        const putSpy = spyOn(targetTable, "put").mockImplementation((...putArgs) => {
            writeCount += 1;
            onWrite();
            return realPut(...putArgs);
        });

        const txPromise = Reflect.apply(realTransaction, this, args) as Promise<unknown>;
        return txPromise.finally(() => {
            addSpy.mockRestore();
            putSpy.mockRestore();
        }) as ReturnType<Dexie["transaction"]>;
    } as Dexie["transaction"]);
    cleanups.push(() => spy.mockRestore());
    return {
        get writeCount() {
            return writeCount;
        },
    };
}
