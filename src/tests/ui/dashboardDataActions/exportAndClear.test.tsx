import { describe, expect, mock, setSystemTime, spyOn, test } from "bun:test";

import { AlertDestructive } from "@components/alertDestructive";
import ClearUsageButton from "@pages/dashboard/overview/clearUsageButton";
import { ExportToJsonBtn } from "@pages/dashboard/overview/exportToJsonBtn";
import { FooterBtns } from "@pages/dashboard/overview/footerBtns";
import { toVideoKey } from "@shared/domain/platformUrl";
import { fakeBrowser } from "@webext-core/fake-browser";
import { useState } from "react";

import { refreshUsageBadge } from "@/badge";
import {
    addSiteUsage,
    addVideoMetadata,
    addWatchHistory,
    getAllSiteUsage,
    getAllWatchHistory,
    getVideoMetadataByVideoKey,
    setAllSiteUsage,
    type SiteUsage,
} from "@/db";
import { t } from "@/i18n/t";

import { speedUpTimers } from "../../fastTimers";
import { renderApp, screen, waitFor } from "../../render";
import { dateKey, origin, setupDashboardDataActionsHarness } from "./helpers";

const { interceptFileInputClick, spies } = setupDashboardDataActionsHarness();

function FooterBtnsHarness({ usage }: { usage: SiteUsage[] }) {
    const [error, setError] = useState<Error>();
    return (
        <>
            {error && (
                <AlertDestructive title={error.message} onClose={() => setError(undefined)} />
            )}
            <FooterBtns usage={usage} setError={setError} />
        </>
    );
}

describe("ExportToJsonBtn", () => {
    test("creates a JSON blob download with dated filename and revokes the object URL", async () => {
        setSystemTime(new Date("2026-05-20T12:00:00Z"));
        const yt = origin("https://www.youtube.com");
        const seeded: SiteUsage[] = [{ day: dateKey("2026-05-20"), usage: { [yt]: 12_345 } }];
        await setAllSiteUsage(seeded);

        let capturedBlob: Blob | undefined;
        const createObjectUrlSpy = spyOn(URL, "createObjectURL").mockImplementation((obj) => {
            capturedBlob = obj as Blob;
            return "blob:tubesize-export-1";
        });
        const revokeObjectUrlSpy = spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
        const realSetTimeout = globalThis.setTimeout;
        let scheduledRevoke: (() => void) | undefined;
        globalThis.setTimeout = ((fn: TimerHandler, delay?: number, ...args: unknown[]) => {
            if (
                !scheduledRevoke &&
                delay === 1000 &&
                clickedAnchors.length === 1 &&
                typeof fn === "function"
            ) {
                scheduledRevoke = () => fn(...args);
                return 0 as unknown as ReturnType<typeof setTimeout>;
            }
            return realSetTimeout(fn, delay, ...args);
        }) as typeof setTimeout;
        const clickedAnchors: Array<{
            href: string;
            download: string;
            element: HTMLAnchorElement;
        }> = [];
        const anchorClickSpy = spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(
            function (this: HTMLAnchorElement) {
                clickedAnchors.push({
                    href: this.href,
                    download: this.download,
                    element: this,
                });
            },
        );
        spies.push(createObjectUrlSpy, revokeObjectUrlSpy, anchorClickSpy);

        try {
            const setError = mock<(value: React.SetStateAction<Error | undefined>) => void>();
            const { user } = renderApp(<ExportToJsonBtn isEmpty={false} setError={setError} />, {
                providers: "query",
            });

            await user.click(screen.getByRole("button", { name: t("dashboard_exportJson") }));

            await waitFor(() => {
                expect(clickedAnchors).toHaveLength(1);
            });
            expect(setError).not.toHaveBeenCalled();
            expect(clickedAnchors[0]).toMatchObject({
                href: "blob:tubesize-export-1",
                download: "tubesize-2026-05-20.json",
            });
            expect(capturedBlob).toBeInstanceOf(Blob);
            expect(JSON.parse(await capturedBlob!.text())).toEqual(seeded);
            expect(clickedAnchors[0]!.element.isConnected).toBe(false);

            expect(scheduledRevoke).toBeDefined();
            expect(revokeObjectUrlSpy).not.toHaveBeenCalled();
            scheduledRevoke!();
            expect(revokeObjectUrlSpy).toHaveBeenCalledWith("blob:tubesize-export-1");
        } finally {
            globalThis.setTimeout = realSetTimeout;
        }
    });

    test("forwards export exceptions (Error and non-Error) to setError", async () => {
        const yt = origin("https://www.youtube.com");
        await setAllSiteUsage([{ day: dateKey("2026-05-20"), usage: { [yt]: 1_000 } }]);

        const createObjectUrlSpy = spyOn(URL, "createObjectURL").mockImplementationOnce(() => {
            throw new Error("blob creation failed");
        });
        createObjectUrlSpy.mockImplementationOnce(() => {
            throw "non-error export failure";
        });
        spies.push(createObjectUrlSpy);

        const setError = mock<(value: React.SetStateAction<Error | undefined>) => void>();
        const { user } = renderApp(<ExportToJsonBtn isEmpty={false} setError={setError} />, {
            providers: "query",
        });

        const exportBtn = screen.getByRole("button", { name: t("dashboard_exportJson") });
        await user.click(exportBtn);
        await waitFor(() => {
            expect(setError).toHaveBeenCalledTimes(1);
        });
        const firstError = setError.mock.calls[0]?.[0];
        expect(firstError).toBeInstanceOf(Error);
        expect((firstError as Error).message).toBe("blob creation failed");

        await user.click(exportBtn);
        await waitFor(() => {
            expect(setError).toHaveBeenCalledTimes(2);
        });
        const secondError = setError.mock.calls[1]?.[0];
        expect(secondError).toBeInstanceOf(Error);
        expect((secondError as Error).message).toBe("non-error export failure");
    });
});

