import type { hasPositiveContentLength, matchUrlProtocol, UsageMeter } from "./helpers";

// Serialized into blob: workers via Function.prototype.toString(), so it must
// stay self-contained and reference only its parameters and JS/DOM globals.
export function patchXhr(
    XhrCtor: typeof XMLHttpRequest | undefined,
    m: UsageMeter,
    matchUrl: typeof matchUrlProtocol,
    hasLength: typeof hasPositiveContentLength,
): () => void {
    if (typeof XhrCtor !== "function") return () => undefined;
    const proto = XhrCtor.prototype;
    const desc = Object.getOwnPropertyDescriptor(proto, "send");
    const baseSend: XMLHttpRequest["send"] = desc?.value;
    if (!desc || typeof baseSend !== "function") return () => undefined;

    const httpRe = /^https?:$/;
    proto.send = function (...args: Parameters<XMLHttpRequest["send"]>) {
        let loaded = 0;
        const onProgress = (e: ProgressEvent) => {
            if (
                (this.responseURL && !matchUrl(this.responseURL, undefined, m.base(), httpRe)) ||
                hasLength(this.getResponseHeader("content-length"))
            ) {
                return;
            }
            if (e.loaded > loaded) {
                m.add(e.loaded - loaded);
                loaded = e.loaded;
            }
        };
        const detach = () => {
            this.removeEventListener("progress", onProgress);
            this.removeEventListener("loadend", onEnd);
        };
        const onEnd = (e: ProgressEvent) => {
            onProgress(e);
            detach();
        };
        this.addEventListener("progress", onProgress);
        this.addEventListener("loadend", onEnd);
        try {
            Reflect.apply(baseSend, this, args);
        } catch (err) {
            detach();
            throw err;
        }
    };

    return () => Object.defineProperty(proto, "send", desc);
}
