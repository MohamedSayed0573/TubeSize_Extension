import type { hasPositiveContentLength, matchUrlProtocol, UsageMeter } from "./helpers";

export interface FetchScope {
    fetch?: typeof fetch;
}

// Serialized into blob: workers via Function.prototype.toString(), so it must
// stay self-contained and reference only its parameters and JS/DOM globals.
export function patchFetch(
    scope: FetchScope,
    m: UsageMeter,
    matchUrl: typeof matchUrlProtocol,
    hasLength: typeof hasPositiveContentLength,
): () => void {
    const baseFetch = scope.fetch;
    if (typeof baseFetch !== "function") return () => undefined;

    const httpRe = /^https?:$/;
    const readers = new Set<ReadableStreamDefaultReader<Uint8Array>>();
    scope.fetch = Object.assign(async (...args: Parameters<typeof fetch>) => {
        const response = await Reflect.apply(baseFetch, scope, args);
        if (
            !m.live() ||
            !matchUrl(response.url, args[0], m.base(), httpRe) ||
            hasLength(response.headers.get("content-length"))
        ) {
            return response;
        }
        const reader = response.clone().body?.getReader();
        if (reader) {
            readers.add(reader);
            void (async () => {
                for (;;) {
                    // oxlint-disable-next-line no-await-in-loop -- streaming response chunks must be read sequentially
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
        for (const r of readers) void r.cancel().catch(() => undefined);
        readers.clear();
    };
}