describe("ClearUsageButton", () => {
    test("confirms before clearing, preserves data on Cancel, disables while pending, and clears DB + badge on Continue", async () => {
        setSystemTime(new Date("2026-05-20T12:00:00"));
        const yt = origin("https://www.youtube.com");
        const videoKey = toVideoKey("youtube", "dQw4w9WgXcQ");

        await addSiteUsage({ [yt]: 2_500_000 });
        await addWatchHistory({ [videoKey]: 2_500_000 });
        await addVideoMetadata({
            type: "youtube",
            mediaId: "dQw4w9WgXcQ",
            title: "Test Video",
            channelName: "Test Channel",
            channelUrl: "https://www.youtube.com/@test",
            thumbnailUrl: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg",
        });
        await refreshUsageBadge();
        expect(await fakeBrowser.action.getBadgeText({})).toBe("3M");

        const { user } = renderApp(<ClearUsageButton isEmpty={false} />, { providers: "query" });

        const trigger = screen.getByRole("button", { name: t("dashboard_clearAllUsage") });
        await user.click(trigger);
        expect(await screen.findByText(t("dashboard_clearWarning"))).toBeInTheDocument();

        await user.click(screen.getByRole("button", { name: t("common_cancel") }));
        expect(await getAllSiteUsage()).toHaveLength(1);
        expect(await fakeBrowser.action.getBadgeText({})).toBe("3M");

        const realSetBadgeText = fakeBrowser.action.setBadgeText.bind(fakeBrowser.action);
        let releaseBadge: (() => void) | undefined;
        const badgeGate = new Promise<void>((resolve) => {
            releaseBadge = resolve;
        });
        spies.push(
            spyOn(fakeBrowser.action, "setBadgeText").mockImplementation((details) =>
                badgeGate.then(() => realSetBadgeText(details)),
            ),
        );

        await user.click(trigger);
        await user.click(await screen.findByRole("button", { name: t("common_continue") }));

        await waitFor(() => {
            expect(trigger).toBeDisabled();
        });

        releaseBadge?.();
        await waitFor(() => {
            expect(trigger).not.toBeDisabled();
        });

        expect(await getAllSiteUsage()).toEqual([]);
        expect(await getAllWatchHistory()).toEqual([]);
        expect(await getVideoMetadataByVideoKey(videoKey)).toBeUndefined();
        expect(await fakeBrowser.action.getBadgeText({})).toBe("");
    });

    test("says so in the dialog when clearing fails, and works on the next try", async () => {
        await addSiteUsage({ [origin("https://www.youtube.com")]: 2_500_000 });
        const clearSpy = spyOn(IDBObjectStore.prototype, "clear").mockImplementation(() => {
            throw new Error("clear failed");
        });
        spies.push(
            spyOn(console, "error").mockImplementation(() => {}),
            clearSpy,
        );

        const { user } = renderApp(<ClearUsageButton isEmpty={false} />, { providers: "query" });

        const trigger = screen.getByRole("button", { name: t("dashboard_clearAllUsage") });
        await user.click(trigger);
        await user.click(await screen.findByRole("button", { name: t("common_continue") }));

        expect(await screen.findByRole("alert")).toHaveTextContent(t("common_somethingWentWrong"));
        expect(await getAllSiteUsage()).toHaveLength(1);

        clearSpy.mockRestore();
        await user.click(screen.getByRole("button", { name: t("common_continue") }));
        await waitFor(() => {
            expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
        });
        expect(await getAllSiteUsage()).toEqual([]);
    });
});

