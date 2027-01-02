import type { UsageMeter } from "./helpers";
import type { UploadSizer } from "./uploadBody";

export function patchBeacon(m: UsageMeter, sizeOfBody: UploadSizer): () => void {
    const proto = Navigator.prototype;
    const desc = Object.getOwnPropertyDescriptor(proto, "sendBeacon");
    const baseSend: Navigator["sendBeacon"] = desc?.value;
    if (!desc || typeof baseSend !== "function") return () => undefined;

    proto.sendBeacon = function (...args: Parameters<Navigator["sendBeacon"]>) {
        const isQueued = Reflect.apply(baseSend, this, args);
        // Browsers refuse a beacon to anything but http(s), so a queued one needs no URL check.
        if (isQueued) m.addUpload(sizeOfBody(args[1]));
        return isQueued;
    };

    return () => Object.defineProperty(proto, "sendBeacon", desc);
}
