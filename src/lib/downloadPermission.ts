export const DOWNLOADS_PERMISSION: chrome.permissions.Permissions = {
    permissions: ["downloads"],
};

export function hasDownloadsPermissionIn(perms: chrome.permissions.Permissions): boolean {
    return perms.permissions?.includes("downloads") ?? false;
}

export async function hasDownloadsPermission(): Promise<boolean> {
    if (!chrome.permissions?.contains) return false;
    return await chrome.permissions.contains(DOWNLOADS_PERMISSION);
}

export function requestDownloadsPermission(): Promise<boolean> {
    if (!chrome.permissions?.request) return Promise.resolve(false);
    return chrome.permissions.request(DOWNLOADS_PERMISSION);
}

export async function removeDownloadsPermission(): Promise<boolean> {
    if (!chrome.permissions?.remove) return false;
    return await chrome.permissions.remove(DOWNLOADS_PERMISSION);
}

export function watchDownloadsPermission(onChange: (granted: boolean) => void): () => void {
    const permissionsApi = chrome.permissions;
    if (!permissionsApi?.onAdded || !permissionsApi?.onRemoved) {
        return () => {};
    }

    const onAdded = (perms: chrome.permissions.Permissions) => {
        if (hasDownloadsPermissionIn(perms)) onChange(true);
    };
    const onRemoved = (perms: chrome.permissions.Permissions) => {
        if (hasDownloadsPermissionIn(perms)) onChange(false);
    };

    permissionsApi.onAdded.addListener(onAdded);
    permissionsApi.onRemoved.addListener(onRemoved);

    return () => {
        permissionsApi.onAdded.removeListener(onAdded);
        permissionsApi.onRemoved.removeListener(onRemoved);
    };
}
