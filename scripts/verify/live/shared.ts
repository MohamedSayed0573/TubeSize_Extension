export const RELATIVE_TOLERANCE = 0.03; // Tight enough to catch SI-vs-IEC (7.4%+) or missing audio, allows 2-decimal SI rounding.
export const ABSOLUTE_FLOOR_BYTES = 50_000;

const SI_MULTIPLIERS: Record<string, number> = {
    B: 1,
    KB: 1_000,
    MB: 1_000_000,
    GB: 1_000_000_000,
    TB: 1_000_000_000_000,
};

export const PROBE_TIMEOUT_MS = 10_000;

export function toSiBytes(value: number, unit: string): number {
    return value * (SI_MULTIPLIERS[unit] ?? 1);
}

export function formatSiBytes(bytes: number): string {
    if (bytes < 1_000) return `${Math.round(bytes)} B`;
    if (bytes < 1_000_000) return `${(bytes / 1_000).toFixed(2)} KB`;
    if (bytes < 1_000_000_000) return `${(bytes / 1_000_000).toFixed(2)} MB`;
    return `${(bytes / 1_000_000_000).toFixed(2)} GB`;
}

export function assertWithinTolerance(opts: {
    label: string;
    actualBytes: number;
    expectedBytes: number;
    tolerance?: number;
}): number {
    const tolerance = opts.tolerance ?? RELATIVE_TOLERANCE;
    const diff = Math.abs(opts.actualBytes - opts.expectedBytes);
    const relError = opts.expectedBytes > 0 ? diff / opts.expectedBytes : 0;
    if (diff > ABSOLUTE_FLOOR_BYTES && relError > tolerance) {
        throw new Error(
            `${opts.label} size mismatch: popup showed ${formatSiBytes(opts.actualBytes)}, ground truth is ${formatSiBytes(opts.expectedBytes)} (${(relError * 100).toFixed(1)}% diff > ${(tolerance * 100).toFixed(0)}% tolerance)`,
        );
    }
    return relError;
}

export async function probeDirectHttpSize(url: string): Promise<number | undefined> {
    try {
        const head = await fetch(url, {
            method: "HEAD",
            signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
        });
        if (head.ok) {
            const len = Number(head.headers.get("content-length"));
            if (Number.isFinite(len) && len > 0) return len;
        }
    } catch {
        // Fall through to Range probe.
    }
    try {
        const range = await fetch(url, {
            headers: { Range: "bytes=0-0" },
            signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
        });
        await range.body?.cancel();
        if (range.status === 206) {
            const total = Number(range.headers.get("content-range")?.split("/", 2)[1]);
            if (Number.isFinite(total) && total > 0) return total;
        }
        const len = Number(range.headers.get("content-length"));
        if (Number.isFinite(len) && len > 0) return len;
    } catch {
        // Independent probe failed.
    }
    return undefined;
}
