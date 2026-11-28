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
    scope.fetch = Object.assign(async (...args: Parameters<typeof fetch>) => {
        const response = await Reflect.apply(baseFetch, scope, args);
        const { body } = response;
        if (
            !m.live() ||
            !body ||
            response.bodyUsed ||
            !matchUrl(response.url, args[0], m.base(), httpRe) ||
            hasLength(response.headers.get("content-length"))
        ) {
            return response;
        }
        const reader = body.getReader();
        const stream = new ReadableStream<Uint8Array>(
            {
                async pull(controller) {
                    const { done, value } = await reader.read();
                    if (done) {
                        controller.close();
                        return;
                    }
                    if (m.live()) m.add(value.byteLength);
                    controller.enqueue(value);
                },
                cancel(reason) {
                    return reader.cancel(reason);
                },
            },
            { highWaterMark: 0 },
        );
        const wrapped = new Response(stream, response);
        Object.defineProperties(wrapped, {
            url: { value: response.url },
            redirected: { value: response.redirected },
            type: { value: response.type },
        });
        return wrapped;
    }, baseFetch);

    return () => {
        scope.fetch = baseFetch;
    };
}
