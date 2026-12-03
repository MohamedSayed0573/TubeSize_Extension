import { describe, expect, spyOn, test } from "bun:test";

import { type OptionalPermissionsApi, gateByOptionalPermission } from "@lib/optionalPermissions";

class FakePermissionsController {
    granted: boolean;
    containsGate: Promise<void> | undefined;
    containsError: Error | undefined;
    private readonly addedListeners = new Set<(perms: chrome.permissions.Permissions) => void>();
    private readonly removedListeners = new Set<(perms: chrome.permissions.Permissions) => void>();

    constructor(initialGranted = false) {
        this.granted = initialGranted;
    }

    readonly api: OptionalPermissionsApi = {
        contains: async (perms) => {
            if (this.containsGate) await this.containsGate;
            if (this.containsError) throw this.containsError;
            return Boolean(perms.permissions?.includes("downloads")) && this.granted;
        },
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

    emitAdded(perms: chrome.permissions.Permissions) {
        if (perms.permissions?.includes("downloads")) this.granted = true;
        for (const cb of this.addedListeners) cb(perms);
    }

    emitRemoved(perms: chrome.permissions.Permissions) {
        if (perms.permissions?.includes("downloads")) this.granted = false;
        for (const cb of this.removedListeners) cb(perms);
    }

    get listenerCounts() {
        return {
            added: this.addedListeners.size,
            removed: this.removedListeners.size,
        };
    }
}

describe("gateByOptionalPermission", () => {
    test("runs onPermissionAbsent and does not mount when permission is not granted at startup", async () => {
        const permissions = new FakePermissionsController(false);
        let mounts = 0;
        let absentCalls = 0;

        const gate = gateByOptionalPermission(
            "downloads",
            {
                mount: () => {
                    mounts += 1;
                    return () => {};
                },
                onPermissionAbsent: () => {
                    absentCalls += 1;
                },
            },
            permissions.api,
        );

        await gate.whenReady();

        expect(gate.isActive).toBe(false);
        expect(mounts).toBe(0);
        expect(absentCalls).toBe(1);
        expect(permissions.listenerCounts).toEqual({ added: 1, removed: 1 });

        gate.dispose();
        expect(permissions.listenerCounts).toEqual({ added: 0, removed: 0 });
    });

    test("mounts immediately when granted at startup without invoking onPermissionAbsent, and skips onPermissionAbsent on dispose", async () => {
        const permissions = new FakePermissionsController(true);
        let mounts = 0;
        let teardowns = 0;
        let absentCalls = 0;

        const gate = gateByOptionalPermission(
            "downloads",
            {
                mount: () => {
                    mounts += 1;
                    return () => {
                        teardowns += 1;
                    };
                },
                onPermissionAbsent: () => {
                    absentCalls += 1;
                },
            },
            permissions.api,
        );

        await gate.whenReady();

        expect(gate.isActive).toBe(true);
        expect(mounts).toBe(1);
        expect(teardowns).toBe(0);
        expect(absentCalls).toBe(0);

        gate.dispose();
        expect(gate.isActive).toBe(false);
        expect(teardowns).toBe(1);
        expect(absentCalls).toBe(0);
        expect(permissions.listenerCounts).toEqual({ added: 0, removed: 0 });
    });

    test("ignores unrelated permissions, avoids duplicate mounts, and honors live onRemoved before startup contains resolves", async () => {
        const permissions = new FakePermissionsController(true);
        let releaseContains!: () => void;
        permissions.containsGate = new Promise<void>((resolve) => {
            releaseContains = resolve;
        });

        let mounts = 0;
        let absentCalls = 0;
        const gate = gateByOptionalPermission(
            "downloads",
            {
                mount: () => {
                    mounts += 1;
                    return () => {};
                },
                onPermissionAbsent: () => {
                    absentCalls += 1;
                },
            },
            permissions.api,
        );

        permissions.emitRemoved({ permissions: ["downloads"] });
        permissions.containsGate = undefined;
        releaseContains();
        await gate.whenReady();

        expect(gate.isActive).toBe(false);
        expect(mounts).toBe(0);
        expect(absentCalls).toBe(1);

        permissions.emitAdded({ permissions: ["notifications"] });
        expect(gate.isActive).toBe(false);
        expect(mounts).toBe(0);

        permissions.emitAdded({ permissions: ["downloads"] });
        permissions.emitAdded({ permissions: ["downloads"] });
        expect(gate.isActive).toBe(true);
        expect(mounts).toBe(1);

        gate.dispose();
    });

    test("calls onPermissionAbsent when permissions.contains rejects", async () => {
        const consoleErrorSpy = spyOn(console, "error").mockImplementation(() => {});
        try {
            const permissions = new FakePermissionsController(true);
            permissions.containsError = new Error("permissions ipc error");
            let absentCalls = 0;

            const gate = gateByOptionalPermission(
                "downloads",
                {
                    mount: () => () => {},
                    onPermissionAbsent: () => {
                        absentCalls += 1;
                    },
                },
                permissions.api,
            );

            await gate.whenReady();

            expect(gate.isActive).toBe(false);
            expect(absentCalls).toBe(1);
            gate.dispose();
        } finally {
            consoleErrorSpy.mockRestore();
        }
    });
});
