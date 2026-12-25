import type { hasPositiveContentLength, matchUrlProtocol, UsageMeter } from "./helpers";
import type { patchRequest, RequestScope } from "./requestPatch";
import type { UploadBodyReader } from "./uploadBody";

export interface FetchScope extends RequestScope {
    fetch?: typeof fetch;
}

// Serialized into blob: workers via Function.prototype.toString(), so it must
// stay self-contained and reference only its parameters and JS/DOM globals.
export function patchFetch(
    scope: FetchScope,
    m: UsageMeter,
    matchUrl: typeof matchUrlProtocol,
    hasLength: typeof hasPositiveContentLength,
    pRequest: typeof patchRequest,
    bodyReader: UploadBodyReader,
): () => void {
    const baseFetch = scope.fetch;
    if (typeof baseFetch !== "function") return () => undefined;

    const httpRe = /^https?:$/;
    const requests = pRequest(scope, bodyReader);
    const readers = new Set<ReadableStreamDefaultReader<Uint8Array>>();
    scope.fetch = Object.assign(async (...args: Parameters<typeof fetch>) => {
        const [input, pageInit] = args;
        const [init, uploadedBytes] = requests.measure(input, pageInit);
        const pending = Reflect.apply(baseFetch, scope, init === pageInit ? args : [input, init]);
        // A keepalive request may outlive the page, so do not wait for a response to count it.
        const isKeepalive = [pageInit, input].some(
            (value) => value && typeof value === "object" && Reflect.get(value, "keepalive"),
        );
        if (isKeepalive && matchUrl(undefined, input, m.base(), httpRe)) m.add(uploadedBytes());
        const response = await pending;
        if (!m.live() || !matchUrl(response.url, input, m.base(), httpRe)) return response;
        if (!isKeepalive) m.add(uploadedBytes());
        if (hasLength(response.headers.get("content-length"))) return response;
        const reader = response.clone().body?.getReader();
        if (reader) {
            readers.add(reader);
            void (async () => {
                for (;;) {
                    // eslint-disable-next-line no-await-in-loop -- streaming response chunks must be read sequentially
                    const { done, value } = await reader.read();
                    if (done || !m.live()) break;
                    m.add(value.byteLength);
                }
            })()
                .catch((err: unknown) => {
                    if (!(err instanceof Error && err.name === "AbortError")) {
                        console.error(err);
                    }
                })
                .finally(() => readers.delete(reader));
        }
        return response;
    }, baseFetch);

    return () => {
        scope.fetch = baseFetch;
        requests.restore();
        for (const r of readers) void r.cancel().catch(() => undefined);
        readers.clear();
    };
}
