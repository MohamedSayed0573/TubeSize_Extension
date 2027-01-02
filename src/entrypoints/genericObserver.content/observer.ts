import type { PageDownload, Traffic } from "@app-types/types";

import { patchBeacon } from "./beaconPatch";
import { createDownloadSizer } from "./downloadSizes";
import { patchFetch } from "./fetchPatch";
import { trackFormUploads } from "./formUploads";
import {
    hasPositiveContentLength,
    isCountableRequestUrl,
    readBinaryBytes,
    type UsageMeter,
} from "./helpers";
import { PATCH_HELPERS, type PatchTools } from "./patchTools";
import { createUploadSizer } from "./uploadBody";
import { patchWebRtc, type WebRtcScope } from "./webRtcPatch";
import { patchWebSocket } from "./webSocketPatch";
import { patchWorkers } from "./workerPatch";
import { patchXhr } from "./xhrPatch";

const DEFAULT_FLUSH_INTERVAL_MS = 3000;

// Window-level CustomEvent carrying a `Traffic` object as `detail`. Unlike
// window.postMessage (an async task), dispatchEvent runs the ISOLATED-world
// usageBridge listener synchronously, so the final pagehide flush is relayed before
// a closing tab tears down the document. Chromium copies `detail` into the other world,
// and Firefox Xrays let it read plain number properties.
export const SITE_USAGE_EVENT = "TUBESIZE_SITE_USAGE";
// Carries a `PageDownload` whose request stopped early.
export const CANCELLED_DOWNLOAD_EVENT = "TUBESIZE_CANCELLED_DOWNLOAD";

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
    let downloaded = 0;
    let uploaded = 0;
    let isLeaving = false;
    let sampleRtc: (() => Promise<unknown>) | undefined;
    let commitFormUploads: (() => void) | undefined;
    let releaseDownloads: (() => void) | undefined;
    const restorers: Array<() => void> = [];

    function flush() {
        if (downloaded === 0 && uploaded === 0) return;
        const detail: Traffic = { downloaded, uploaded };
        downloaded = 0;
        uploaded = 0;
        window.dispatchEvent(new CustomEvent(SITE_USAGE_EVENT, { detail }));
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
        releaseDownloads?.();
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
                downloaded += bytes;
                if (isLeaving) flush();
            },
            addUpload: (bytes) => {
                if (!live()) return;
                uploaded += bytes;
                // The page's own pagehide handlers run later, and often send a last beacon.
                if (isLeaving) flush();
            },
            addCancelled: (detail: PageDownload) => {
                if (live())
                    window.dispatchEvent(new CustomEvent(CANCELLED_DOWNLOAD_EVENT, { detail }));
            },
            base: () => document.baseURI,
        };

        const scope = globalThis as typeof globalThis & WebRtcScope;
        const downloads = createDownloadSizer(meter, scope.PerformanceObserver);
        releaseDownloads = () => downloads.release();
        const tools: PatchTools = { ...PATCH_HELPERS, meter, downloads, sizeOfBody };
        const nativeSend: unknown = Reflect.get(XMLHttpRequest.prototype, "send");
        restorers.push(
            patchFetch(scope, tools),
            patchXhr(XMLHttpRequest, tools),
            patchWebSocket(scope, tools),
            () => downloads.stop(),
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
        downloaded = 0;
        uploaded = 0;
        isLeaving = false;
        sampleRtc = undefined;
        commitFormUploads = undefined;
        releaseDownloads = undefined;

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
