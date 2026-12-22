import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";

import type { BrowserContext, Locator, Page } from "@playwright/test";

import {
    type ChromiumExtensionSession,
    launchExtension,
    resolveTargetUrl,
    type RuntimeIssue,
    waitForSettle,
    withManagedSession,
} from "./browser";
import { installPlatformRoutes, isFixtureTarget, resolveFixtureTarget } from "./fixtures";
import {
    buildCaptionTimeline,
    CAPTION_STRIP,
    type CaptionCue,
    CURSOR_SIZE,
    renderDemo,
    RIPPLE_FRAMES,
    RIPPLE_SIZE,
    type StepWindow,
} from "./recordRender";
import { Stage } from "./recordStage";
import { applySeed, type SeedMode } from "./seed";

/** Everything a story can do. Safe to destructure. */
interface StoryTools {
    /** The Playwright page, for locators and for reading values. */
    readonly page: Page;
    /** Opens a `verify goto` target. The video starts once the first one has settled. */
    goto: (target: string) => Promise<void>;
    /** Shows `text` in the strip below the UI until the next caption. */
    caption: (text: string) => void;
    /** Moves the cursor there first, for controls that only appear on hover. */
    hover: (locator: Locator) => Promise<void>;
    click: (locator: Locator) => Promise<void>;
    type: (locator: Locator, text: string) => Promise<void>;
    /** Lets `ms` of video time pass. */
    hold: (ms: number) => Promise<void>;
}

export type Story = (tools: StoryTools) => Promise<void>;

export interface RecordOptions {
    story: Story;
    extDir: string;
    outPath: string;
    seed: SeedMode;
    lang: string;
    timeoutMs: number;
}

export interface RecordReport {
    outPath: string;
    stepsDir: string;
    seconds: number;
    bytes: number;
    steps: StepWindow[];
    issues: RuntimeIssue[];
}

/** Longest caption that fits the strip on one line. */
const MAX_CAPTION_LENGTH = 80;
const ACTION_TIMEOUT_MS = 5000;

const PLACEHOLDER_IMAGE = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180"><rect width="320" height="180" fill="#27272a"/><circle cx="160" cy="90" r="30" fill="#52525b"/><path d="M151 74l26 16-26 16z" fill="#e4e4e7"/></svg>`;

/**
 * Keeps takes repeatable: live metadata would otherwise replace seeded titles mid-recording.
 * Images get a neutral placeholder. Fixture routes are installed later, so they win.
 */
async function blockExternalRequests(context: BrowserContext): Promise<void> {
    await context.route(/^https?:\/\//, async (route) => {
        if (route.request().resourceType() === "image") {
            await route.fulfill({ contentType: "image/svg+xml", body: PLACEHOLDER_IMAGE });
        } else {
            await route.abort();
        }
    });
}

const CURSOR_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="${CURSOR_SIZE / 2}" height="${CURSOR_SIZE / 2}" viewBox="0 0 24 24"><path d="M3 2l0 17.5 4.6-4.3 2.9 6.6 3-1.3-2.9-6.5 6.4-.4z" fill="#fff" stroke="#111" stroke-width="1.4" stroke-linejoin="round"/></svg>`;

function rippleSvg(progress: number): string {
    const radius = 6 + 24 * (1 - (1 - progress) ** 3);
    const size = RIPPLE_SIZE / 2;
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><circle cx="${size / 2}" cy="${size / 2}" r="${radius}" fill="#2dd4bf" fill-opacity="${0.35 * (1 - progress)}" stroke="#2dd4bf" stroke-width="3" stroke-opacity="${1 - progress}"/></svg>`;
}

