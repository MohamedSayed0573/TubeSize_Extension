import type { PageDownload } from "@app-types/types";

import type { DownloadCount } from "./downloadSizes";
import type { PatchTools } from "./patchTools";

// Serialized into blob: workers via Function.prototype.toString(), so it must
// stay self-contained and reference only its parameters and JS/DOM globals.
export function patchXhr(
    XhrCtor: typeof XMLHttpRequest | undefined,
    {
        meter: m,
        downloads,
        matchUrlProtocol: matchUrl,
        hasPositiveContentLength: hasLength,
        sizeOfBody,
    }: PatchTools,
): () => void {
    if (typeof XhrCtor !== "function") return () => undefined;
    // An ad blocker may have replaced the class with a subclass, which only inherits `send`.
    let proto = XhrCtor.prototype;
    while (proto && !Object.hasOwn(proto, "send")) proto = Object.getPrototypeOf(proto);
    if (!proto) return () => undefined;
    const desc = Object.getOwnPropertyDescriptor(proto, "send");
    const baseSend: XMLHttpRequest["send"] = desc?.value;
    if (!desc || typeof baseSend !== "function") return () => undefined;

    const httpRe = /^https?:$/;
    const bodyless = new WeakSet<XMLHttpRequest>();
    const pendingUploads = new WeakMap<XMLHttpRequest, { size: number; counted: number }>();
    // Counts what upload progress hasn't. `responseURL` stays empty when the request fails or is
    // aborted.
    function onStateChange(this: XMLHttpRequest) {
        if (!matchUrl(this.responseURL, undefined, m.base(), httpRe)) return;
        const upload = pendingUploads.get(this);
        if (!upload) return;
        pendingUploads.delete(this);
        m.addUpload(upload.size - upload.counted);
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
        const upload = { size: 0, counted: 0 };
        const onUploadProgress = (e: ProgressEvent) => {
            // A reused request keeps the listeners of its earlier uploads.
            if (pendingUploads.get(this) !== upload) return;
            const sent = Math.min(e.loaded, upload.size);
            if (sent <= upload.counted) return;
            m.addUpload(sent - upload.counted);
            upload.counted = sent;
        };
        if (sizeOfBody) {
            if (!bodyless.has(this)) upload.size = sizeOfBody(args[0]);
            pendingUploads.set(this, upload);
            this.addEventListener("readystatechange", onStateChange);
        }
        const sentAt = performance.now();
        let loaded = 0;
        let download: DownloadCount | undefined;
        let partial: PageDownload | undefined;
        const onProgress = (e: ProgressEvent) => {
            if (this.responseURL && !matchUrl(this.responseURL, undefined, m.base(), httpRe))
                return;
            const size = this.getResponseHeader("content-length");
            if (hasLength(size)) {
                // Kept because a stopped request no longer has them.
                partial = { url: this.responseURL, bytes: Math.min(e.loaded, Number(size)) };
                return;
            }
            if (e.loaded > loaded) {
                // Another site's response hides this header unless that site exposes it, and asking
                // for it alone then logs an error.
                download ??= downloads.start(
                    !this.responseURL.startsWith(`${location.origin}/`) ||
                        /^content-encoding:/im.test(this.getAllResponseHeaders()),
                    sentAt,
                );
                download.add(e.loaded - loaded);
                loaded = e.loaded;
            }
        };
        const detach = () => {
            this.removeEventListener("progress", onProgress);
            this.removeEventListener("loadend", onEnd);
            if (upload.size > 0) this.upload.removeEventListener("progress", onUploadProgress);
        };
        const onEnd = (e: ProgressEvent) => {
            // A stopped request ends with nothing loaded.
            if (partial && e.loaded === 0) m.addCancelled(partial);
            onProgress(e);
            download?.end();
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
        // Only after sending: a listener added earlier forces a CORS preflight on the page's request.
        // The browser then reports progress only if the page listens for it too.
        if (upload.size > 0) this.upload.addEventListener("progress", onUploadProgress);
    };

    return () => {
        Object.defineProperty(proto, "send", desc);
        if (openDesc) Object.defineProperty(proto, "open", openDesc);
    };
}
