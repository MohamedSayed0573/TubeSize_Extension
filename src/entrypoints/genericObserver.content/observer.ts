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
import { createUploadSizer } from "./uploadBody";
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
/** The same, for bytes the page sent. */
export const SITE_UPLOAD_EVENT = "TUBESIZE_SITE_UPLOAD";

export { hasPositiveContentLength, isCountableRequestUrl };

export interface PageUsageObserverOptions {
    /** False where background webRequest counts uploads instead. */
    countUploads: boolean;
}

export interface PageUsageObserver {
    install(): void;
    dispose(): void;
    flush(): void;
}

export function createPageUsageObserver({
    countUploads,
}: PageUsageObserverOptions): PageUsageObserver {
    let activeSession: symbol | undefined;
    let received = 0;
    let sent = 0;
    let isLeaving = false;
    let sampleRtc: (() => Promise<unknown>) | undefined;
    let commitFormUploads: (() => void) | undefined;
    const restorers: Array<() => void> = [];

    function flush() {
        const reports = [
            [SITE_USAGE_EVENT, received],
            [SITE_UPLOAD_EVENT, sent],
        ] as const;
        received = 0;
        sent = 0;
        for (const [type, detail] of reports) {
            if (detail > 0) window.dispatchEvent(new CustomEvent(type, { detail }));
        }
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
        isLeaving = true;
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
        const sizeOfBody = countUploads ? createUploadSizer(readBinaryBytes) : undefined;
        const meter: UsageMeter = {
            live,
            add: (bytes) => {
                if (!live()) return;
                received += bytes;
                if (isLeaving) flush();
            },
            addUpload: (bytes) => {
                if (!live()) return;
                sent += bytes;
                // The page's own pagehide handlers run later, and often send a last beacon.
                if (isLeaving) flush();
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
                sizeOfBody,
            ),
            patchXhr(XMLHttpRequest, meter, matchUrlProtocol, hasPositiveContentLength, sizeOfBody),
            patchWebSocket(scope, meter, matchUrlProtocol, readBinaryBytes),
        );
        if (sizeOfBody) {
            const [commit, stop] = trackFormUploads(scope, meter, sizeOfBody);
            commitFormUploads = commit;
            restorers.push(patchBeacon(meter, sizeOfBody), stop);
        }
        if (typeof scope.RTCPeerConnection === "function") {
            const [sampleAll, restore] = patchWebRtc(scope, scope.RTCPeerConnection, meter);
            sampleRtc = sampleAll;
            restorers.push(restore);
        }
        restorers.push(patchWorkers(scope, nativeSend, meter, countUploads));

        const intervalId = setInterval(() => {
            isLeaving = false;
            flushWithRtc();
        }, DEFAULT_FLUSH_INTERVAL_MS);
        restorers.push(() => clearInterval(intervalId));
        window.addEventListener("pagehide", onPageHide);
        // On `window`, so page handlers on `document` that send a last beacon run first.
        window.addEventListener("visibilitychange", onVisibilityChange);
    }

    function dispose() {
        if (!activeSession) return;
        activeSession = undefined;
        received = 0;
        sent = 0;
        isLeaving = false;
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
