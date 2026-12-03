export type OptionalPermission = "downloads";

export interface OptionalPermissionsApi {
    contains?: (permissions: chrome.permissions.Permissions) => Promise<boolean>;
    request?: (permissions: chrome.permissions.Permissions) => Promise<boolean>;
    remove?: (permissions: chrome.permissions.Permissions) => Promise<boolean>;
    onAdded?: Pick<typeof chrome.permissions.onAdded, "addListener" | "removeListener">;
    onRemoved?: Pick<typeof chrome.permissions.onRemoved, "addListener" | "removeListener">;
}

export interface PermissionGateHandlers {
    mount: () => (() => void | Promise<void>) | undefined;
    onInactive?: () => void | Promise<void>;
}

export interface PermissionGate {
    readonly isActive: boolean;
    whenReady(): Promise<void>;
    whenIdle(): Promise<void>;
    dispose(): void;
}

function toPermissionRequest(permission: OptionalPermission): chrome.permissions.Permissions {
    return { permissions: [permission] };
}

function hasOptionalPermissionIn(
    perms: chrome.permissions.Permissions,
    permission: OptionalPermission,
): boolean {
    return perms.permissions?.includes(permission) ?? false;
}

export async function hasOptionalPermission(
    permission: OptionalPermission,
    permissionsApi: OptionalPermissionsApi | undefined = chrome.permissions,
): Promise<boolean> {
    if (!permissionsApi?.contains) return false;
    return await permissionsApi.contains(toPermissionRequest(permission));
}

export function requestOptionalPermission(
    permission: OptionalPermission,
    permissionsApi: OptionalPermissionsApi | undefined = chrome.permissions,
): Promise<boolean> {
    if (!permissionsApi?.request) return Promise.resolve(false);
    return permissionsApi.request(toPermissionRequest(permission));
}

export async function removeOptionalPermission(
    permission: OptionalPermission,
    permissionsApi: OptionalPermissionsApi | undefined = chrome.permissions,
): Promise<boolean> {
    if (!permissionsApi?.remove) return false;
    return await permissionsApi.remove(toPermissionRequest(permission));
}

export function watchOptionalPermission(
    permission: OptionalPermission,
    onChange: (granted: boolean) => void,
    permissionsApi: OptionalPermissionsApi | undefined = chrome.permissions,
): () => void {
    const onAddedEvent = permissionsApi?.onAdded;
    const onRemovedEvent = permissionsApi?.onRemoved;
    if (!onAddedEvent || !onRemovedEvent) {
        return () => {};
    }

    const onAdded = (perms: chrome.permissions.Permissions) => {
        if (hasOptionalPermissionIn(perms, permission)) onChange(true);
    };
    const onRemoved = (perms: chrome.permissions.Permissions) => {
        if (hasOptionalPermissionIn(perms, permission)) onChange(false);
    };

    onAddedEvent.addListener(onAdded);
    onRemovedEvent.addListener(onRemoved);

    return () => {
        onAddedEvent.removeListener(onAdded);
        onRemovedEvent.removeListener(onRemoved);
    };
}

export function gateByOptionalPermission(
    permission: OptionalPermission,
    handlers: PermissionGateHandlers,
    permissionsApi: OptionalPermissionsApi | undefined = chrome.permissions,
): PermissionGate {
    let cleanup: (() => void | Promise<void>) | undefined;
    let isDisposed = false;
    let hasLiveEvent = false;
    let desiredGranted: boolean | undefined;
    let inFlight: Promise<void> | undefined;

    function trackAsyncStep(step: Promise<void>, errorMessage: string) {
        const tracked = step
            .catch((err) => {
                console.error(errorMessage, err);
            })
            .finally(() => {
                if (inFlight === tracked) {
                    inFlight = undefined;
                }
                if (!isDisposed && desiredGranted !== undefined) {
                    const next = desiredGranted;
                    desiredGranted = undefined;
                    reconcile(next);
                }
            });
        inFlight = tracked;
    }

    function runInactiveCleanup() {
        if (!handlers.onInactive) return;
        try {
            const result = handlers.onInactive();
            if (result instanceof Promise) {
                trackAsyncStep(
                    result,
                    `Failed to clean up inactive optional "${permission}" state:`,
                );
            }
        } catch (err) {
            console.error(`Failed to clean up inactive optional "${permission}" state:`, err);
        }
    }

    function reconcile(granted: boolean) {
        if (isDisposed) return;

        if (!granted) {
            const activeCleanup = cleanup;
            cleanup = undefined;

            if (activeCleanup) {
                try {
                    const teardownResult = activeCleanup();
                    if (teardownResult instanceof Promise) {
                        trackAsyncStep(
                            (async () => {
                                try {
                                    await teardownResult;
                                } catch (err) {
                                    console.error(
                                        `Failed to tear down optional "${permission}" handler:`,
                                        err,
                                    );
                                }
                                if (!isDisposed && handlers.onInactive) {
                                    await handlers.onInactive();
                                }
                            })(),
                            `Failed to clean up inactive optional "${permission}" state:`,
                        );
                        return;
                    }
                } catch (err) {
                    console.error(`Failed to tear down optional "${permission}" handler:`, err);
                }
            }

            if (inFlight) {
                desiredGranted = false;
                return;
            }
            runInactiveCleanup();
            return;
        }

        if (inFlight) {
            desiredGranted = true;
            return;
        }
        if (cleanup) return;
        cleanup = handlers.mount();
    }

    const unwatchPermission = watchOptionalPermission(
        permission,
        (granted) => {
            hasLiveEvent = true;
            reconcile(granted);
        },
        permissionsApi,
    );

    async function waitForInFlight(): Promise<void> {
        const pending = inFlight;
        if (!pending) return;
        await pending;
        await waitForInFlight();
    }

    const readyPromise: Promise<void> = permissionsApi?.contains
        ? (async () => {
              let granted = false;
              try {
                  granted = await hasOptionalPermission(permission, permissionsApi);
              } catch (err) {
                  console.error(`Failed to check optional "${permission}" permission:`, err);
              }
              if (!isDisposed && !hasLiveEvent) {
                  reconcile(granted);
              }
              await waitForInFlight();
          })()
        : (async () => {
              reconcile(false);
              await waitForInFlight();
          })();

    return {
        get isActive() {
            return cleanup !== undefined;
        },
        whenReady() {
            return readyPromise;
        },
        async whenIdle() {
            await readyPromise;
            await waitForInFlight();
        },
        dispose() {
            if (isDisposed) return;
            isDisposed = true;
            desiredGranted = undefined;
            unwatchPermission();
            const activeCleanup = cleanup;
            cleanup = undefined;
            if (activeCleanup) {
                try {
                    const teardownResult = activeCleanup();
                    if (teardownResult instanceof Promise) {
                        void teardownResult.catch((err) => {
                            console.error(
                                `Failed to tear down optional "${permission}" handler:`,
                                err,
                            );
                        });
                    }
                } catch (err) {
                    console.error(`Failed to tear down optional "${permission}" handler:`, err);
                }
            }
        },
    };
}