/** Draws the caption strips, the cursor and the click ripple; the context's 2x scale keeps them sharp. */
async function renderSprites(
    context: BrowserContext,
    cues: CaptionCue[],
    dir: string,
): Promise<{ strips: string[]; cursor: string; ripple: string[]; blank: string }> {
    const page = await context.newPage();
    const shoot = async (name: string, width: number, height: number, body: string) => {
        const file = join(dir, `${name}.png`);
        await page.setViewportSize({ width: width / 2, height: height / 2 });
        await page.setContent(`<body style="margin:0;overflow:hidden">${body}</body>`);
        await page.screenshot({ path: file, omitBackground: true });
        return file;
    };
    const strips: string[] = [];
    for (const [i, cue] of cues.entries()) {
        const text = Bun.escapeHTML(cue.text);
        const body = `<div style="height:100vh;display:grid;place-items:center;background:#0b3b36;color:#fff;font:600 22px system-ui,sans-serif"><span dir="auto" style="white-space:nowrap">${text}</span></div>`;
        strips.push(await shoot(`caption-${i}`, CAPTION_STRIP.width, CAPTION_STRIP.height, body));
    }
    const ripple: string[] = [];
    for (let i = 0; i < RIPPLE_FRAMES; i++) {
        const svg = rippleSvg(i / RIPPLE_FRAMES);
        ripple.push(await shoot(`ripple-${i}`, RIPPLE_SIZE, RIPPLE_SIZE, svg));
    }
    const cursor = await shoot("cursor", CURSOR_SIZE, CURSOR_SIZE, CURSOR_SVG);
    const blank = await shoot("blank", RIPPLE_SIZE, RIPPLE_SIZE, "");
    await page.close();
    return { strips, cursor, ripple, blank };
}

export const describeIssue = (issue: RuntimeIssue) =>
    `  [✗] ${issue.source}/${issue.level}: ${issue.message}`;

const failurePath = (opts: RecordOptions) => join(dirname(opts.outPath), "failure.aria.txt");

interface Take {
    captions: Array<{ at: number; text: string }>;
    steps: StepWindow[];
    stage: Stage;
}

