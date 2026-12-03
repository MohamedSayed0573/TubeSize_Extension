import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";

import type { VodMediaEstimate } from "@app-types/platforms.types";
import { toOrigin } from "@lib/domain";
import type { MediaEstimateErrorCode } from "@lib/mediaEstimateError";
import { DetectedVideoView } from "@pages/popup/detectedVideoView";
import { PlatformView } from "@pages/popup/platforms/platformView";
import PopupError from "@pages/popup/popupError";
import { onlineManager } from "@tanstack/react-query";

import { addSiteUsage, clearDatabaseData } from "@/db";
import { setLanguage } from "@/i18n/language";
import { onBackgroundMessage } from "@/messaging";

import { renderApp, screen, waitFor } from "./render";

const YOUTUBE_WATCH_URL = "https://www.youtube.com/watch?v=I82j7AzMU80";

const SAMPLE_ESTIMATE: VodMediaEstimate = {
    platform: "youtube",
    contentType: "vod",
    title: "Recovered Video",
    durationSeconds: 600,
    formats: [
        {
            kind: "vod",
            formatId: 399,
            resolution: 1080,
            codec: "av01",
            fps: 30,
            sizeBytes: 120_000_000,
            sizePerSecondBytes: 200_000,
        },
    ],
};

describe("popup actionable platform error states", () => {
    const cleanups: Array<() => void> = [];

    beforeEach(async () => {
        await setLanguage("en");
        await clearDatabaseData();

        const tabsSpy = spyOn(globalThis.chrome.tabs, "query").mockImplementation((async () => [
            { id: 1, url: YOUTUBE_WATCH_URL, active: true },
        ]) as unknown as typeof chrome.tabs.query);
        cleanups.push(() => tabsSpy.mockRestore());
    });

    afterEach(async () => {
        while (cleanups.length > 0) cleanups.pop()?.();
        await setLanguage("en");
        await clearDatabaseData();
    });

    test("renders inline error card inside Header + PopupViewContainer with usage cards intact and fails fast without retries", async () => {
        const origin = toOrigin("https://www.youtube.com")!;
        await addSiteUsage({ [origin]: 250_000_000 });

        const cases: Array<{
            code: MediaEstimateErrorCode;
            expectedTitle: string;
            expectRetryButton: boolean;
        }> = [
            { code: "stream_offline", expectedTitle: "Stream is offline", expectRetryButton: true },
            {
                code: "sign_in_required",
                expectedTitle: "Sign in required",
                expectRetryButton: true,
            },
            {
                code: "members_only",
                expectedTitle: "Members-only content",
                expectRetryButton: true,
            },
            {
                code: "geo_blocked",
                expectedTitle: "Not available in your region",
                expectRetryButton: true,
            },
            {
                code: "restricted_content",
                expectedTitle: "Restricted content",
                expectRetryButton: true,
            },
            { code: "unavailable", expectedTitle: "Video unavailable", expectRetryButton: true },
            {
                code: "rate_limited",
                expectedTitle: "Too many requests",
                expectRetryButton: true,
            },
            { code: "network_error", expectedTitle: "Connection issue", expectRetryButton: true },
            { code: "no_formats", expectedTitle: "No formats available", expectRetryButton: true },
            {
                code: "unsupported_url",
                expectedTitle: "Unsupported page",
                expectRetryButton: false,
            },
            {
                code: "unknown",
                expectedTitle: "Couldn't estimate size",
                expectRetryButton: true,
            },
        ];

        for (const testCase of cases) {
            let callCount = 0;
            const unsubscribe = onBackgroundMessage("estimateMedia", () => {
                callCount++;
                return {
                    success: false,
                    message: `Failed: ${testCase.code}`,
                    errorCode: testCase.code,
                };
            });

            const { unmount } = renderApp(<PlatformView tabUrl={YOUTUBE_WATCH_URL} />);
            try {
                const alert = await screen.findByRole("alert");
                expect(alert).toHaveAttribute("data-error-code", testCase.code);
                expect(await screen.findByText("Total Usage Today")).toBeInTheDocument();

                expect(callCount).toBe(1);
                expect(screen.getByText("Settings")).toBeInTheDocument();
                expect(screen.getByText("Dashboard")).toBeInTheDocument();
                expect(screen.getByText("Youtube Usage")).toBeInTheDocument();
                expect(screen.getByText(testCase.expectedTitle)).toBeInTheDocument();

                const retryButton = screen.queryByRole("button", { name: /retry/i });
                if (testCase.expectRetryButton) {
                    expect(retryButton).toBeInTheDocument();
                } else {
                    expect(retryButton).not.toBeInTheDocument();
                }
            } finally {
                unmount();
                unsubscribe();
            }
        }
    });

    test("clicking Retry shows loading feedback, calls refetch, and recovers to FormatView on success", async () => {
        let attempts = 0;
        let releaseRetry: (() => void) | undefined;
        const retryGate = new Promise<void>((resolve) => {
            releaseRetry = resolve;
        });

        cleanups.push(
            onBackgroundMessage("estimateMedia", async () => {
                attempts++;
                if (attempts === 1) {
                    return {
                        success: false,
                        message: "Upstream 503",
                        errorCode: "network_error",
                    };
                }
                await retryGate;
                return {
                    success: true,
                    data: SAMPLE_ESTIMATE,
                };
            }),
        );

        const { user } = renderApp(<PlatformView tabUrl={YOUTUBE_WATCH_URL} />);
        const alert = await screen.findByRole("alert");
        expect(alert).toHaveAttribute("data-error-code", "network_error");

        expect(attempts).toBe(1);
        expect(screen.getByText("Connection issue")).toBeInTheDocument();

        const retryButton = screen.getByRole("button", { name: /retry/i });
        await user.click(retryButton);

        await waitFor(() => {
            expect(retryButton).toBeDisabled();
        });
        expect(retryButton).toHaveTextContent("Retrying...");

        releaseRetry?.();

        await waitFor(() => {
            expect(screen.queryByRole("alert")).not.toBeInTheDocument();
            expect(screen.getByText(/120 MB/)).toBeInTheDocument();
        });

        expect(screen.getByText("Recovered Video")).toBeInTheDocument();
        expect(attempts).toBe(2);
    });

    test("automatically refetches failed media estimates when the browser reconnects", async () => {
        let attempts = 0;
        cleanups.push(
            onBackgroundMessage("estimateMedia", () => {
                attempts++;
                if (attempts === 1) {
                    return {
                        success: false,
                        message: "Offline",
                        errorCode: "network_error",
                    };
                }
                return {
                    success: true,
                    data: SAMPLE_ESTIMATE,
                };
            }),
        );

        onlineManager.setOnline(false);
        try {
            renderApp(<PlatformView tabUrl={YOUTUBE_WATCH_URL} />);
            const alert = await screen.findByRole("alert");
            expect(alert).toHaveAttribute("data-error-code", "network_error");
            expect(attempts).toBe(1);

            onlineManager.setOnline(true);

            await waitFor(() => {
                expect(screen.queryByRole("alert")).not.toBeInTheDocument();
                expect(screen.getByText("Recovered Video")).toBeInTheDocument();
            });
            expect(attempts).toBe(2);
        } finally {
            onlineManager.setOnline(true);
        }
    });

    test("automatically refetches failed detected video estimates when the browser reconnects", async () => {
        let attempts = 0;
        cleanups.push(
            onBackgroundMessage("estimateMedia", () => {
                attempts++;
                if (attempts === 1) {
                    return {
                        success: false,
                        message: "Offline",
                        errorCode: "network_error",
                    };
                }
                return {
                    success: true,
                    data: SAMPLE_ESTIMATE,
                };
            }),
        );

        onlineManager.setOnline(false);
        try {
            renderApp(
                <DetectedVideoView
                    video={{
                        id: "direct-1",
                        title: "Clip",
                        isPlaying: true,
                        source: { kind: "direct", url: "https://cdn.example.com/clip.mp4" },
                    }}
                />,
            );
            const alert = await screen.findByRole("alert");
            expect(alert).toHaveAttribute("data-error-code", "network_error");
            expect(attempts).toBe(1);

            onlineManager.setOnline(true);

            await waitFor(() => {
                expect(screen.queryByRole("alert")).not.toBeInTheDocument();
                expect(screen.getByText("Recovered Video")).toBeInTheDocument();
            });
            expect(attempts).toBe(2);
        } finally {
            onlineManager.setOnline(true);
        }
    });

    test("renders localized Arabic RTL copy for popup error states", async () => {
        await setLanguage("ar");

        cleanups.push(
            onBackgroundMessage("estimateMedia", () => ({
                success: false,
                message: "Channel offline",
                errorCode: "stream_offline",
            })),
        );

        renderApp(<PlatformView tabUrl={YOUTUBE_WATCH_URL} />);
        const alert = await screen.findByRole("alert");
        expect(alert).toHaveAttribute("data-error-code", "stream_offline");

        expect(document.documentElement).toHaveAttribute("dir", "rtl");
        expect(screen.getByText("البث غير متصل")).toBeInTheDocument();
        expect(screen.getByRole("button", { name: /إعادة المحاولة/ })).toBeInTheDocument();
    });

    test("renders PopupError fallback with a Retry action", async () => {
        renderApp(<PopupError error={new Error("Unexpected route failure")} />);

        expect(await screen.findByText("Unexpected route failure")).toBeInTheDocument();
        expect(screen.getByText("Something went wrong")).toBeInTheDocument();
        expect(screen.getByRole("button", { name: /retry/i })).toBeInTheDocument();
    });
});
