import { matchUrlProtocol, type UsageMeter } from "./helpers";
import type { UploadSizer } from "./uploadBody";

export function patchBeacon(m: UsageMeter, sizeOfBody: UploadSizer): () => void {
    const proto = Navigator.prototype;
    const desc = Object.getOwnPropertyDescriptor(proto, "sendBeacon");
    const baseSend: Navigator["sendBeacon"] = desc?.value;
    if (!desc || typeof baseSend !== "function") return () => undefined;

    proto.sendBeacon = function (...args: Parameters<Navigator["sendBeacon"]>) {
        const isQueued = Reflect.apply(baseSend, this, args);
        try {
            if (isQueued && matchUrlProtocol(undefined, args[0], m.base(), /^https?:$/)) {
                m.add(sizeOfBody(args[1]));
            }
        } catch {
            // The page passed an object with a throwing `url`. The beacon itself was sent.
        }
        return isQueued;
    };

    return () => Object.defineProperty(proto, "sendBeacon", desc);
}