function button(name: string) {
    return screen.getByRole("button", { name });
}

describe("FooterBtns", () => {
    const day = dateKey("2026-05-20");
    const usage: SiteUsage[] = [{ day, usage: { [origin("https://www.youtube.com")]: 1_000 } }];

    test("disables Clear, Export PNG and Export JSON without usage, and explains why on hover", async () => {
        speedUpTimers();
        const { user } = renderApp(<FooterBtnsHarness usage={[]} />, { providers: "query" });

        expect(button(t("dashboard_clearAllUsage"))).toBeDisabled();
        expect(button(t("dashboard_exportPng"))).toBeDisabled();
        expect(button(t("dashboard_exportJson"))).toBeDisabled();
        expect(button(t("dashboard_importJson"))).toBeEnabled();

        await user.hover(button(t("dashboard_exportJson")));
        expect(await screen.findByText(t("dashboard_noUsageToExport"))).toBeInTheDocument();
    });

    test("keeps Clear enabled while watched videos remain without site usage", async () => {
        await addWatchHistory({ [toVideoKey("youtube", "dQw4w9WgXcQ")]: 2_500_000 });
        renderApp(<FooterBtnsHarness usage={[]} />, { providers: "query" });

        await waitFor(() => {
            expect(button(t("dashboard_clearAllUsage"))).toBeEnabled();
        });
        expect(button(t("dashboard_exportJson"))).toBeDisabled();
    });

    test("displays errors from Export and clears stale errors when starting Import", async () => {
        const clickedInputs = interceptFileInputClick();
        await setAllSiteUsage(usage);
        spies.push(
            spyOn(URL, "createObjectURL").mockImplementation(() => {
                throw new Error("blob creation failed");
            }),
        );
        const { user } = renderApp(<FooterBtnsHarness usage={usage} />, { providers: "query" });

        await user.click(button(t("dashboard_exportJson")));
        expect(await screen.findByText("blob creation failed")).toBeInTheDocument();

        await user.click(button(t("dashboard_importJson")));
        await user.click(await screen.findByRole("button", { name: t("common_continue") }));
        expect(clickedInputs).toHaveLength(1);
        await waitFor(() => {
            expect(screen.queryByText("blob creation failed")).not.toBeInTheDocument();
        });
    });
});