async function centerOf(locator: Locator): Promise<{ x: number; y: number }> {
    await locator.scrollIntoViewIfNeeded();
    const box = await locator.boundingBox();
    if (!box) throw new Error(`${locator.toString()} is not visible.`);
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** Plays the story. Without `framesDir` this is a rehearsal: same steps, no captured frames. */
async function runTake(
    session: ChromiumExtensionSession,
    opts: RecordOptions,
    framesDir: string | null,
): Promise<Take> {
    const { page, context, serviceWorker, extId } = session;
    page.setDefaultTimeout(ACTION_TIMEOUT_MS);
    await blockExternalRequests(context);
    await serviceWorker.evaluate(async (language: string) => {
        await chrome.storage.sync.set({ language });
    }, opts.lang);
    await applySeed(serviceWorker, opts.seed);
    await page.clock.install();

    const captions: Take["captions"] = [];
    const steps: StepWindow[] = [];
    let stage: Stage | null = null;
    const onStage = (): Stage => {
        if (!stage) throw new Error("Call goto(target) before any other step.");
        return stage;
    };
    const beginStep = (label: string) => {
        const now = onStage().seconds;
        const last = steps.at(-1);
        if (last) last.end ??= now;
        steps.push({ label, start: now, end: null });
    };

    const open = async (target: string) => {
        if (target === "fixture:usage-site" || target === "fixture:realtime-call") {
            throw new Error(`${target} needs a verify session server and cannot be recorded.`);
        }
        if (isFixtureTarget(target)) await installPlatformRoutes(context);
        const next = isFixtureTarget(target)
            ? resolveFixtureTarget(target, 0)
            : resolveTargetUrl(extId, target);
        const size = next.viewport ?? { width: 1280, height: 800 };
        const current = page.viewportSize();
        if (!stage) {
            await page.setViewportSize(size);
        } else if (current?.width !== size.width || current.height !== size.height) {
            throw new Error(`"${target}" uses a different window size; record it as its own demo.`);
        }
        await page.goto(next.url, { waitUntil: "domcontentloaded" });
        if (!(await waitForSettle(page))) throw new Error(`"${target}" never finished loading.`);
    };

    const click = async (locator: Locator, label: string) => {
        const target = onStage();
        const center = await centerOf(locator);
        await target.moveTo(center);
        beginStep(label);
        await target.clickAt(center, async () => await locator.click());
    };

    const tools: StoryTools = {
        page,
        async goto(target) {
            if (!stage) {
                await open(target);
                stage = await Stage.open(page, framesDir);
                return;
            }
            beginStep(`goto ${target}`);
            await stage.cutTo(async () => await open(target));
        },
        caption(text) {
            if (text.length > MAX_CAPTION_LENGTH) {
                throw new Error(
                    `Caption is ${text.length} characters (max ${MAX_CAPTION_LENGTH}): "${text}"`,
                );
            }
            captions.push({ at: stage?.seconds ?? 0, text });
        },
        async hover(locator) {
            const target = onStage();
            beginStep(`hover ${locator.toString()}`);
            await target.moveTo(await centerOf(locator));
            await target.settle();
        },
        async click(locator) {
            await click(locator, `click ${locator.toString()}`);
        },
        async type(locator, text) {
            await click(locator, `type "${text}"`);
            for (const character of text) {
                await page.keyboard.type(character);
                await onStage().hold(90);
            }
            await onStage().settle();
        },
        async hold(ms) {
            await onStage().hold(ms);
        },
    };

    try {
        await opts.story(tools);
        const last = steps.at(-1);
        if (last) last.end ??= onStage().seconds;
        return { captions, steps, stage: onStage() };
    } catch (err) {
        const file = failurePath(opts);
        writeFileSync(
            file,
            await page
                .locator("body")
                .ariaSnapshot()
                .catch(() => "(no page)"),
        );
        throw new Error(`${err instanceof Error ? err.message : String(err)}\nPage: ${file}`, {
            cause: err,
        });
    }
}

/** Rehearses the story, then films it in a fresh profile and renders an MP4. */
export async function recordDemo(
    opts: RecordOptions,
    onProgress: (message: string) => void,
): Promise<RecordReport> {
    mkdirSync(dirname(opts.outPath), { recursive: true });
    rmSync(failurePath(opts), { force: true });
    const rehearsalIssues = await withManagedSession(async (ctl) => {
        const session = await launchExtension(ctl, opts.extDir, opts.timeoutMs);
        await runTake(session, opts, null);
        return session.issues;
    });
    if (rehearsalIssues.length > 0) {
        const list = rehearsalIssues.map(describeIssue).join("\n");
        throw new Error(`The rehearsal hit browser errors, so nothing was filmed:\n${list}`);
    }
    onProgress("Rehearsal passed. Recording…");

    return await withManagedSession(async (ctl) => {
        const session = await launchExtension(ctl, opts.extDir, opts.timeoutMs);
        const workDir = mkdtempSync(join(tmpdir(), "ts-record-"));
        ctl.registerCleanup(() => rmSync(workDir, { recursive: true, force: true }));
        const { captions, steps, stage } = await runTake(session, opts, workDir);
        const { seconds } = stage;
        const cues = buildCaptionTimeline(captions, seconds);
        const sprites = await renderSprites(session.context, cues, workDir);
        onProgress(`Filmed ${seconds.toFixed(1)}s (${stage.frames.length} frames). Rendering…`);

        const stepsDir = join(
            dirname(opts.outPath),
            `${basename(opts.outPath).replace(/\.mp4$/, "")}-steps`,
        );
        const bytes = await renderDemo({
            workDir,
            outPath: opts.outPath,
            stepsDir,
            viewport: session.page.viewportSize()!,
            stage,
            cues,
            sprites,
            steps,
        });
        return {
            outPath: opts.outPath,
            stepsDir,
            seconds,
            bytes,
            steps,
            issues: session.issues,
        };
    });
}
