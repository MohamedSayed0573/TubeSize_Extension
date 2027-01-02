import type { UsageMeter } from "./helpers";

/**
 * Reports how much of a response the page had read when it stopped the download. The background
 * counts a response with a `Content-Length` only once it is complete.
 */
// Serialized into blob: workers via Function.prototype.toString(), so it must
// stay self-contained and reference only its parameters and JS/DOM globals.
export function watchCancelledFetch(response: Response, m: UsageMeter): void {
    // The page reads unpacked bytes, which say nothing about how much was downloaded.
    if (response.headers.has("content-encoding")) return;
    const { url } = response;
    const size = Number(response.headers.get("content-length"));
    let readBytes = 0;
    let isOver = false;
    const report = () => {
        if (isOver || readBytes === 0) return;
        isOver = true;
        // Another site can hide that its response was compressed, but this gives it away.
        if (readBytes <= size) m.addCancelled({ url, bytes: readBytes });
    };

    const watchReader = (
        reader: ReadableStreamDefaultReader<Uint8Array> | ReadableStreamBYOBReader,
    ) => {
        const baseRead: unknown = Reflect.get(reader, "read");
        const baseCancel: unknown = Reflect.get(reader, "cancel");
        const baseReleaseLock: unknown = Reflect.get(reader, "releaseLock");
        if (
            typeof baseRead !== "function" ||
            typeof baseCancel !== "function" ||
            typeof baseReleaseLock !== "function"
        ) {
            return;
        }
        // Releasing the reader makes its promises fail, but the download goes on.
        let isReleased = false;
        const reportUnlessReleased = () => {
            if (!isReleased) report();
        };
        const methods = {
            read: (...args: unknown[]) => {
                const result: Promise<ReadableStreamReadResult<Uint8Array>> = Reflect.apply(
                    baseRead,
                    reader,
                    args,
                );
                result.then(({ done, value }) => {
                    readBytes += value?.byteLength ?? 0;
                    if (done) isOver = true;
                    return undefined;
                }, reportUnlessReleased);
                return result;
            },
            cancel: (...args: unknown[]): unknown => {
                reportUnlessReleased();
                return Reflect.apply(baseCancel, reader, args);
            },
            releaseLock: () => {
                Reflect.apply(baseReleaseLock, reader, []);
                isReleased = true;
            },
        };
        for (const [name, value] of Object.entries(methods)) {
            Object.defineProperty(reader, name, { configurable: true, writable: true, value });
        }
        // An aborted request fails here even if the page never reads again.
        reader.closed.catch(reportUnlessReleased);
    };

    let watchedBody: ReadableStream<Uint8Array> | undefined;
    Object.defineProperty(response, "body", {
        configurable: true,
        // Only once the page asks, so that other responses keep the browser's fast path.
        get() {
            const body: ReadableStream<Uint8Array> | null = Reflect.get(
                Object.getPrototypeOf(response),
                "body",
                response,
            );
            if (!body || body === watchedBody) return body;
            watchedBody = body;
            const baseGetReader: unknown = Reflect.get(body, "getReader");
            if (typeof baseGetReader !== "function") return body;
            Object.defineProperty(body, "getReader", {
                configurable: true,
                writable: true,
                value: (...args: unknown[]) => {
                    const reader = Reflect.apply(baseGetReader, body, args);
                    watchReader(reader);
                    return reader;
                },
            });
            return body;
        },
    });
}
