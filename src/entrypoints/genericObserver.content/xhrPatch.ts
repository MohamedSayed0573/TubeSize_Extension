import type { hasPositiveContentLength, matchUrlProtocol, UsageMeter } from "./helpers";
import type { UploadBodyReader } from "./uploadBody";

// Serialized into blob: workers via Function.prototype.toString(), so it must
// stay self-contained and reference only its parameters and JS/DOM globals.
export function patchXhr(
    XhrCtor: typeof XMLHttpRequest | undefined,
    m: UsageMeter,
    matchUrl: typeof matchUrlProtocol,
    hasLength: typeof hasPositiveContentLength,
    bodyReader: UploadBodyReader,
): () => void {
    if (typeof XhrCtor !== "function") return () => undefined;
    const proto = XhrCtor.prototype;
    const desc = Object.getOwnPropertyDescriptor(proto, "send");
    const baseSend: XMLHttpRequest["send"] = desc?.value;
    if (!desc || typeof baseSend !== "function") return () => undefined;

    const httpRe = /^https?:$/;
    const bodyless = new WeakSet<XMLHttpRequest>();
    const openDesc = Object.getOwnPropertyDescriptor(proto, "open");
    const baseOpen: unknown = openDesc?.value;
    if (typeof baseOpen === "function") {
        proto.open = function (...args: unknown[]) {
            if (/^(?:get|head)$/i.test(String(args[0]))) bodyless.add(this);
            else bodyless.delete(this);
            Reflect.apply(baseOpen, this, args);
        };
    }
    proto.send = function (...args: Parameters<XMLHttpRequest["send"]>) {
        const uploadBytes = bodyless.has(this) ? 0 : bodyReader.sizeOf(args[0]);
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
            // Empty when the request failed or was aborted. Upload progress would tell how much
            // was sent, but listening for it forces a CORS preflight on the page's request.
            if (this.responseURL && matchUrl(this.responseURL, undefined, m.base(), httpRe)) {
                m.add(uploadBytes);
            }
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

    return () => {
        Object.defineProperty(proto, "send", desc);
        if (openDesc) Object.defineProperty(proto, "open", openDesc);
    };
}
