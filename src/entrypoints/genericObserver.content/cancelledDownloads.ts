import type { UsageMeter } from "./helpers";

/**
 * Reports how much of a response the page had read when it stopped the download. The background
 * counts a response with a `Content-Length` only once it is complete.
 */
// Serialized into blob: workers via Function.prototype.toString(), so it must
// stay self-contained and reference only its parameters and JS/DOM globals.
export function watchCancelledFetch(response: Response, m: UsageMeter): void {
    const { url } = response;
    const size = Number(response.headers.get("content-length"));
    let readBytes = 0;
    let isReported = false;
    const report = () => {
        if (isReported || readBytes === 0) return;
        isReported = true;
        // The page reads unpacked bytes, which can be more than were downloaded.
        m.addCancelled({ url, bytes: Math.min(readBytes, size) });
    };

    const watchReader = (
        reader: ReadableStreamDefaultReader<Uint8Array> | ReadableStreamBYOBReader,
    ) => {
        const baseRead: unknown = Reflect.get(reader, "read");
        const baseCancel: unknown = Reflect.get(reader, "cancel");
        if (typeof baseRead !== "function" || typeof baseCancel !== "function") return;
        const methods = {
            read: (...args: unknown[]) => {
                const result: Promise<ReadableStreamReadResult<Uint8Array>> = Reflect.apply(
                    baseRead,
                    reader,
                    args,
                );
                result.then(({ value }) => {
                    readBytes += value?.byteLength ?? 0;
                    return undefined;
                }, report);
                return result;
            },
            cancel: (...args: unknown[]): unknown => {
                report();
                return Reflect.apply(baseCancel, reader, args);
            },
        };
        for (const [name, value] of Object.entries(methods)) {
            Object.defineProperty(reader, name, { configurable: true, writable: true, value });
        }
        // An aborted request fails here even if the page never reads again. Releasing the reader
        // fails with a TypeError, and the download goes on.
        reader.closed.catch((err: unknown) => {
            if (!(err instanceof TypeError)) report();
        });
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
