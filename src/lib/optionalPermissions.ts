export type OptionalPermission = "downloads";

interface OptionalPermissionsApi {
    contains?: (permissions: chrome.permissions.Permissions) => Promise<boolean>;
    request?: (permissions: chrome.permissions.Permissions) => Promise<boolean>;
    remove?: (permissions: chrome.permissions.Permissions) => Promise<boolean>;
    onAdded?: Pick<typeof chrome.permissions.onAdded, "addListener" | "removeListener">;
    onRemoved?: Pick<typeof chrome.permissions.onRemoved, "addListener" | "removeListener">;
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
