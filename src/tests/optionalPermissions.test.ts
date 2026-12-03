import { describe, expect, spyOn, test } from "bun:test";

import { type OptionalPermissionsApi, gateByOptionalPermission } from "@lib/optionalPermissions";

type PermListener = (perms: chrome.permissions.Permissions) => void;

function makePermissionsApi(initialGranted = false) {
    let granted = initialGranted;
    let containsGate: Promise<void> | undefined;
    let containsError: Error | undefined;
    const added = new Set<PermListener>();
    const removed = new Set<PermListener>();

    const api: OptionalPermissionsApi = {
        contains: async (perms) => {
            if (containsGate) await containsGate;
            if (containsError) throw containsError;
            return Boolean(perms.permissions?.includes("downloads")) && granted;
        },
        onAdded: { addListener: (cb) => added.add(cb), removeListener: (cb) => added.delete(cb) },
        onRemoved: {
            addListener: (cb) => removed.add(cb),
            removeListener: (cb) => removed.delete(cb),
        },
    };

    return {
        api,
        setContainsGate: (gate: Promise<void> | undefined) => {
            containsGate = gate;
        },
        setContainsError: (err: Error | undefined) => {
            containsError = err;
        },
        emitAdded: (perms: chrome.permissions.Permissions) => {
            if (perms.permissions?.includes("downloads")) granted = true;
            for (const cb of added) cb(perms);
        },
        emitRemoved: (perms: chrome.permissions.Permissions) => {
            if (perms.permissions?.includes("downloads")) granted = false;
            for (const cb of removed) cb(perms);
        },
        listenerCount: () => added.size + removed.size,
    };
}

describe("gateByOptionalPermission", () => {
    test("reconciles startup denied, granted (including initialGranted), rejected contains, and skips onPermissionAbsent on dispose", async () => {
        const denied = makePermissionsApi(false);
        let mounts = 0;
        let absent = 0;
        const deniedGate = gateByOptionalPermission(
            "downloads",
            {
                mount: () => {
                    mounts += 1;
                    return () => {};
                },
                onPermissionAbsent: () => {
                    absent += 1;
                },
            },
            denied.api,
        );
        await deniedGate.whenReady();
        expect({ active: deniedGate.isActive, mounts, absent }).toEqual({
            active: false,
            mounts: 0,
            absent: 1,
        });
        deniedGate.dispose();
        expect(denied.listenerCount()).toBe(0);

        const granted = makePermissionsApi(true);
        let teardowns = 0;
        mounts = 0;
        absent = 0;
        const grantedGate = gateByOptionalPermission(
            "downloads",
            {
                initialGranted: true,
                mount: () => {
                    mounts += 1;
                    return () => {
                        teardowns += 1;
                    };
                },
                onPermissionAbsent: () => {
                    absent += 1;
                },
            },
            granted.api,
        );
        expect(grantedGate.isActive).toBe(true);
        await grantedGate.whenReady();
        expect({ mounts, teardowns, absent }).toEqual({ mounts: 1, teardowns: 0, absent: 0 });
        grantedGate.dispose();
        expect({ active: grantedGate.isActive, teardowns, absent }).toEqual({
            active: false,
            teardowns: 1,
            absent: 0,
        });
        expect(granted.listenerCount()).toBe(0);

        const consoleErrorSpy = spyOn(console, "error").mockImplementation(() => {});
        try {
            const failing = makePermissionsApi(true);
            failing.setContainsError(new Error("ipc error"));
            absent = 0;
            const failingGate = gateByOptionalPermission(
                "downloads",
                {
                    mount: () => () => {},
                    onPermissionAbsent: () => {
                        absent += 1;
                    },
                },
                failing.api,
            );
            await failingGate.whenReady();
            expect({ active: failingGate.isActive, absent }).toEqual({ active: false, absent: 1 });
            failingGate.dispose();
        } finally {
            consoleErrorSpy.mockRestore();
        }
    });

    test("honors live onRemoved before startup contains resolves, ignores unrelated permissions, and deduplicates onAdded", async () => {
        const permissions = makePermissionsApi(true);
        let releaseContains!: () => void;
        permissions.setContainsGate(
            new Promise<void>((resolve) => {
                releaseContains = resolve;
            }),
        );

        let mounts = 0;
        let absent = 0;
        const gate = gateByOptionalPermission(
            "downloads",
            {
                mount: () => {
                    mounts += 1;
                    return () => {};
                },
                onPermissionAbsent: () => {
                    absent += 1;
                },
            },
            permissions.api,
        );

        permissions.emitRemoved({ permissions: ["downloads"] });
        permissions.setContainsGate(undefined);
        releaseContains();
        await gate.whenReady();

        expect({ active: gate.isActive, mounts, absent }).toEqual({
            active: false,
            mounts: 0,
            absent: 1,
        });

        permissions.emitAdded({ permissions: ["notifications"] });
        expect({ active: gate.isActive, mounts }).toEqual({ active: false, mounts: 0 });

        permissions.emitAdded({ permissions: ["downloads"] });
        permissions.emitAdded({ permissions: ["downloads"] });
        expect({ active: gate.isActive, mounts }).toEqual({ active: true, mounts: 1 });

        gate.dispose();
    });
});
