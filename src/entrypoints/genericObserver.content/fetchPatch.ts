import type { PatchTools } from "./patchTools";
import type { RequestScope } from "./requestPatch";

export interface FetchScope extends RequestScope {
    fetch?: typeof fetch;
    ReadableStream: typeof ReadableStream;
}

// Serialized into blob: workers via Function.prototype.toString(), so it must
// stay self-contained and reference only its parameters and JS/DOM globals.
export function patchFetch(
    scope: FetchScope,
    {
        meter: m,
        downloads,
        matchUrlProtocol: matchUrl,
        hasPositiveContentLength: hasLength,
        watchCancelledFetch: watchCancelled,
        patchRequest: pRequest,
        sizeOfBody,
    }: PatchTools,
): () => void {
    const baseFetch = scope.fetch;
    if (typeof baseFetch !== "function") return () => undefined;

    const httpRe = /^https?:$/;
    const requests = sizeOfBody && pRequest(scope, sizeOfBody);
    const PageStream = scope.ReadableStream;
    const readers = new Set<ReadableStreamDefaultReader<Uint8Array>>();

    // clone() splits a download in two, and the browser stops it only once both halves are
    // cancelled. Pass the page's cancel on to our half, or the download runs to its end.
    function linkCancel(response: Response, cancelOurs: () => void) {
        const baseClone = response.clone.bind(response);
        let pageBody: ReadableStream<Uint8Array> | undefined;
        let isCloned = false;

        const readNativeBody = (): ReadableStream<Uint8Array<ArrayBuffer>> =>
            Reflect.get(Object.getPrototypeOf(response), "body", response);

        // Touches the native body only once the page reads, so that checking `response.body`
        // does not lock out `response.json()`.
        function createPageBody() {
            let reader: ReadableStreamDefaultReader<Uint8Array<ArrayBuffer>> | undefined;
            return new PageStream({
                type: "bytes",
                async pull(controller) {
                    reader ??= readNativeBody().getReader();
                    const { done, value } = await reader.read();
                    if (!done) {
                        controller.enqueue(value);
                        return;
                    }
                    controller.close();
                    controller.byobRequest?.respond(0);
                },
                cancel(reason) {
                    // A clone made by the page still downloads the rest, so keep counting.
                    if (!isCloned) cancelOurs();
                    return (reader ?? readNativeBody()).cancel(reason);
                },
            });
        }

        Object.defineProperties(response, {
            body: { configurable: true, get: () => (pageBody ??= createPageBody()) },
            clone: {
                configurable: true,
                writable: true,
                value: () => {
                    isCloned = true;
                    return baseClone();
                },
            },
        });
    }

    scope.fetch = Object.assign(async (...args: Parameters<typeof fetch>) => {
        const [input, init] = args;
        const sentAt = performance.now();
        const pending = Reflect.apply(baseFetch, scope, args);
        // After the browser has read the page's objects, so that a getter answers it first.
        const upload = requests?.measure(input, init);
        // A keepalive request may outlive the page, so do not wait for a response to count it.
        // Browsers refuse to send one with a body over 64 KiB.
        const countsNow =
            upload?.isKeepalive &&
            upload.bytes > 0 &&
            upload.bytes <= 65_536 &&
            matchUrl(undefined, input, m.base(), httpRe);
        if (countsNow) m.addUpload(upload.bytes);
        const response = await pending;
        if (!m.live() || !matchUrl(response.url, input, m.base(), httpRe)) return response;
        if (upload && !countsNow) m.addUpload(upload.bytes);
        if (hasLength(response.headers.get("content-length"))) {
            watchCancelled(response, m);
            return response;
        }
        const reader = response.clone().body?.getReader();
        if (reader) {
            readers.add(reader);
            linkCancel(response, () => void reader.cancel().catch(() => undefined));
            // Another site's response hides this header unless that site exposes it.
            const mayBeCompressed =
                response.type === "cors" || response.headers.has("content-encoding");
            const download = downloads.start(mayBeCompressed, sentAt);
            void (async () => {
                for (;;) {
                    // eslint-disable-next-line no-await-in-loop -- streaming response chunks must be read sequentially
                    const { done, value } = await reader.read();
                    if (done || !m.live()) break;
                    download.add(value.byteLength);
                }
            })()
                .catch((err: unknown) => {
                    if (!(err instanceof Error && err.name === "AbortError")) {
                        console.error(err);
                    }
                })
                .finally(() => {
                    readers.delete(reader);
                    download.end();
                });
        }
        return response;
    }, baseFetch);

    return () => {
        scope.fetch = baseFetch;
        requests?.restore();
        for (const r of readers) void r.cancel().catch(() => undefined);
        readers.clear();
    };
}
