import { type FetchScope, patchFetch } from "./fetchPatch";
import {
    hasPositiveContentLength,
    matchUrlProtocol,
    positiveNumber,
    readBinaryBytes,
    type UsageMeter,
} from "./helpers";
import { patchRequest } from "./requestPatch";
import { createUploadBodyReader } from "./uploadBody";
import { patchWebSocket, type WebSocketScope } from "./webSocketPatch";
import { patchXhr } from "./xhrPatch";

interface WorkerScope extends FetchScope, WebSocketScope {
    XMLHttpRequest?: typeof XMLHttpRequest;
    location?: { href: string };
    postMessage(message: unknown, transfer: Transferable[]): void;
    tsPatched?: boolean;
}

function workerBootstrap(
    scope: WorkerScope,
    countSizedUploads: boolean,
    pFetch: typeof patchFetch,
    pXhr: typeof patchXhr,
    pWs: typeof patchWebSocket,
    matchUrl: typeof matchUrlProtocol,
    hasLength: typeof hasPositiveContentLength,
    readBin: typeof readBinaryBytes,
    pRequest: typeof patchRequest,
    createBodyReader: typeof createUploadBodyReader,
) {
    if (scope.tsPatched) return;
    scope.tsPatched = true;
    const post = (message: object) => scope.postMessage(message, []);
    post({ type: "WORKER_READY" });
    const meter: UsageMeter = {
        countSizedUploads,
        live: () => true,
        add: (bytes) => {
            if (bytes > 0) post({ type: "WORKER_USAGE", bytes });
        },
        base: () => scope.location?.href,
    };
    const bodyReader = createBodyReader(countSizedUploads, readBin);
    pFetch(scope, meter, matchUrl, hasLength, pRequest, bodyReader);
    pXhr(scope.XMLHttpRequest, meter, matchUrl, hasLength, bodyReader);
    pWs(scope, meter, matchUrl, readBin);
}

function isWorkerMsg(data: unknown, type: string): data is { type: string; bytes?: unknown } {
    return typeof data === "object" && data !== null && "type" in data && data.type === type;
}

function wrapBlobWorkerUrl(
    scriptURL: unknown,
    nativeSend: unknown,
    countSizedUploads: boolean,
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
        const bootstrap = `(${String(workerBootstrap)})(self,${[countSizedUploads, patchFetch, patchXhr, patchWebSocket, matchUrlProtocol, hasPositiveContentLength, readBinaryBytes, patchRequest, createUploadBodyReader].join()})`;
        // Inline into one blob for both classic and module workers: a wrapper
        // `import "blob:..."` fails under CSPs that allow `worker-src blob:` without `script-src blob:`.
        return URL.createObjectURL(
            new Blob([bootstrap, ";\n", payload], { type: "text/javascript" }),
        );
    } catch {
        return undefined;
    }
}

export function patchWorkers(
    scope: { Worker: typeof Worker },
    nativeSend: unknown,
    m: UsageMeter,
): () => void {
    const baseWorker = scope.Worker;
    const workerRefs = new Set<WeakRef<Worker>>();
    const workerRegistry = new FinalizationRegistry<WeakRef<Worker>>((ref) => {
        workerRefs.delete(ref);
    });

    const onWorkerMessage = (event: MessageEvent) => {
        if (!m.live() || !isWorkerMsg(event.data, "WORKER_USAGE")) return;
        event.stopImmediatePropagation();
        m.add(positiveNumber(event.data.bytes));
    };

    scope.Worker = new Proxy(baseWorker, {
        construct(target, args: [string | URL, WorkerOptions?], newTarget) {
            const [scriptURL, options] = args;
            const wrappedUrl = wrapBlobWorkerUrl(scriptURL, nativeSend, m.countSizedUploads);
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
                            if (!isWorkerMsg(event.data, "WORKER_READY")) return;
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
