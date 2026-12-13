import type { Command } from "commander";

import type { RuntimeIssue } from "../browser";
import { MediaActionSchema, type MediaElementState } from "../protocol";
import {
    call,
    formatSiBytes,
    out,
    parseNonNegativeIntOption,
    parseNonNegativeNumberOption,
    parsePositiveIntOption,
    report,
    type SetExitCode,
} from "./shared";

function formatMediaLine(el: MediaElementState): string {
    const state = el.ended ? "ended" : el.paused ? "paused" : "playing";
    const mute = el.muted ? "muted" : "unmuted";
    const dur = el.duration !== null ? `${el.duration}s` : "live/unknown";
    const dims = el.tag === "video" ? ` ${el.videoWidth}x${el.videoHeight}` : "";
    const buffered =
        el.buffered.length > 0 ? el.buffered.map(([s, e]) => `[${s}..${e}]`).join(",") : "(none)";
    const src = el.currentSrc || el.src || "(no src)";
    return (
        `<${el.tag}> #${el.index} [${state}, ${mute}] t=${el.currentTime}s/${dur}${dims} ` +
        `ready=${el.readyState} net=${el.networkState} buf=${buffered} src=${src}`
    );
}

function truncateUrl(url: string, maxLen = 96): string {
    if (url.length <= maxLen) return url;
    return `${url.slice(0, maxLen - 3)}...`;
}

