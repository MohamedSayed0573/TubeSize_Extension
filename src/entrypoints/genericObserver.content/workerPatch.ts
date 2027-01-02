import type { PageDownload, Traffic } from "@app-types/types";

import { createDownloadSizer } from "./downloadSizes";
import { type FetchScope, patchFetch } from "./fetchPatch";
import { positiveNumber, type UsageMeter } from "./helpers";
import { PATCH_HELPERS, type PatchTools } from "./patchTools";
import { createUploadSizer } from "./uploadBody";
import { patchWebSocket, type WebSocketScope } from "./webSocketPatch";
import { patchXhr } from "./xhrPatch";

interface WorkerScope extends FetchScope, WebSocketScope {
    XMLHttpRequest?: typeof XMLHttpRequest;
    PerformanceObserver?: typeof PerformanceObserver;
    location?: { href: string };
    postMessage(message: unknown, transfer: Transferable[]): void;
    tsPatched?: boolean;
}

const WORKER_FUNCTIONS = {
    ...PATCH_HELPERS,
    createDownloadSizer,
    createUploadSizer,
    patchFetch,
    patchWebSocket,
    patchXhr,
};

function workerBootstrap(
    scope: WorkerScope,
    countUploads: boolean,
    functions: typeof WORKER_FUNCTIONS,
) {
    if (scope.tsPatched) return;
    scope.tsPatched = true;
    const post = (message: object) => scope.postMessage(message, []);
    post({ type: "TUBESIZE_WORKER_READY" });
    const meter: UsageMeter = {
        live: () => true,
        add: (bytes) => {
            if (bytes > 0) post({ type: "TUBESIZE_WORKER_USAGE", downloaded: bytes, uploaded: 0 });
        },
        addUpload: (bytes) => {
            if (bytes > 0) post({ type: "TUBESIZE_WORKER_USAGE", downloaded: 0, uploaded: bytes });
        },
        addCancelled: (download) => post({ type: "TUBESIZE_WORKER_CANCELLED", ...download }),
        base: () => scope.location?.href,
    };
    const tools: PatchTools = {
        ...functions,
        meter,
        downloads: functions.createDownloadSizer(meter, scope.PerformanceObserver),
        sizeOfBody: countUploads
            ? functions.createUploadSizer(functions.readBinaryBytes)
            : undefined,
    };
    functions.patchFetch(scope, tools);
    functions.patchXhr(scope.XMLHttpRequest, tools);
    functions.patchWebSocket(scope, tools);
}

function buildWorkerBootstrap(countUploads: boolean): string {
    const functions = Object.entries(WORKER_FUNCTIONS).map(([name, fn]) => `${name}:${String(fn)}`);
    return `(${String(workerBootstrap)})(self,${countUploads},{${functions.join()}})`;
}

// The page never sees these messages, so their names must not be ones a page would use itself.
function isWorkerMsg(
    data: unknown,
    type: string,
): data is Partial<Record<keyof (PageDownload & Traffic), unknown>> {
    return typeof data === "object" && data !== null && "type" in data && data.type === type;
}

function wrapBlobWorkerUrl(
    scriptURL: unknown,
    nativeSend: unknown,
    countUploads: boolean,
): string | undefined {
    try {
        if (typeof scriptURL !== "string" && !(scriptURL instanceof URL)) return undefined;
        const url = new URL(scriptURL, document.baseURI);
        // Only blob: workers are re-hosted. Same-origin http(s) workers stay native:
        // re-hosting them would fail asynchronously under worker-src CSP, after
        // construction succeeded, so the native fallback below could never run.
        if (url.protocol !== "blob:") return undefined;
        // Read synchronously: the page may revoke its blob URL right after `new Worker`.
        const xhr = new XMLHttpRequest();
        xhr.open("GET", url.href, false);
        if (typeof nativeSend === "function") Reflect.apply(nativeSend, xhr, []);
        const payload = xhr.status === 200 ? xhr.responseText : "";
        if (!payload) return undefined;
        // Inline into one blob for both classic and module workers: a wrapper
        // `import "blob:..."` fails under CSPs that allow `worker-src blob:` without `script-src blob:`.
        return URL.createObjectURL(
            new Blob([buildWorkerBootstrap(countUploads), ";\n", payload], {
                type: "text/javascript",
            }),
        );
    } catch {
        return undefined;
    }
}

export function patchWorkers(
    scope: { Worker: typeof Worker },
    nativeSend: unknown,
    m: UsageMeter,
    countUploads: boolean,
): () => void {
    const baseWorker = scope.Worker;
    const workerRefs = new Set<WeakRef<Worker>>();
    const workerRegistry = new FinalizationRegistry<WeakRef<Worker>>((ref) => {
        workerRefs.delete(ref);
    });

    const onWorkerMessage = (event: MessageEvent) => {
        const { data } = event;
        if (!m.live()) return;
        if (isWorkerMsg(data, "TUBESIZE_WORKER_CANCELLED") && typeof data.url === "string") {
            m.addCancelled({ url: data.url, bytes: positiveNumber(data.bytes) });
            event.stopImmediatePropagation();
            return;
        }
        if (!isWorkerMsg(data, "TUBESIZE_WORKER_USAGE")) return;
        m.add(positiveNumber(data.downloaded));
        m.addUpload(positiveNumber(data.uploaded));
        event.stopImmediatePropagation();
    };

    scope.Worker = new Proxy(baseWorker, {
        construct(target, args: [string | URL, WorkerOptions?], newTarget) {
            const [scriptURL, options] = args;
            const wrappedUrl = wrapBlobWorkerUrl(scriptURL, nativeSend, countUploads);
            if (wrappedUrl) {
                try {
                    const worker: Worker = Reflect.construct(
                        target,
                        [wrappedUrl, options],
                        newTarget,
                    );
                    if (worker instanceof baseWorker) {
                        worker.addEventListener("message", onWorkerMessage);
                        const ref = new WeakRef(worker);
                        workerRefs.add(ref);
                        workerRegistry.register(worker, ref, ref);
                        const onErrorOrReady = () => {
                            worker.removeEventListener("message", onReady);
                            worker.removeEventListener("error", onErrorOrReady);
                            URL.revokeObjectURL(wrappedUrl);
                        };
                        const onReady = (event: MessageEvent) => {
                            if (!isWorkerMsg(event.data, "TUBESIZE_WORKER_READY")) return;
                            event.stopImmediatePropagation();
                            onErrorOrReady();
                        };
                        worker.addEventListener("message", onReady);
                        worker.addEventListener("error", onErrorOrReady);
                        return worker;
                    }
                    URL.revokeObjectURL(wrappedUrl);
                } catch {
                    URL.revokeObjectURL(wrappedUrl);
                }
            }
            const fallback: Worker = Reflect.construct(target, args, newTarget);
            return fallback;
        },
    });

    return () => {
        scope.Worker = baseWorker;
        for (const ref of workerRefs) {
            workerRegistry.unregister(ref);
            ref.deref()?.removeEventListener("message", onWorkerMessage);
        }
        workerRefs.clear();
    };
}
