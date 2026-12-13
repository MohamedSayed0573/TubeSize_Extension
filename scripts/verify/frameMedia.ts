import type { Frame, Page } from "@playwright/test";

import type { FrameInfo, MediaElementState, MediaRequest } from "./protocol";

export interface FrameMatchCandidate {
    url: string;
    name: string;
}

function formatAvailableFrames(frames: readonly FrameMatchCandidate[]): string {
    if (frames.length === 0) return "(none)";
    return frames
        .map((f, idx) => {
            const namePart = f.name ? ` name=${JSON.stringify(f.name)}` : "";
            return `[${idx}] ${f.url || "(empty)"}${namePart}`;
        })
        .join("; ");
}

/**
 * Resolve a `--frame` target (non-negative integer index or case-insensitive URL/name substring)
 * against a list of frames. Throws a descriptive error listing available frames when unmatched.
 */
export function matchFrameTarget<T extends FrameMatchCandidate>(
    frames: readonly T[],
    target: string,
): { frame: T; index: number } {
    const trimmed = target.trim();
    if (!trimmed) {
        throw new Error(`Empty --frame target. Available frames: ${formatAvailableFrames(frames)}`);
    }

    if (/^\d+$/.test(trimmed)) {
        const index = Number(trimmed);
        const match = frames[index];
        if (match) return { frame: match, index };
        throw new Error(
            `Frame index ${index} out of range (0..${Math.max(0, frames.length - 1)}). Available frames: ${formatAvailableFrames(frames)}`,
        );
    }

    const needle = trimmed.toLowerCase();
    for (let index = 0; index < frames.length; index++) {
        const candidate = frames[index]!;
        if (
            candidate.url.toLowerCase().includes(needle) ||
            candidate.name.toLowerCase().includes(needle)
        ) {
            return { frame: candidate, index };
        }
    }

    throw new Error(
        `No frame matched "${trimmed}". Available frames: ${formatAvailableFrames(frames)}`,
    );
}

export function resolveTargetFrame(page: Page, target: string): { frame: Frame; index: number } {
    const frames = page.frames();
    const candidates = frames.map((frame) => ({
        frame,
        url: frame.url(),
        name: frame.name(),
    }));
    const matched = matchFrameTarget(candidates, target);
    return { frame: matched.frame.frame, index: matched.index };
}

function safeOrigin(url: string): string {
    try {
        const parsed = new URL(url);
        return parsed.origin === "null" ? "" : parsed.origin;
    } catch {
        return "";
    }
}

export async function inspectFrames(page: Page): Promise<FrameInfo[]> {
    const frames = page.frames();
    const mainFrame = page.mainFrame();
    const results: FrameInfo[] = [];

    for (let index = 0; index < frames.length; index++) {
        const frame = frames[index]!;
        const url = frame.url();
        const name = frame.name();
        const isMain = frame === mainFrame;
        const origin = safeOrigin(url);

        if (frame.isDetached()) {
            results.push({
                index,
                isMain,
                name,
                url,
                origin,
                title: "",
                iframes: [],
                media: [],
                error: "Frame is detached",
            });
            continue;
        }

        try {
            const detail = await frame.evaluate(() => {
                const iframeEls: HTMLIFrameElement[] = [];
                const mediaEls: HTMLMediaElement[] = [];
                const stack: (Document | ShadowRoot)[] = [document];
                while (stack.length > 0) {
                    const root = stack.pop()!;
                    for (const el of root.querySelectorAll("iframe")) {
                        iframeEls.push(el);
                    }
                    for (const el of root.querySelectorAll("video, audio")) {
                        mediaEls.push(el as HTMLMediaElement);
                    }
                    const all = root.querySelectorAll("*");
                    for (let i = all.length - 1; i >= 0; i--) {
                        const sr = all[i]?.shadowRoot;
                        if (sr) stack.push(sr);
                    }
                }

                const iframes = iframeEls.map((iframe) => ({
                    src: iframe.getAttribute("src") ?? iframe.src ?? "",
                    sandbox: iframe.getAttribute("sandbox"),
                    allow: iframe.getAttribute("allow"),
                }));

                const media = mediaEls.map((el, idx) => {
                    const buffered: [number, number][] = [];
                    for (let i = 0; i < el.buffered.length; i++) {
                        buffered.push([
                            Math.round(el.buffered.start(i) * 1000) / 1000,
                            Math.round(el.buffered.end(i) * 1000) / 1000,
                        ]);
                    }
                    const isVideo = el.tagName.toLowerCase() === "video";
                    const tag: "video" | "audio" = isVideo ? "video" : "audio";
                    return {
                        index: idx,
                        tag,
                        src: el.getAttribute("src") ?? "",
                        currentSrc: el.currentSrc ?? "",
                        paused: el.paused,
                        ended: el.ended,
                        muted: el.muted,
                        currentTime: Number.isFinite(el.currentTime)
                            ? Math.round(el.currentTime * 1000) / 1000
                            : 0,
                        duration: Number.isFinite(el.duration)
                            ? Math.round(el.duration * 1000) / 1000
                            : null,
                        readyState: el.readyState,
                        networkState: el.networkState,
                        videoWidth: isVideo ? (el as HTMLVideoElement).videoWidth : 0,
                        videoHeight: isVideo ? (el as HTMLVideoElement).videoHeight : 0,
                        buffered,
                    };
                });

                return {
                    title: document.title ?? "",
                    iframes,
                    media,
                };
            });

            results.push({
                index,
                isMain,
                name,
                url,
                origin,
                title: detail.title,
                iframes: detail.iframes,
                media: detail.media,
            });
        } catch (err) {
            results.push({
                index,
                isMain,
                name,
                url,
                origin,
                title: "",
                iframes: [],
                media: [],
                error: err instanceof Error ? err.message : String(err),
            });
        }
    }

    return results;
}

