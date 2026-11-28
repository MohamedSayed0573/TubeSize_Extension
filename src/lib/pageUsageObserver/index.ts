import { patchFetch } from "./fetchPatch";
import {
    hasPositiveContentLength,
    isCountableRequestUrl,
    matchUrlProtocol,
    readBinaryBytes,
    type UsageMeter,
} from "./helpers";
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

export interface PageUsageObserver {
    install(): void;
    dispose(): void;
    flush(): void;
}

export function createPageUsageObserver(): PageUsageObserver {
    let activeSession: symbol | undefined;
    let total = 0;
    let sampleRtc: (() => Promise<unknown>) | undefined;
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
        if (activeSession) flush();
    }

    function onVisibilityChange() {
        if (activeSession && document.visibilityState === "hidden") flushWithRtc();
    }

    function install() {
        if (activeSession) return;
        const session = Symbol();
        activeSession = session;
        const live = () => activeSession === session;
        const meter: UsageMeter = {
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
            patchFetch(scope, meter, matchUrlProtocol, hasPositiveContentLength),
            patchXhr(XMLHttpRequest, meter, matchUrlProtocol, hasPositiveContentLength),
            patchWebSocket(scope, meter, matchUrlProtocol, readBinaryBytes),
        );
        if (typeof scope.RTCPeerConnection === "function") {
            const [sampleAll, restore] = patchWebRtc(scope, scope.RTCPeerConnection, meter);
            sampleRtc = sampleAll;
            restorers.push(restore);
        }
        restorers.push(patchWorkers(scope, nativeSend, meter));

        const intervalId = setInterval(flushWithRtc, DEFAULT_FLUSH_INTERVAL_MS);
        restorers.push(() => clearInterval(intervalId));
        window.addEventListener("pagehide", onPageHide);
        document.addEventListener("visibilitychange", onVisibilityChange);
    }

    function dispose() {
        if (!activeSession) return;
        activeSession = undefined;
        total = 0;
        sampleRtc = undefined;

        window.removeEventListener("pagehide", onPageHide);
        document.removeEventListener("visibilitychange", onVisibilityChange);

        for (const restore of restorers.splice(0)) restore();
    }

    return {
        install,
        dispose,
        flush,
    };
}
