import { patchBeacon } from "./beaconPatch";
import { patchFetch } from "./fetchPatch";
import { trackFormUploads } from "./formUploads";
import {
    hasPositiveContentLength,
    isCountableRequestUrl,
    matchUrlProtocol,
    readBinaryBytes,
    type UsageMeter,
} from "./helpers";
import { patchRequest } from "./requestPatch";
import { createUploadBodyReader } from "./uploadBody";
import { patchWebRtc, type WebRtcScope } from "./webRtcPatch";
import { patchWebSocket } from "./webSocketPatch";
import { patchWorkers } from "./workerPatch";
import { patchXhr } from "./xhrPatch";

const DEFAULT_FLUSH_INTERVAL_MS = 3000;

// Window-level CustomEvent carrying a primitive byte count as `detail`. Unlike
// window.postMessage (an async task), dispatchEvent runs the ISOLATED-world
// usageBridge listener synchronously, so the final pagehide flush is relayed before
// a closing tab tears down the document. A primitive `detail` crosses worlds and
// Firefox Xrays unchanged.
export const SITE_USAGE_EVENT = "TUBESIZE_SITE_USAGE";

export { hasPositiveContentLength, isCountableRequestUrl };

export interface PageUsageObserverOptions {
    /** Count uploads that declare a Content-Length too, not just streamed ones. */
    countSizedUploads: boolean;
}

export interface PageUsageObserver {
    install(): void;
    dispose(): void;
    flush(): void;
}

export function createPageUsageObserver({
    countSizedUploads,
}: PageUsageObserverOptions): PageUsageObserver {
    let activeSession: symbol | undefined;
    let total = 0;
    let sampleRtc: (() => Promise<unknown>) | undefined;
    let commitFormUploads: (() => void) | undefined;
    const restorers: Array<() => void> = [];

    function flush() {
        if (total === 0) return;
        const bytes = total;
        total = 0;
        window.dispatchEvent(new CustomEvent(SITE_USAGE_EVENT, { detail: bytes }));
    }

    function flushWithRtc() {
        const session = activeSession;
        flush();
        if (!session || !sampleRtc) return;
        void sampleRtc().then(() => {
            if (activeSession === session) flush();
            return undefined;
        });
    }

    function onPageHide() {
        if (!activeSession) return;
        commitFormUploads?.();
        flush();
    }

    function onVisibilityChange() {
        if (activeSession && document.visibilityState === "hidden") flushWithRtc();
    }

    function install() {
        if (activeSession) return;
        const session = Symbol();
        activeSession = session;
        const live = () => activeSession === session;
        const bodyReader = createUploadBodyReader(countSizedUploads, readBinaryBytes);
        const meter: UsageMeter = {
            countSizedUploads,
            live,
            add: (bytes) => {
                if (live()) total += bytes;
            },
            base: () => document.baseURI,
        };

        const scope = globalThis as typeof globalThis & WebRtcScope;
        const nativeSend: unknown = Object.getOwnPropertyDescriptor(
            XMLHttpRequest.prototype,
            "send",
        )?.value;
        restorers.push(
            patchFetch(
                scope,
                meter,
                matchUrlProtocol,
                hasPositiveContentLength,
                patchRequest,
                bodyReader,
            ),
            patchXhr(XMLHttpRequest, meter, matchUrlProtocol, hasPositiveContentLength, bodyReader),
            patchWebSocket(scope, meter, matchUrlProtocol, readBinaryBytes),
        );
        if (countSizedUploads) {
            const [commit, stop] = trackFormUploads(scope, meter, bodyReader);
            commitFormUploads = commit;
            restorers.push(patchBeacon(meter, bodyReader), stop);
        }
        if (typeof scope.RTCPeerConnection === "function") {
            const [sampleAll, restore] = patchWebRtc(scope, scope.RTCPeerConnection, meter);
            sampleRtc = sampleAll;
            restorers.push(restore);
        }
        restorers.push(patchWorkers(scope, nativeSend, meter));

        const intervalId = setInterval(flushWithRtc, DEFAULT_FLUSH_INTERVAL_MS);
        restorers.push(() => clearInterval(intervalId));
        window.addEventListener("pagehide", onPageHide);
        // On `window`, so page handlers on `document` that send a last beacon run first.
        window.addEventListener("visibilitychange", onVisibilityChange);
    }

    function dispose() {
        if (!activeSession) return;
        activeSession = undefined;
        total = 0;
        sampleRtc = undefined;
        commitFormUploads = undefined;

        window.removeEventListener("pagehide", onPageHide);
        window.removeEventListener("visibilitychange", onVisibilityChange);

        for (const restore of restorers.splice(0)) restore();
    }

    return {
        install,
        dispose,
        flush,
    };
}
