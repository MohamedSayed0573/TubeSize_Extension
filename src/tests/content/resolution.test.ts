import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { fireEvent } from "@testing-library/dom";

import { getCurrentResolution, trackResolutionChanges } from "@/entrypoints/content/resolution";

let controller: AbortController | undefined;

beforeEach(() => {
    controller = new AbortController();
});

afterEach(() => {
    controller?.abort();
    controller = undefined;
});

function createVideo(height: number, width = 0): HTMLVideoElement {
    const video = document.createElement("video");
    Object.defineProperty(video, "videoHeight", {
        value: height,
        configurable: true,
    });
    Object.defineProperty(video, "videoWidth", {
        value: width,
        configurable: true,
    });
    return video;
}

describe("getCurrentResolution", () => {
    test("returns videoHeight immediately when a loaded video element exists", async () => {
        document.body.append(createVideo(1080));

        expect(await getCurrentResolution(controller?.signal)).toBe(1080);
    });

    test("waits via MutationObserver until a video element has positive videoHeight", async () => {
        const pending = getCurrentResolution(controller?.signal);

        const video = createVideo(0);
        document.body.append(video);
        expect(await Promise.race([pending, Promise.resolve("pending")])).toBe("pending");

        Object.defineProperty(video, "videoHeight", {
            value: 720,
            configurable: true,
        });
        document.body.append(document.createElement("div"));

        expect(await pending).toBe(720);
    });

    test("resolves undefined immediately when aborted while waiting for a video element", async () => {
        const abortController = new AbortController();
        const pending = getCurrentResolution(abortController.signal);

        abortController.abort();
        expect(await pending).toBeUndefined();
    });

    test.each([
        { label: "16:9 1080p", width: 1920, height: 1080, expected: 1080 },
        { label: "21:9 1080p", width: 1920, height: 804, expected: 1080 },
        { label: "21:9 1440p", width: 2560, height: 1080, expected: 1440 },
        { label: "21:9 720p", width: 1280, height: 536, expected: 720 },
        { label: "21:9 480p (852px rounded)", width: 852, height: 358, expected: 480 },
        { label: "2.76:1 1080p", width: 1920, height: 696, expected: 1080 },
        { label: "9:16 vertical 1080p", width: 1080, height: 1920, expected: 1080 },
        { label: "9:16 vertical 720p", width: 720, height: 1280, expected: 720 },
        { label: "4:3 1080p", width: 1440, height: 1080, expected: 1080 },
        { label: "1:1 square 1080p", width: 1080, height: 1080, expected: 1080 },
        { label: "Twitch 16:9 936p", width: 1664, height: 936, expected: 936 },
    ])("maps $label ($width×$height) to nominal $expected", async ({ width, height, expected }) => {
        document.body.append(createVideo(height, width));

        expect(await getCurrentResolution(controller?.signal)).toBe(expected);
    });
});

describe("trackResolutionChanges", () => {
    test("emits initial height, tracks resize changes, deduplicates repeats, and stops on abort", async () => {
        const video = createVideo(480);
        document.body.append(video);

        const abortController = new AbortController();
        const seen: number[] = [];
        await trackResolutionChanges((resolution) => {
            seen.push(resolution);
        }, abortController.signal);
        expect(seen).toEqual([480]);

        fireEvent.resize(video);
        expect(seen).toEqual([480]);

        Object.defineProperty(video, "videoHeight", {
            value: 1440,
            configurable: true,
        });
        fireEvent.resize(video);
        expect(seen).toEqual([480, 1440]);

        abortController.abort();
        Object.defineProperty(video, "videoHeight", {
            value: 2160,
            configurable: true,
        });
        fireEvent.resize(video);
        expect(seen).toEqual([480, 1440]);
    });

    test("emits nominal tiers when a 21:9 video resizes across cropped qualities", async () => {
        const video = createVideo(536, 1280);
        document.body.append(video);

        const abortController = new AbortController();
        const seen: number[] = [];
        await trackResolutionChanges((resolution) => {
            seen.push(resolution);
        }, abortController.signal);
        expect(seen).toEqual([720]);

        Object.defineProperty(video, "videoWidth", { value: 1920, configurable: true });
        Object.defineProperty(video, "videoHeight", { value: 804, configurable: true });
        fireEvent.resize(video);

        Object.defineProperty(video, "videoWidth", { value: 2560, configurable: true });
        Object.defineProperty(video, "videoHeight", { value: 1080, configurable: true });
        fireEvent.resize(video);

        expect(seen).toEqual([720, 1080, 1440]);
        abortController.abort();
    });
});
