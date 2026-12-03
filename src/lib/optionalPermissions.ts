export type OptionalPermission = "downloads";

export interface OptionalPermissionsApi {
    contains?: (permissions: chrome.permissions.Permissions) => Promise<boolean>;
    onAdded?: Pick<typeof chrome.permissions.onAdded, "addListener" | "removeListener">;
    onRemoved?: Pick<typeof chrome.permissions.onRemoved, "addListener" | "removeListener">;
}

export interface PermissionGateHandlers {
    mount: () => (() => void) | undefined;
    onPermissionAbsent?: () => void;
    initialGranted?: boolean;
}

export interface PermissionGate {
    readonly isActive: boolean;
    whenReady(): Promise<void>;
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

/**
 * Prompts the user to grant `permission`.
 *
 * Kept intentionally non-`async` so `chrome.permissions.request(...)` executes
 * synchronously inside the caller's click handler, preserving the user-gesture
 * activation required by Firefox and Chromium.
 */
export function requestOptionalPermission(permission: OptionalPermission): Promise<boolean> {
    if (!chrome.permissions?.request) return Promise.resolve(false);
    return chrome.permissions.request(toPermissionRequest(permission));
}

export async function removeOptionalPermission(permission: OptionalPermission): Promise<boolean> {
    if (!chrome.permissions?.remove) return false;
    return await chrome.permissions.remove(toPermissionRequest(permission));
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
    let cleanup: (() => void) | undefined;
    let isDisposed = false;
    let hasLiveEvent = false;

    function reconcile(granted: boolean) {
        if (isDisposed) return;
        if (granted) {
            if (!cleanup) cleanup = handlers.mount();
            return;
        }
        cleanup?.();
        cleanup = undefined;
        handlers.onPermissionAbsent?.();
    }

    // Attach listeners synchronously so MV3 wakeups and live changes before `contains()` resolves are never missed.
    if (handlers.initialGranted) {
        reconcile(true);
    }
    const unwatchPermission = watchOptionalPermission(
        permission,
        (granted) => {
            hasLiveEvent = true;
            reconcile(granted);
        },
        permissionsApi,
    );

    const readyPromise = (async () => {
        let granted = false;
        if (permissionsApi?.contains) {
            try {
                granted = await hasOptionalPermission(permission, permissionsApi);
            } catch (err) {
                console.error(`Failed to check optional "${permission}" permission:`, err);
            }
        }
        if (!isDisposed && !hasLiveEvent) {
            reconcile(granted);
        }
    })();

    return {
        get isActive() {
            return cleanup !== undefined;
        },
        whenReady() {
            return readyPromise;
        },
        dispose() {
            if (isDisposed) return;
            isDisposed = true;
            unwatchPermission();
            cleanup?.();
            cleanup = undefined;
        },
    };
}