export function registerInspectCommands(program: Command, setExitCode: SetExitCode): void {
    program
        .command("frames")
        .description("List all frames, child iframes, and <video>/<audio> elements on the page")
        .option("--json", "Emit JSON frame inventory", false)
        .action(async (opts: { json: boolean }) => {
            const data = await call("/frames");
            if (opts.json) {
                out(JSON.stringify(data, null, 2));
                setExitCode(0);
                return;
            }
            const frames = data.frames ?? [];
            out(`Frames (${frames.length}) on ${data.page?.url} (surface=${data.surface}):`);
            for (const f of frames) {
                const role = f.isMain ? "main" : "child";
                const namePart = f.name ? ` name=${JSON.stringify(f.name)}` : "";
                const titlePart = f.title ? ` title=${JSON.stringify(f.title)}` : "";
                const originPart = f.origin ? ` origin=${f.origin}` : "";
                out(
                    `  [${f.index}] (${role}) ${f.url || "(empty)"}${namePart}${originPart}${titlePart}`,
                );
                if (f.error) {
                    out(`      error: ${f.error}`);
                    continue;
                }
                for (const iframe of f.iframes) {
                    const attrs = [
                        iframe.sandbox !== null ? `sandbox=${JSON.stringify(iframe.sandbox)}` : "",
                        iframe.allow !== null ? `allow=${JSON.stringify(iframe.allow)}` : "",
                    ]
                        .filter(Boolean)
                        .join(" ");
                    out(`      iframe: src=${iframe.src || "(empty)"}${attrs ? ` ${attrs}` : ""}`);
                }
                for (const media of f.media) {
                    out(`      media:  ${formatMediaLine(media)}`);
                }
            }
            setExitCode(0);
        });

    program
        .command("media <action>")
        .description("Control <video>/<audio> playback (play|pause|mute|unmute|seek)")
        .option("--frame <target>", "Target iframe by 0-based index or URL/name substring")
        .option(
            "--nth <n>",
            "0-based media element index within frame",
            parseNonNegativeIntOption,
            0,
        )
        .option("--time <seconds>", "Seek target time in seconds", parseNonNegativeNumberOption)
        .option("--muted", "Mute element before calling play()", false)
        .action(
            async (
                rawAction: string,
                opts: { frame?: string; nth: number; time?: number; muted: boolean },
            ) => {
                const parsedAction = MediaActionSchema.safeParse(rawAction);
                if (!parsedAction.success) {
                    out(
                        `FAIL: Invalid media action "${rawAction}". Expected: play|pause|mute|unmute|seek.`,
                    );
                    setExitCode(1);
                    return;
                }
                if (parsedAction.data === "seek" && opts.time === undefined) {
                    out("FAIL: Action 'seek' requires --time <seconds>.");
                    setExitCode(1);
                    return;
                }
                const data = await call("/media", {
                    action: parsedAction.data,
                    frame: opts.frame,
                    nth: opts.nth,
                    time: opts.time,
                    muted: opts.muted,
                });
                const errs = (data.newIssues as RuntimeIssue[]) ?? [];
                if (data.media) {
                    out(
                        `Media ${data.media.action} [frame ${data.media.frameIndex}: ${data.media.frameUrl}] → ${formatMediaLine(data.media.element)} (newErrors=${errs.length})`,
                    );
                } else {
                    out(`Media ${parsedAction.data} completed (newErrors=${errs.length})`);
                }
                setExitCode(report(data));
            },
        );

    program
        .command("network")
        .description("Inspect recorded HTTP responses and reconcile bytes against TubeSize DB")
        .option("--filter <substr>", "Filter entries by URL, content-type, or frame URL substring")
        .option(
            "--type <resourceType>",
            "Filter entries by Playwright resourceType (fetch, xhr, media, ...)",
        )
        .option("--include-blobs", "Include blob: and data: responses in the entries table", false)
        .option("--manifests", "Include captured HLS/DASH manifest text (<= 64 KB)", false)
        .option("--clear", "Clear recorded network entries before reporting", false)
        .option(
            "--limit <n>",
            "Maximum entries to display (most recent N)",
            parsePositiveIntOption,
            50,
        )
        .option("--json", "Emit JSON network report", false)
        .action(
            async (opts: {
                filter?: string;
                type?: string;
                includeBlobs: boolean;
                manifests: boolean;
                clear: boolean;
                limit: number;
                json: boolean;
            }) => {
                const data = await call("/network", {
                    filter: opts.filter,
                    type: opts.type,
                    includeBlobs: opts.includeBlobs,
                    manifests: opts.manifests,
                    clear: opts.clear,
                    limit: opts.limit,
                });
                if (opts.json) {
                    out(JSON.stringify(data, null, 2));
                    setExitCode(0);
                    return;
                }
                const net = data.network;
                if (!net) {
                    out("No network report returned.");
                    setExitCode(1);
                    return;
                }
                const { summary, entries, totalMatched, cleared } = net;
                if (cleared) out("Cleared recorded network entries.");
                out(`Network Summary (${summary.totalRecorded} recorded, page=${data.page?.url}):`);
                out(
                    `  Wire responses:        ${summary.wireCount} (encodedBody=${formatSiBytes(summary.wireEncodedBodyTotal)}, headers=${formatSiBytes(summary.wireEncodedHeadersTotal)})`,
                );
                out(
                    `  With Content-Length:   ${summary.wireCount - summary.wireWithoutContentLengthCount} (sum=${formatSiBytes(summary.wireContentLengthSum)})`,
                );
                out(
                    `  Without Content-Len:   ${summary.wireWithoutContentLengthCount} (encodedBody=${formatSiBytes(summary.wireWithoutContentLengthBytes)})`,
                );
                out(
                    `  Ignored blob:/data::   ${summary.blobOrDataCount} (encodedBody=${formatSiBytes(summary.blobOrDataBytes)})`,
                );
                const coverageStr =
                    summary.coveragePct !== null ? `${summary.coveragePct}% of wire body` : "n/a";
                out(
                    `  TubeSize DB total:     ${formatSiBytes(summary.dbTotalBytes)} (${coverageStr})`,
                );
                const todayEntries = Object.entries(summary.dbTodayUsage);
                if (todayEntries.length > 0) {
                    const formatted = todayEntries
                        .map(([k, v]) => `${k}=${formatSiBytes(v)}`)
                        .join(", ");
                    out(`  TubeSize todayUsage:   ${formatted}`);
                }

                if (summary.topWithoutContentLength.length > 0) {
                    out("  Top wire responses without positive Content-Length:");
                    for (const item of summary.topWithoutContentLength) {
                        const enc = [
                            item.transferEncoding ? `te=${item.transferEncoding}` : "",
                            item.contentEncoding ? `ce=${item.contentEncoding}` : "",
                        ]
                            .filter(Boolean)
                            .join(" ");
                        out(
                            `    ${item.status} ${item.resourceType.padEnd(8)} ${formatSiBytes(item.encodedBodySize).padStart(10)} ${item.contentType || "-"}${enc ? ` (${enc})` : ""} ${truncateUrl(item.url)}`,
                        );
                    }
                }

                out(
                    `\nEntries (showing ${entries.length} of ${totalMatched} matched${opts.includeBlobs ? ", including blobs" : ""}):`,
                );
                for (const e of entries) {
                    const cl = e.contentLength !== null ? formatSiBytes(e.contentLength) : "-";
                    const body = formatSiBytes(e.encodedBodySize);
                    const flags = [
                        e.isBlobOrData ? "blob/data" : "",
                        e.fromServiceWorker ? "sw" : "",
                        e.contentRange ? `cr=${e.contentRange}` : "",
                        e.contentEncoding ? `ce=${e.contentEncoding}` : "",
                        e.transferEncoding ? `te=${e.transferEncoding}` : "",
                        e.reqRange ? `reqRange=${e.reqRange}` : "",
                    ]
                        .filter(Boolean)
                        .join(" ");
                    out(
                        `  ${String(e.status).padStart(3)} ${e.method.padEnd(4)} ${e.resourceType.padEnd(8)} body=${body.padStart(10)} cl=${cl.padStart(10)} ${e.contentType || "-"}${flags ? ` [${flags}]` : ""} ${truncateUrl(e.url)}`,
                    );
                    if (opts.manifests && e.manifestText !== undefined) {
                        out(
                            `    --- manifest (${Buffer.byteLength(e.manifestText, "utf8")} B) ---`,
                        );
                        for (const line of e.manifestText.split(/\r?\n/)) {
                            out(`    | ${line}`);
                        }
                        out("    --- end manifest ---");
                    }
                }
                setExitCode(0);
            },
        );
}
