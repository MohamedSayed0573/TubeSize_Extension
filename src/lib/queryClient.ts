import { QueryClient, type DefaultOptions } from "@tanstack/react-query";

/**
 * Creates a QueryClient configured for MV3 extension UIs.
 *
 * Extension queries and mutations talk to local browser APIs (storage, tabs,
 * background IPC), so `networkMode: "always"` prevents TanStack Query from
 * pausing local reads/writes when `navigator.onLine` is false.
 */
export function createAppQueryClient(defaultOptions?: DefaultOptions): QueryClient {
    return new QueryClient({
        defaultOptions: {
            ...defaultOptions,
            queries: {
                networkMode: "always",
                ...defaultOptions?.queries,
            },
            mutations: {
                networkMode: "always",
                ...defaultOptions?.mutations,
            },
        },
    });
}
