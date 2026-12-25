import { matchUrlProtocol, type UsageMeter } from "./helpers";
import type { UploadBodyReader } from "./uploadBody";

export function patchBeacon(m: UsageMeter, bodyReader: UploadBodyReader): () => void {
    const proto = Navigator.prototype;
    const desc = Object.getOwnPropertyDescriptor(proto, "sendBeacon");
    const baseSend: Navigator["sendBeacon"] = desc?.value;
    if (!desc || typeof baseSend !== "function") return () => undefined;

    proto.sendBeacon = function (...args: Parameters<Navigator["sendBeacon"]>) {
        const isQueued = Reflect.apply(baseSend, this, args);
        if (isQueued && matchUrlProtocol(undefined, args[0], m.base(), /^https?:$/)) {
            m.add(bodyReader.sizeOf(args[1]));
        }
        return isQueued;
    };

    return () => Object.defineProperty(proto, "sendBeacon", desc);
}
