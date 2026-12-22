import { writeFileSync } from "node:fs";
import { join } from "node:path";

import type { CDPSession, Page } from "@playwright/test";

import { inspectUiReadiness } from "./browser";

export const CANVAS = { width: 2560, height: 1600 } as const;

/**
 * Films a page on a frozen clock. Software-rendered 2x frames take ~200ms each, so a real-time
 * screencast stutters; here time only moves one frame at a time, after the last one is captured.
 */
const STAGE_FPS = 30;
const FRAME_MS = 1000 / STAGE_FPS;
/** Unchanged frames in a row that mean the page has finished reacting. */
const QUIET_FRAMES = 4;
/** After an action, frames are captured even if the page reports no change. */
const FORCED_MS = 60;
const MAX_SETTLE_MS = 5000;
/** Rest on the target before pressing, then the time the button stays down. */
const AIM_MS = 120;
const PRESS_MS = 80;

interface Point {
    x: number;
    y: number;
}

export interface StageFrame {
    file: string;
    at: number;
}

export interface CursorMove {
    at: number;
    seconds: number;
    from: Point;
    to: Point;
}

export interface CursorClick extends Point {
    at: number;
}

/** Longer trips take longer, like a hand would. `distance` is in CSS pixels. */
function cursorTravelMs(distance: number): number {
    return Math.min(850, Math.max(400, 300 + distance * 0.6));
}

/** Smoothstep; `buildCursorExpression` in recordRender.ts draws the same curve. */
export function easeCursor(progress: number): number {
    return progress * progress * (3 - 2 * progress);
}

/** Runs in the page: advances CSS animations by hand and reports whether anything visible changed. */
function advancePage(stepMs: number): boolean {
    interface Recorder {
        seen: WeakSet<Animation>;
        changed: boolean;
        hovered: Element | null;
    }
    const host = window as Window & { tubesizeRecorder?: Recorder };
    let recorder = host.tubesizeRecorder;
    if (!recorder) {
        const created: Recorder = { seen: new WeakSet(), changed: true, hovered: null };
        const mark = () => {
            created.changed = true;
        };
        new MutationObserver(mark).observe(document, {
            subtree: true,
            childList: true,
            attributes: true,
            characterData: true,
        });
        for (const type of ["scroll", "input", "focusin", "load"]) {
            document.addEventListener(type, mark, { capture: true, passive: true });
        }
        host.tubesizeRecorder = created;
        recorder = created;
    }

    let { changed } = recorder;
    recorder.changed = false;
    for (const animation of document.getAnimations()) {
        if (!recorder.seen.has(animation)) {
            recorder.seen.add(animation);
            animation.pause();
            animation.currentTime = 0;
            changed = true;
            continue;
        }
        if (animation.playState !== "paused") continue;
        const end = Number(animation.effect?.getComputedTiming().endTime ?? 0);
        const next = Number(animation.currentTime ?? 0) + stepMs;
        // finish() also resolves `animation.finished`, which dialogs wait for before unmounting.
        if (next >= end) animation.finish();
        else animation.currentTime = next;
        changed = true;
    }
    const hovered = [...document.querySelectorAll(":hover")].at(-1) ?? null;
    if (hovered !== recorder.hovered) changed = true;
    recorder.hovered = hovered;
    return changed;
}

export class Stage {
    readonly frames: StageFrame[] = [];
    readonly moves: CursorMove[] = [];
    readonly clicks: CursorClick[] = [];
    readonly start: Point;
    /** Output pixels per CSS pixel: 2 for the dashboard, more for small windows such as the popup. */
    readonly scale: number;
    private frameCount = 0;
    private clockMs = 0;
    private cursor: Point;
    private lastImage = "";

    private readonly page: Page;
    private readonly cdp: CDPSession;
    /** Null while rehearsing: time passes, but nothing is captured. */
    private readonly framesDir: string | null;

    private constructor(page: Page, cdp: CDPSession, framesDir: string | null) {
        this.page = page;
        this.cdp = cdp;
        this.framesDir = framesDir;
        const { width, height } = page.viewportSize()!;
        const fit = Math.min(CANVAS.width / width, CANVAS.height / height);
        this.scale = Math.floor(fit * 100) / 100;
        // In the page margin, so nothing is hovered before the first move.
        this.start = { x: width - 14, y: Math.round(height / 2) };
        this.cursor = this.start;
    }

