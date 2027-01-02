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
    // An ad blocker may have replaced the class with a subclass, whose `send` may block a request.
    // Patch the browser's own class, which only sees what is really sent.
    let proto: XMLHttpRequest | undefined;
    for (let owner = XhrCtor.prototype; owner; owner = Object.getPrototypeOf(owner)) {
        if (Object.hasOwn(owner, "send")) proto = owner;
    }
    if (!proto) return () => undefined;
    const desc = Object.getOwnPropertyDescriptor(proto, "send");
    const baseSend: XMLHttpRequest["send"] = desc?.value;
    if (!desc || typeof baseSend !== "function") return () => undefined;

    const httpRe = /^https?:$/;
    const bodyless = new WeakSet<XMLHttpRequest>();
    /** The latest `send` of each object. */
    const requests = new WeakMap<
        XMLHttpRequest,
        { size: number; counted: number; detach: () => void }
    >();
    // Counts what upload progress hasn't. `responseURL` stays empty when the request fails or is
    // aborted.
    function onStateChange(this: XMLHttpRequest) {
        if (!matchUrl(this.responseURL, undefined, m.base(), httpRe)) return;
        const request = requests.get(this);
        if (!request || request.counted === request.size) return;
        m.addUpload(request.size - request.counted);
        request.counted = request.size;
    }
    const openDesc = Object.getOwnPropertyDescriptor(proto, "open");
    const baseOpen: unknown = openDesc?.value;
    if (typeof baseOpen === "function") {
        proto.open = function (...args: unknown[]) {
            // A page often sends again from a handler that runs before ours. An upload listener left
            // from before would then force a CORS preflight, and the others would count bytes twice.
            requests.get(this)?.detach();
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
        const inFlight = requests.get(this);
        const onUploadProgress = (e: ProgressEvent) => {
            const sent = Math.min(e.loaded, request.size);
            if (sent <= request.counted) return;
            m.addUpload(sent - request.counted);
            request.counted = sent;
        };
        const sentAt = performance.now();
        let loaded = 0;
        let download: DownloadCount | undefined;
        let partial: PageDownload | undefined;
        // Asking for this header alone logs an error when another site hides it.
        const saysCompressed = () => /^content-encoding:/im.test(this.getAllResponseHeaders());
        const onProgress = (e: ProgressEvent) => {
            // Chromium can still report the response that the page stopped by opening this request.
            if (this.readyState < 3) return;
            if (this.responseURL && !matchUrl(this.responseURL, undefined, m.base(), httpRe))
                return;
            const size = this.getResponseHeader("content-length");
            if (hasLength(size)) {
                // Kept because a stopped request no longer has them. Progress of a compressed
                // response is mostly in unpacked bytes, which say nothing about what was downloaded.
                if (e.loaded > 0) {
                    partial =
                        saysCompressed() || e.loaded > Number(size)
                            ? undefined
                            : { url: this.responseURL, bytes: e.loaded };
                }
                return;
            }
            if (e.loaded > loaded) {
                // Another site's response hides that header unless that site exposes it.
                download ??= downloads.start(
                    !this.responseURL.startsWith(`${location.origin}/`) || saysCompressed(),
                    sentAt,
                );
                download.add(e.loaded - loaded);
                loaded = e.loaded;
            }
        };
        const detach = () => {
            const isComplete = this.readyState === 4 && this.status !== 0;
            if (partial && !isComplete) m.addCancelled(partial);
            partial = undefined;
            download?.end();
            this.removeEventListener("progress", onProgress);
            this.removeEventListener("loadend", onEnd);
            if (request.size > 0) this.upload.removeEventListener("progress", onUploadProgress);
        };
        const onEnd = (e: ProgressEvent) => {
            onProgress(e);
            detach();
        };
        const request = {
            size: sizeOfBody && !bodyless.has(this) ? sizeOfBody(args[0]) : 0,
            counted: 0,
            detach,
        };
        requests.set(this, request);
        if (request.size > 0) this.addEventListener("readystatechange", onStateChange);
        this.addEventListener("progress", onProgress);
        this.addEventListener("loadend", onEnd);
        try {
            Reflect.apply(baseSend, this, args);
        } catch (err) {
            detach();
            // A second `send` is refused while the first is still on its way.
            if (inFlight === undefined) requests.delete(this);
            else requests.set(this, inFlight);
            throw err;
        }
        // Only after sending: a listener added earlier forces a CORS preflight on the page's request.
        // The browser then reports progress only if the page listens for it too.
        // A synchronous request has ended by now, and the page may have sent the next one.
        if (requests.get(this) === request && request.counted < request.size) {
            this.upload.addEventListener("progress", onUploadProgress);
        }
    };

    return () => {
        Object.defineProperty(proto, "send", desc);
        if (openDesc) Object.defineProperty(proto, "open", openDesc);
    };
}
