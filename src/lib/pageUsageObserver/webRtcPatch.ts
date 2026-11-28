import { positiveNumber, type UsageMeter } from "./helpers";

type RtcStatsTier = "transport" | "candidate-pair" | "stream";

interface RtcCounterState {
    tier?: RtcStatsTier;
    counters: Map<string, { rx: number; tx: number }>;
}

interface RtcPeer {
    ref: WeakRef<RTCPeerConnection>;
    state: RtcCounterState;
    sampling: boolean;
}

export interface WebRtcScope {
    RTCPeerConnection?: typeof RTCPeerConnection;
    webkitRTCPeerConnection?: typeof RTCPeerConnection;
}

function computeRtcStatsDelta(report: RTCStatsReport, state: RtcCounterState): number {
    const rows: Array<[tier: RtcStatsTier, id: string, rx: number, tx: number]> = [];
    report.forEach((stat: unknown, key: string) => {
        if (typeof stat !== "object" || stat === null) return;
        const get = (prop: string): unknown => Reflect.get(stat, prop);
        const type = get("type");
        const tier =
            type === "transport" || type === "candidate-pair"
                ? type
                : type === "inbound-rtp" || type === "outbound-rtp" || type === "data-channel"
                  ? "stream"
                  : undefined;
        if (!tier) return;
        const rawId = get("id");
        const id = typeof rawId === "string" && rawId ? rawId : key;
        if (!id) return;
        rows.push([
            tier,
            id,
            type === "outbound-rtp" ? 0 : positiveNumber(get("bytesReceived")),
            type === "inbound-rtp" ? 0 : positiveNumber(get("bytesSent")),
        ]);
    });

    // Transport, candidate-pair and RTP/data-channel stats describe the same bytes at
    // different layers; lock onto the most complete layer the browser reports.
    state.tier ??= (["transport", "candidate-pair", "stream"] as const).find((tier) =>
        rows.some(([rowTier, , rx, tx]) => rowTier === tier && rx + tx > 0),
    );
    if (!state.tier) return 0;

    let delta = 0;
    for (const [tier, id, rx, tx] of rows) {
        if (tier !== state.tier) continue;
        const prev = state.counters.get(id) ?? { rx: 0, tx: 0 };
        if (rx > prev.rx) {
            delta += rx - prev.rx;
            prev.rx = rx;
        }
        if (tx > prev.tx) {
            delta += tx - prev.tx;
            prev.tx = tx;
        }
        state.counters.set(id, prev);
    }
    return delta;
}

export function patchWebRtc(
    scope: WebRtcScope,
    BaseRtc: typeof RTCPeerConnection,
    m: UsageMeter,
): [sampleAll: () => Promise<unknown>, restore: () => void] {
    const proto = BaseRtc.prototype;
    const closeDesc = Object.getOwnPropertyDescriptor(proto, "close");
    const baseClose: RTCPeerConnection["close"] = closeDesc?.value;
    const peers = new Set<RtcPeer>();
    const reg = new FinalizationRegistry<RtcPeer>((peer) => peers.delete(peer));

    const recordStats = (peer: RtcPeer, statsPromise: Promise<RTCStatsReport>) =>
        statsPromise
            .then((report) => {
                if (m.live()) m.add(computeRtcStatsDelta(report, peer.state));
                return undefined;
            })
            .catch(() => undefined);
    const sample = async (peer: RtcPeer) => {
        const pc = peer.ref.deref();
        if (!pc || peer.sampling) return;
        peer.sampling = true;
        await recordStats(peer, pc.getStats());
        peer.sampling = false;
    };
    const finish = (pc: RTCPeerConnection) => {
        for (const peer of peers) {
            if (peer.ref.deref() !== pc) continue;
            peers.delete(peer);
            reg.unregister(peer);
            pc.removeEventListener("connectionstatechange", onStateChange);
            void recordStats(peer, pc.getStats());
        }
    };
    function onStateChange(this: RTCPeerConnection) {
        if (this.connectionState === "closed") finish(this);
    }

    if (closeDesc && typeof baseClose === "function") {
        proto.close = function (...args: Parameters<RTCPeerConnection["close"]>) {
            finish(this);
            return Reflect.apply(baseClose, this, args);
        };
    }
    const Rtc = new Proxy(BaseRtc, {
        construct(target, args, newTarget) {
            const pc: RTCPeerConnection = Reflect.construct(target, args, newTarget);
            const peer: RtcPeer = {
                ref: new WeakRef(pc),
                state: { counters: new Map() },
                sampling: false,
            };
            peers.add(peer);
            reg.register(pc, peer, peer);
            pc.addEventListener("connectionstatechange", onStateChange);
            return pc;
        },
    });
    const syncWebkit = scope.webkitRTCPeerConnection === BaseRtc;
    scope.RTCPeerConnection = Rtc;
    if (syncWebkit) scope.webkitRTCPeerConnection = Rtc;

    return [
        () => Promise.all(Array.from(peers, (peer) => sample(peer))),
        () => {
            scope.RTCPeerConnection = BaseRtc;
            if (syncWebkit) scope.webkitRTCPeerConnection = BaseRtc;
            if (closeDesc) Object.defineProperty(proto, "close", closeDesc);
            for (const peer of peers) {
                reg.unregister(peer);
                peer.ref.deref()?.removeEventListener("connectionstatechange", onStateChange);
            }
            peers.clear();
        },
    ];
}
