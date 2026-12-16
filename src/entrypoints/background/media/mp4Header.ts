export type Mp4TrackRole = "video" | "audio" | "muxed";

export type Mp4HeaderInfo = {
    role?: Mp4TrackRole;
    durationSeconds?: number;
    width?: number;
    height?: number;
};

const CONTAINER_BOXES = new Set(["moov", "trak", "mdia", "mvex"]);

function readBoxType(bytes: Uint8Array, offset: number): string {
    return String.fromCharCode(
        bytes[offset]!,
        bytes[offset + 1]!,
        bytes[offset + 2]!,
        bytes[offset + 3]!,
    );
}

function readUint64(view: DataView, offset: number): number {
    const high = view.getUint32(offset);
    const low = view.getUint32(offset + 4);
    return high * 2 ** 32 + low;
}

function readTimescaleDuration(
    view: DataView,
    body: number,
    boxEnd: number,
): { timescale: number; durationSeconds?: number } | undefined {
    if (body + 20 > boxEnd) return undefined;
    const version = view.getUint8(body);
    let timescale = 0;
    let duration = 0;
    if (version === 1 && body + 32 <= boxEnd) {
        timescale = view.getUint32(body + 20);
        duration = readUint64(view, body + 24);
    } else if (version === 0) {
        timescale = view.getUint32(body + 12);
        duration = view.getUint32(body + 16);
    } else {
        return undefined;
    }
    return {
        timescale,
        ...(timescale > 0 && duration > 0 ? { durationSeconds: duration / timescale } : undefined),
    };
}

// Parses standard ISO BMFF init boxes (ftyp/moov/mvhd/mvex>mehd/trak>tkhd/mdia>mdhd+hdlr)
// from a small prefix buffer (typically 4 KB) to identify track role, duration, and dimensions.
export function parseMp4Header(bytes: Uint8Array): Mp4HeaderInfo | undefined {
    if (bytes.byteLength < 8) return undefined;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

    let hasMp4Box = false;
    let mvhdTimescale = 0;
    let mvhdDuration: number | undefined;
    let mehdDuration: number | undefined;
    let mdhdDuration: number | undefined;
    let hasVideo = false;
    let hasAudio = false;
    let width: number | undefined;
    let height: number | undefined;

    function walk(start: number, end: number, depth: number) {
        let offset = start;
        while (offset + 8 <= end) {
            let size = view.getUint32(offset);
            const type = readBoxType(bytes, offset + 4);
            let headerSize = 8;
            if (size === 1) {
                if (offset + 16 > end) break;
                size = readUint64(view, offset + 8);
                headerSize = 16;
            } else if (size === 0) {
                size = end - offset;
            }
            if (size < headerSize) break;
            if (depth === 0 && (type === "ftyp" || type === "moov")) {
                hasMp4Box = true;
            }

            const boxEnd = offset + size;
            if (boxEnd > end) {
                // Descend into truncated containers so early metadata boxes (tkhd/mdhd/hdlr/mehd) still parse.
                if (CONTAINER_BOXES.has(type)) {
                    walk(offset + headerSize, end, depth + 1);
                }
                break;
            }

            const body = offset + headerSize;
            if (CONTAINER_BOXES.has(type)) {
                walk(body, boxEnd, depth + 1);
            } else if (type === "mvhd") {
                const parsed = readTimescaleDuration(view, body, boxEnd);
                if (parsed) {
                    mvhdTimescale = parsed.timescale;
                    if (parsed.durationSeconds !== undefined) mvhdDuration = parsed.durationSeconds;
                }
            } else if (type === "mehd" && body + 8 <= boxEnd) {
                const version = bytes[body]!;
                const duration =
                    version === 1 && body + 12 <= boxEnd
                        ? readUint64(view, body + 4)
                        : version === 0
                          ? view.getUint32(body + 4)
                          : 0;
                if (mvhdTimescale > 0 && duration > 0) {
                    mehdDuration = duration / mvhdTimescale;
                }
            } else if (type === "mdhd" && mdhdDuration === undefined) {
                mdhdDuration = readTimescaleDuration(view, body, boxEnd)?.durationSeconds;
            } else if (type === "hdlr" && body + 12 <= boxEnd) {
                const handler = readBoxType(bytes, body + 8);
                if (handler === "vide") hasVideo = true;
                else if (handler === "soun") hasAudio = true;
            } else if (type === "tkhd") {
                const version = bytes[body]!;
                const dimOffset = version === 1 ? body + 88 : version === 0 ? body + 76 : -1;
                if (dimOffset >= 0 && dimOffset + 8 <= boxEnd) {
                    const w = view.getUint32(dimOffset) >>> 16;
                    const h = view.getUint32(dimOffset + 4) >>> 16;
                    if (w > 0 && h > 0) {
                        width = w;
                        height = h;
                    }
                }
            }

            offset = boxEnd;
        }
    }

    walk(0, bytes.byteLength, 0);
    if (!hasMp4Box) return undefined;

    const role: Mp4TrackRole | undefined =
        hasVideo && hasAudio ? "muxed" : hasVideo ? "video" : hasAudio ? "audio" : undefined;
    const durationSeconds = mehdDuration ?? mvhdDuration ?? mdhdDuration;

    return {
        ...(role ? { role } : undefined),
        ...(durationSeconds && Number.isFinite(durationSeconds) && durationSeconds > 0
            ? { durationSeconds }
            : undefined),
        ...(width ? { width } : undefined),
        ...(height ? { height } : undefined),
    };
}