    /** Call once the first page has settled. `page.clock` must already be installed. */
    static async open(page: Page, framesDir: string | null): Promise<Stage> {
        const stage = new Stage(page, await page.context().newCDPSession(page), framesDir);
        await page.mouse.move(stage.start.x, stage.start.y);
        await stage.freeze();
        await stage.frame(true);
        return stage;
    }

    get seconds(): number {
        return this.frameCount / STAGE_FPS;
    }

    /** Lets time run normally while a new document loads, then films from the settled page. */
    async cutTo(load: () => Promise<void>): Promise<void> {
        await this.page.clock.resume();
        await load();
        await this.freeze();
        await this.settle();
    }

    async hold(ms: number): Promise<void> {
        if (!this.framesDir) {
            await this.pass(ms);
            return;
        }
        for (let i = 0; i < Math.round(ms / FRAME_MS); i++) await this.frame(false);
    }

    async moveTo(to: Point): Promise<void> {
        const from = this.cursor;
        const distance = Math.hypot(to.x - from.x, to.y - from.y);
        this.cursor = to;
        if (distance < 2) return;
        if (!this.framesDir) {
            await this.page.mouse.move(to.x, to.y);
            await this.pass(FRAME_MS);
            return;
        }
        const count = Math.round(cursorTravelMs(distance) / FRAME_MS);
        this.moves.push({ at: this.seconds, seconds: count / STAGE_FPS, from, to });
        for (let i = 1; i <= count; i++) {
            const eased = easeCursor(i / count);
            await this.page.mouse.move(
                from.x + (to.x - from.x) * eased,
                from.y + (to.y - from.y) * eased,
            );
            await this.frame(false);
        }
    }

    /** Moves to `at`, rests for a moment, then presses; the page only reacts after the press. */
    async clickAt(at: Point, press: () => Promise<void>): Promise<void> {
        await this.moveTo(at);
        await this.hold(AIM_MS);
        this.clicks.push({ ...at, at: this.seconds });
        await this.hold(PRESS_MS);
        await press();
        await this.settle();
    }

    /** Films until the page stops changing. */
    async settle(): Promise<void> {
        let quiet = 0;
        let ready = false;
        let force = true;
        for (let ms = 0; ms < MAX_SETTLE_MS; ms += FRAME_MS) {
            const changed = await this.frame(force);
            ready = (await this.page.evaluate(inspectUiReadiness)).ready;
            quiet = changed || !ready ? 0 : quiet + 1;
            if (quiet >= QUIET_FRAMES) return;
            force = changed || ms < FORCED_MS;
            // Storage and messaging run in real time, and a rehearsal frame takes almost none.
            if (!this.framesDir) await Bun.sleep(16);
        }
        if (!ready) throw new Error("The page never finished loading.");
    }

    /** Faster than `page.screenshot`, which does not expose `optimizeForSpeed`. */
    private async capture(): Promise<string> {
        const { width, height } = this.page.viewportSize()!;
        const { x, y } = await this.page.evaluate(() => ({ x: scrollX, y: scrollY }));
        const { data } = await this.cdp.send("Page.captureScreenshot", {
            format: "png",
            optimizeForSpeed: true,
            clip: { x, y, width, height, scale: this.scale },
        });
        return data;
    }

    private async freeze(): Promise<void> {
        await this.page.clock.pauseAt(await this.page.evaluate(() => Date.now() + 50));
    }

    private async pass(ms: number): Promise<boolean> {
        this.clockMs += ms;
        const whole = Math.floor(this.clockMs);
        this.clockMs -= whole;
        if (whole > 0) await this.page.clock.runFor(whole);
        return await this.page.evaluate(advancePage, ms);
    }

    /** Advances one frame. `force` captures even if no change was noticed, e.g. in a closed shadow root. */
    private async frame(force: boolean): Promise<boolean> {
        let changed = await this.pass(FRAME_MS);
        if (this.framesDir && (changed || force)) {
            const image = await this.capture();
            changed = image !== this.lastImage;
            if (changed) {
                const file = join(
                    this.framesDir,
                    `${String(this.frameCount).padStart(5, "0")}.png`,
                );
                writeFileSync(file, Buffer.from(image, "base64"));
                this.frames.push({ file, at: this.seconds });
                this.lastImage = image;
            }
        }
        this.frameCount += 1;
        return changed;
    }
}