async function runMediaActionInFrame(
    frame: Frame,
    req: MediaRequest,
): Promise<{ found: true; element: MediaElementState } | { found: false; count: number }> {
    return await frame.evaluate(
        async (opts: {
            action: MediaRequest["action"];
            nth: number;
            time?: number;
            muted: boolean;
        }) => {
            const media: HTMLMediaElement[] = [];
            const visit = (root: Document | ShadowRoot) => {
                for (const el of root.querySelectorAll("video, audio")) {
                    media.push(el as HTMLMediaElement);
                }
                for (const el of root.querySelectorAll("*")) {
                    if (el.shadowRoot) visit(el.shadowRoot);
                }
            };
            visit(document);

            const el = media[opts.nth];
            if (!el) return { found: false as const, count: media.length };

            switch (opts.action) {
                case "play": {
                    if (opts.muted) el.muted = true;
                    await el.play();
                    break;
                }
                case "pause": {
                    el.pause();
                    break;
                }
                case "mute": {
                    el.muted = true;
                    break;
                }
                case "unmute": {
                    el.muted = false;
                    break;
                }
                case "seek": {
                    if (typeof opts.time === "number" && Number.isFinite(opts.time)) {
                        el.currentTime = opts.time;
                    }
                    break;
                }
            }

            const buffered: [number, number][] = [];
            for (let i = 0; i < el.buffered.length; i++) {
                buffered.push([
                    Math.round(el.buffered.start(i) * 1000) / 1000,
                    Math.round(el.buffered.end(i) * 1000) / 1000,
                ]);
            }
            const isVideo = el.tagName.toLowerCase() === "video";
            const tag: "video" | "audio" = isVideo ? "video" : "audio";

            return {
                found: true as const,
                element: {
                    index: opts.nth,
                    tag,
                    src: el.getAttribute("src") ?? "",
                    currentSrc: el.currentSrc ?? "",
                    paused: el.paused,
                    ended: el.ended,
                    muted: el.muted,
                    currentTime: Number.isFinite(el.currentTime)
                        ? Math.round(el.currentTime * 1000) / 1000
                        : 0,
                    duration: Number.isFinite(el.duration)
                        ? Math.round(el.duration * 1000) / 1000
                        : null,
                    readyState: el.readyState,
                    networkState: el.networkState,
                    videoWidth: isVideo ? (el as HTMLVideoElement).videoWidth : 0,
                    videoHeight: isVideo ? (el as HTMLVideoElement).videoHeight : 0,
                    buffered,
                },
            };
        },
        {
            action: req.action,
            nth: req.nth,
            time: req.time,
            muted: req.muted,
        },
    );
}

export async function controlMedia(
    page: Page,
    req: MediaRequest,
): Promise<{
    action: MediaRequest["action"];
    frameIndex: number;
    frameUrl: string;
    element: MediaElementState;
}> {
    if (req.frame !== undefined) {
        const { frame, index } = resolveTargetFrame(page, req.frame);
        const res = await runMediaActionInFrame(frame, req);
        if (!res.found) {
            throw new Error(
                `No media element at --nth ${req.nth} in frame [${index}] (${frame.url()}); found ${res.count} media element(s).`,
            );
        }
        return {
            action: req.action,
            frameIndex: index,
            frameUrl: frame.url(),
            element: res.element,
        };
    }

    const frames = page.frames();
    const counts: string[] = [];

    for (let index = 0; index < frames.length; index++) {
        const frame = frames[index]!;
        if (frame.isDetached()) continue;
        try {
            const res = await runMediaActionInFrame(frame, req);
            if (res.found) {
                return {
                    action: req.action,
                    frameIndex: index,
                    frameUrl: frame.url(),
                    element: res.element,
                };
            }
            counts.push(`[${index}] ${frame.url() || "(empty)"} (${res.count})`);
        } catch (err) {
            counts.push(
                `[${index}] ${frame.url() || "(empty)"} (error: ${err instanceof Error ? err.message : String(err)})`,
            );
        }
    }

    throw new Error(
        `No media element at --nth ${req.nth} found in any frame. Inspected: ${counts.join("; ") || "(none)"}`,
    );
}
