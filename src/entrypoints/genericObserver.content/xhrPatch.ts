import type { hasPositiveContentLength, matchUrlProtocol, UsageMeter } from "./helpers";
import type { UploadSizer } from "./uploadBody";

// Serialized into blob: workers via Function.prototype.toString(), so it must
// stay self-contained and reference only its parameters and JS/DOM globals.
export function patchXhr(
    XhrCtor: typeof XMLHttpRequest | undefined,
    m: UsageMeter,
    matchUrl: typeof matchUrlProtocol,
    hasLength: typeof hasPositiveContentLength,
    sizeOfBody: UploadSizer | undefined,
): () => void {
    if (typeof XhrCtor !== "function") return () => undefined;
    const proto = XhrCtor.prototype;
    const desc = Object.getOwnPropertyDescriptor(proto, "send");
    const baseSend: XMLHttpRequest["send"] = desc?.value;
    if (!desc || typeof baseSend !== "function") return () => undefined;

    const httpRe = /^https?:$/;
    const bodyless = new WeakSet<XMLHttpRequest>();
    const pendingUploads = new WeakMap<XMLHttpRequest, number>();
    // `responseURL` stays empty when the request fails or is aborted. Upload progress would tell how
    // much was sent, but listening for it forces a CORS preflight on the page's request.
    function onStateChange(this: XMLHttpRequest) {
        if (!matchUrl(this.responseURL, undefined, m.base(), httpRe)) return;
        m.addUpload(pendingUploads.get(this) ?? 0);
        pendingUploads.delete(this);
    }
    const openDesc = Object.getOwnPropertyDescriptor(proto, "open");
    const baseOpen: unknown = openDesc?.value;
    if (sizeOfBody && typeof baseOpen === "function") {
        proto.open = function (...args: unknown[]) {
            const wasBodyless = bodyless.has(this);
            const [method] = args;
            // Before opening, because that fires `readystatechange`, where a page may already send.
            // Converting any other object to a string may run page code, so its body is not counted.
            if (typeof method !== "string" || /^(?:get|head)$/i.test(method)) bodyless.add(this);
            else bodyless.delete(this);
            try {
                Reflect.apply(baseOpen, this, args);
            } catch (err) {
                if (wasBodyless) bodyless.add(this);
                else bodyless.delete(this);
                throw err;
            }
        };
    }
    proto.send = function (...args: Parameters<XMLHttpRequest["send"]>) {
        const inFlight = pendingUploads.get(this);
        if (sizeOfBody) {
            pendingUploads.set(this, bodyless.has(this) ? 0 : sizeOfBody(args[0]));
            this.addEventListener("readystatechange", onStateChange);
        }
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
            // A second `send` is refused while the first is still on its way.
            if (inFlight === undefined) pendingUploads.delete(this);
            else pendingUploads.set(this, inFlight);
            throw err;
        }
    };

    return () => {
        Object.defineProperty(proto, "send", desc);
        if (openDesc) Object.defineProperty(proto, "open", openDesc);
    };
}
