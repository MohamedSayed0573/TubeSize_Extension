import { GlobalRegistrator } from "@happy-dom/global-registrator";

export const DEFAULT_TEST_URL = "https://www.youtube.com/watch?v=I82j7AzMU80";

// happy-dom's Response reads bodies through its own public getter. Tests that depend on how a
// browser splits, locks and cancels a body need the real one.
export const NativeResponse = globalThis.Response;

// Nothing in a test may reach the internet. happy-dom would otherwise open clicked links for real,
// and Playwright looks for source maps with a synchronous request that starts a process.
GlobalRegistrator.register({
    url: DEFAULT_TEST_URL,
    settings: {
        fetch: {
            interceptor: {
                beforeAsyncRequest: async ({ window }) =>
                    new window.Response(null, { status: 404, statusText: "Not Found" }),
                beforeSyncRequest: ({ request, window }) => ({
                    status: 404,
                    statusText: "Not Found",
                    ok: false,
                    url: request.url,
                    redirected: false,
                    headers: new window.Headers(),
                    body: null,
                }),
            },
        },
    },
});
