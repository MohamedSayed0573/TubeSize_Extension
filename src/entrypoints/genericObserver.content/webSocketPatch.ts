import type { matchUrlProtocol, readBinaryBytes, UsageMeter } from "./helpers";

export interface WebSocketScope {
    WebSocket?: typeof WebSocket;
}

// Serialized into blob: workers via Function.prototype.toString(), so it must
// stay self-contained and reference only its parameters and JS/DOM globals.
export function patchWebSocket(
    scope: WebSocketScope,
    m: UsageMeter,
    matchUrl: typeof matchUrlProtocol,
    readBin: typeof readBinaryBytes,
): () => void {
    const BaseWs = scope.WebSocket;
    if (typeof BaseWs !== "function") return () => undefined;

    const wsRe = /^(?:wss?|https?):$/;
    let enc: TextEncoder | undefined;
    const utf8Bytes = (text: string) =>
        text ? (enc ??= new TextEncoder()).encode(text).byteLength : 0;
    const proto = BaseWs.prototype;
    const sendDesc = Object.getOwnPropertyDescriptor(proto, "send");
    const baseSend: WebSocket["send"] = sendDesc?.value;
    if (sendDesc && typeof baseSend === "function") {
        proto.send = function (...args: Parameters<WebSocket["send"]>) {
            if (
                this.readyState !== 1 ||
                !args.length ||
                !matchUrl(this.url, undefined, m.base(), wsRe)
            ) {
                Reflect.apply(baseSend, this, args);
                return;
            }
            const raw: unknown = args[0];
            const bin = readBin(raw);
            if (bin !== undefined) {
                Reflect.apply(baseSend, this, args);
                m.addUpload(bin);
                return;
            }
            const text = typeof raw === "string" ? raw : String(raw);
            Reflect.apply(baseSend, this, [text]);
            m.addUpload(utf8Bytes(text));
        };
    }

    const detachers = new Set<() => void>();
    const reg = new FinalizationRegistry<() => void>((fn) => detachers.delete(fn));
    const onMsg = (e: MessageEvent) => {
        const d: unknown = e.data;
        m.add(readBin(d) ?? (typeof d === "string" ? utf8Bytes(d) : 0));
    };
    scope.WebSocket = new Proxy(BaseWs, {
        construct(target, args, newTarget) {
            const ws: WebSocket = Reflect.construct(target, args, newTarget);
            if (matchUrl(ws.url, args[0], m.base(), wsRe)) {
                const ref = new WeakRef(ws);
                const detach = () => {
                    reg.unregister(detach);
                    const cur = ref.deref();
                    cur?.removeEventListener("message", onMsg);
                    cur?.removeEventListener("close", detach);
                    detachers.delete(detach);
                };
                ws.addEventListener("message", onMsg);
                ws.addEventListener("close", detach, { once: true });
                detachers.add(detach);
                reg.register(ws, detach, detach);
            }
            return ws;
        },
    });

    return () => {
        scope.WebSocket = BaseWs;
        if (sendDesc) Object.defineProperty(proto, "send", sendDesc);
        for (const fn of detachers) fn();
    };
}
