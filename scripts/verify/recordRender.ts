import { mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { CANVAS, type CursorMove, type Stage } from "./recordStage";

export interface CaptionCue {
    text: string;
    seconds: number;
}

/** One story action, in video seconds. Clicks start when pressed; `end` is when the next one began. */
export interface StepWindow {
    label: string;
    start: number;
    end: number | null;
}

export const CAPTION_STRIP = { width: CANVAS.width, height: 112 } as const;

/** Sprite sizes in output pixels. */
export const CURSOR_SIZE = 64;
export const RIPPLE_SIZE = 160;
export const RIPPLE_FRAMES = 24;

const FPS = 60;
const STILLS_AT_ONCE = 4;
/** Longer demos lose the reader; GitHub rejects video uploads over 10 MB on free plans. */
const MAX_SECONDS = 45;
const MAX_BYTES = 10_000_000;

/** Turns caption start times into back-to-back cues that cover the whole recording. */
export function buildCaptionTimeline(
    captions: ReadonlyArray<{ at: number; text: string }>,
    seconds: number,
): CaptionCue[] {
    const cues: CaptionCue[] = [];
    const first = captions[0];
    if (!first || first.at > 0) cues.push({ text: "", seconds: first?.at ?? seconds });
    for (const [i, caption] of captions.entries()) {
        cues.push({ text: caption.text, seconds: (captions[i + 1]?.at ?? seconds) - caption.at });
    }
    return cues.filter((cue) => cue.seconds > 0);
}

export function findDemoWarnings(demo: { seconds: number; bytes: number }): string[] {
    const warnings: string[] = [];
    if (demo.seconds > MAX_SECONDS) {
        warnings.push(`${demo.seconds.toFixed(0)}s long; aim for ${MAX_SECONDS}s or less`);
    }
    if (demo.bytes > MAX_BYTES) {
        warnings.push(`${(demo.bytes / 1e6).toFixed(1)} MB; GitHub's free upload limit is 10 MB`);
    }
    return warnings;
}

async function ffmpeg(args: string[]): Promise<void> {
    const proc = Bun.spawn(["ffmpeg", "-v", "error", "-y", ...args], {
        stdout: "ignore",
        stderr: "pipe",
    });
    const stderr = await new Response(proc.stderr).text();
    if ((await proc.exited) !== 0) throw new Error(`ffmpeg failed: ${stderr.trim()}`);
}

// Without a frame rate, image timestamps snap to 1/25s.
const concatEntry = (file: string) => `file '${file}'\noption framerate ${FPS}`;
const concatInput = (list: string) => ["-f", "concat", "-safe", "0", "-i", list];

/** Images with display times for ffmpeg's concat demuxer. The last one is repeated so its duration counts. */
function writeConcatList(path: string, images: ReadonlyArray<{ file: string; seconds: number }>) {
    const lines = images
        .filter((image) => image.seconds > 0)
        .map((image) => `${concatEntry(image.file)}\nduration ${image.seconds.toFixed(6)}`);
    writeFileSync(
        path,
        ["ffconcat version 1.0", ...lines, concatEntry(images.at(-1)!.file)].join("\n"),
    );
}

/** An ffmpeg expression for one cursor axis: the start plus every eased move so far. */
export function buildCursorExpression(
    start: number,
    moves: ReadonlyArray<CursorMove>,
    axis: "x" | "y",
    scale: number,
): string {
    const terms = moves.map((move) => {
        const delta = ((move.to[axis] - move.from[axis]) * scale).toFixed(2);
        const progress = `clip((t-${move.at.toFixed(4)})/${move.seconds.toFixed(4)},0,1)`;
        return `(${delta})*pow(${progress},2)*(3-2*${progress})`;
    });
    return [(start * scale).toFixed(2), ...terms].join("+");
}

/** Ripple images with display times. A click cuts off the ripple before it, so later ones stay on time. */
export function buildRippleTimeline(
    clicks: ReadonlyArray<{ at: number }>,
    sprites: { ripple: string[]; blank: string },
): Array<{ file: string; seconds: number }> {
    const images: Array<{ file: string; seconds: number }> = [];
    const starts = clicks.map((click) => Math.round(click.at * FPS));
    let end = 0;
    for (const [i, start] of starts.entries()) {
        const ripple = sprites.ripple.slice(0, (starts[i + 1] ?? Infinity) - start);
        if (start > end) images.push({ file: sprites.blank, seconds: (start - end) / FPS });
        for (const file of ripple) images.push({ file, seconds: 1 / FPS });
        end = start + ripple.length;
    }
    images.push({ file: sprites.blank, seconds: 1 });
    return images;
}

/** Renders the MP4 and one before/after still per step. Returns the MP4 size in bytes. */
export async function renderDemo(opts: {
    workDir: string;
    outPath: string;
    stepsDir: string;
    viewport: { width: number; height: number };
    stage: Stage;
    cues: CaptionCue[];
    sprites: { strips: string[]; cursor: string; ripple: string[]; blank: string };
    steps: StepWindow[];
}): Promise<number> {
    const { stage, sprites } = opts;
    const { frames, moves, clicks, seconds, scale } = stage;
    const uiList = join(opts.workDir, "ui.ffconcat");
    const captionList = join(opts.workDir, "captions.ffconcat");
    const rippleList = join(opts.workDir, "ripples.ffconcat");
    writeConcatList(
        uiList,
        frames.map((frame, i) => ({
            file: frame.file,
            seconds: (frames[i + 1]?.at ?? seconds) - frame.at,
        })),
    );
    writeConcatList(
        captionList,
        opts.cues.map((cue, i) => ({ file: sprites.strips[i]!, seconds: cue.seconds })),
    );
    writeConcatList(rippleList, buildRippleTimeline(clicks, sprites));

    const { width, height } = CANVAS;
    const left = (width - opts.viewport.width * scale) / 2;
    const top = (height - opts.viewport.height * scale) / 2;
    const cursorAt = (axis: "x" | "y") =>
        buildCursorExpression(stage.start[axis], moves, axis, scale);
    // Jumps to each click's position at the moment it is pressed.
    const rippleAt = (axis: "x" | "y") =>
        clicks
            .map((click, i) => {
                const delta = (click[axis] - (clicks[i - 1]?.[axis] ?? 0)) * scale;
                return `(${delta.toFixed(2)})*gte(t,${(click.at - 0.001).toFixed(4)})`;
            })
            .join("+") || "0";
    // The arrow's tip sits at 3/24, 2/24 of the sprite.
    const cursorX = left - (CURSOR_SIZE * 3) / 24;
    const cursorY = top - (CURSOR_SIZE * 2) / 24;
    const filter = [
        `[0:v]fps=${FPS},pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=0x0a0a0a,format=yuv420p[ui]`,
        `[2:v]fps=${FPS}[ripple]`,
        `[ui][ripple]overlay=x='${left - RIPPLE_SIZE / 2}+${rippleAt("x")}':y='${top - RIPPLE_SIZE / 2}+${rippleAt("y")}':eval=frame:eof_action=pass[pressed]`,
        `[pressed][3:v]overlay=x='${cursorX}+${cursorAt("x")}':y='${cursorY}+${cursorAt("y")}':eval=frame[pointed]`,
        `[1:v]fps=${FPS},format=yuv420p[captions]`,
        `[pointed][captions]vstack[v]`,
    ].join(";");
    await ffmpeg([
        ...concatInput(uiList),
        ...concatInput(captionList),
        ...concatInput(rippleList),
        "-loop",
        "1",
        "-framerate",
        String(FPS),
        "-i",
        sprites.cursor,
        "-filter_complex",
        filter,
        "-map",
        "[v]",
        "-t",
        seconds.toFixed(3),
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "20",
        // A keyframe every 2s keeps scrubbing and the stills below fast.
        "-g",
        String(FPS * 2),
        "-movflags",
        "+faststart",
        opts.outPath,
    ]);

    rmSync(opts.stepsDir, { recursive: true, force: true });
    mkdirSync(opts.stepsDir, { recursive: true });
    const lastFrame = seconds - 2 / FPS;
    const cutStill = async (step: StepWindow, i: number) => {
        const before = Math.min(step.start, lastFrame);
        const after = Math.min(step.end ?? lastFrame, lastFrame);
        await ffmpeg([
            "-ss",
            before.toFixed(3),
            "-i",
            opts.outPath,
            "-ss",
            after.toFixed(3),
            "-i",
            opts.outPath,
            "-filter_complex",
            "[0:v]scale=1280:-2[a];[1:v]scale=1280:-2[b];[a][b]hstack",
            "-frames:v",
            "1",
            join(opts.stepsDir, `${String(i + 1).padStart(2, "0")}.png`),
        ]);
    };
    for (let i = 0; i < opts.steps.length; i += STILLS_AT_ONCE) {
        const batch = opts.steps.slice(i, i + STILLS_AT_ONCE);
        await Promise.all(batch.map((step, j) => cutStill(step, i + j)));
    }
    return statSync(opts.outPath).size;
}
