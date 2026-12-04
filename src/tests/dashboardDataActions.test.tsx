import {
    afterEach,
    beforeEach,
    describe,
    expect,
    mock,
    setSystemTime,
    spyOn,
    test,
} from "bun:test";

import { AlertDestructive } from "@components/alertDestructive";
import { toDateKey } from "@lib/dateUtils";
import { toOrigin } from "@lib/domain";
import { toVideoKey } from "@lib/platformUrl";
import ClearUsageButton from "@pages/dashboard/overview/clearUsageButton";
import { ExportToJsonBtn } from "@pages/dashboard/overview/exportToJsonBtn";
import { FooterBtns } from "@pages/dashboard/overview/footerBtns";
import { ImportJson } from "@pages/dashboard/overview/importJson";
import { fakeBrowser } from "@webext-core/fake-browser";
import { useState } from "react";

import { refreshUsageBadge } from "@/badge";
import {
    addSiteUsage,
    addVideoMetadata,
    addWatchHistory,
    clearDatabaseData,
    getAllSiteUsage,
    getAllWatchHistory,
    getVideoMetadataByVideoKey,
    setAllSiteUsage,
    type SiteUsage,
} from "@/db";
import { t } from "@/i18n/t";

import { renderApp, screen, waitFor } from "./render";

function origin(url: string) {
    const parsed = toOrigin(url);
    if (!parsed) throw new Error(`Invalid test origin: ${url}`);
    return parsed;
}

function dateKey(value: string) {
    const parsed = toDateKey(value);
    if (!parsed) throw new Error(`Invalid test date key: ${value}`);
    return parsed;
}

function createJsonFile(content: string, name = "usage.json"): File {
    return new File([content], name, { type: "application/json" });
}

function FooterBtnsHarness() {
    const [error, setError] = useState<Error>();
    return (
        <>
            {error && (
                <AlertDestructive title={error.message} onClose={() => setError(undefined)} />
            )}
            <FooterBtns setError={setError} />
        </>
    );
}

describe("dashboard data lifecycle UI (Import, Export, Clear)", () => {
    const spies: Array<{ mockRestore: () => void }> = [];

    beforeEach(async () => {
        await clearDatabaseData();
    });

    afterEach(() => {
        setSystemTime();
        for (const spy of spies.splice(0)) {
            spy.mockRestore();
        }
    });

    function interceptFileInputClick() {
        const clickedInputs: HTMLInputElement[] = [];
        const spy = spyOn(HTMLInputElement.prototype, "click").mockImplementation(function (
            this: HTMLInputElement,
        ) {
            if (this.type === "file") {
                clickedInputs.push(this);
            }
        });
        spies.push(spy);
        return clickedInputs;
    }

    describe("ImportJson", () => {
        test("imports valid JSON directly without a confirmation dialog when database is empty and refreshes badge", async () => {
            setSystemTime(new Date("2026-05-20T12:00:00"));
            const clickedInputs = interceptFileInputClick();
            const setError = mock<(value: React.SetStateAction<Error | undefined>) => void>();

            const { user } = renderApp(<ImportJson setError={setError} />, {
                providers: "query",
            });

            const importButton = screen.getByRole("button", { name: t("dashboard_importJson") });
            await user.click(importButton);

            expect(screen.queryByText(t("common_areYouSure"))).not.toBeInTheDocument();
            expect(setError).toHaveBeenCalledWith(undefined);
            expect(clickedInputs).toHaveLength(1);
            const input = clickedInputs[0]!;
            expect(input.accept).toBe(".json");

            const yt = origin("https://www.youtube.com");
            const importedRows: SiteUsage[] = [
                { day: dateKey("2026-05-20"), usage: { [yt]: 2_000_000 } },
            ];
            await user.upload(input, createJsonFile(JSON.stringify(importedRows)));

            await waitFor(async () => {
                expect(await getAllSiteUsage()).toEqual(importedRows);
            });
            await waitFor(async () => {
                expect(await fakeBrowser.action.getBadgeText({})).toBe("2M");
            });
            expect(setError).toHaveBeenCalledTimes(1);
        });

        test("shows overwrite confirmation dialog when usage exists, respects Cancel, and imports on Continue", async () => {
            setSystemTime(new Date("2026-05-20T12:00:00"));
            const yt = origin("https://www.youtube.com");
            const gh = origin("https://github.com");
            const existingRows: SiteUsage[] = [
                { day: dateKey("2026-05-19"), usage: { [yt]: 500_000 } },
            ];
            await setAllSiteUsage(existingRows);

            const clickedInputs = interceptFileInputClick();
            const setError = mock<(value: React.SetStateAction<Error | undefined>) => void>();

            const { user } = renderApp(<ImportJson setError={setError} />, {
                providers: "query",
            });

            // Wait for live Dexie query to hydrate so ImportJson switches to AlertDialogBasic.
            await waitFor(() => {
                const trigger = screen.getByRole("button", { name: t("dashboard_importJson") });
                expect(trigger).toHaveAttribute("aria-haspopup", "dialog");
            });

            await user.click(screen.getByRole("button", { name: t("dashboard_importJson") }));
            expect(await screen.findByText(t("dashboard_importWarning"))).toBeInTheDocument();

            await user.click(screen.getByRole("button", { name: t("common_cancel") }));
            expect(clickedInputs).toHaveLength(0);
            expect(await getAllSiteUsage()).toEqual(existingRows);

            await user.click(screen.getByRole("button", { name: t("dashboard_importJson") }));
            await user.click(await screen.findByRole("button", { name: t("common_continue") }));

            expect(clickedInputs).toHaveLength(1);
            const replacementRows: SiteUsage[] = [
                { day: dateKey("2026-05-20"), usage: { [gh]: 3_000_000 } },
            ];
            const input = clickedInputs[0]!;
            await user.upload(input, createJsonFile(JSON.stringify(replacementRows)));

            await waitFor(async () => {
                expect(await getAllSiteUsage()).toEqual(replacementRows);
            });
            await waitFor(async () => {
                expect(await fakeBrowser.action.getBadgeText({})).toBe("3M");
            });
        });

        test("reports corrupt JSON via setError without modifying existing usage data", async () => {
            const yt = origin("https://www.youtube.com");
            const existingRows: SiteUsage[] = [
                { day: dateKey("2026-05-19"), usage: { [yt]: 1_000 } },
            ];
            await setAllSiteUsage(existingRows);

            const clickedInputs = interceptFileInputClick();
            const consoleErrorSpy = spyOn(console, "error").mockImplementation(() => {});
            spies.push(consoleErrorSpy);
            const setError = mock<(value: React.SetStateAction<Error | undefined>) => void>();

            const { user } = renderApp(<ImportJson setError={setError} />, {
                providers: "query",
            });

            await waitFor(() => {
                expect(
                    screen.getByRole("button", { name: t("dashboard_importJson") }),
                ).toHaveAttribute("aria-haspopup", "dialog");
            });

            await user.click(screen.getByRole("button", { name: t("dashboard_importJson") }));
            await user.click(await screen.findByRole("button", { name: t("common_continue") }));

            const input = clickedInputs[0]!;
            await user.upload(input, createJsonFile("{not valid json"));

            await waitFor(() => {
                expect(setError).toHaveBeenCalledTimes(2);
            });
            const reportedError = setError.mock.calls[1]?.[0];
            expect(reportedError).toBeInstanceOf(Error);
            expect(consoleErrorSpy).toHaveBeenCalledTimes(1);
            expect(await getAllSiteUsage()).toEqual(existingRows);
        });

        test("reports schema validation errors via setError without modifying existing usage data", async () => {
            const yt = origin("https://www.youtube.com");
            const existingRows: SiteUsage[] = [
                { day: dateKey("2026-05-19"), usage: { [yt]: 2_000 } },
            ];
            await setAllSiteUsage(existingRows);

            const clickedInputs = interceptFileInputClick();
            const consoleErrorSpy = spyOn(console, "error").mockImplementation(() => {});
            spies.push(consoleErrorSpy);
            const setError = mock<(value: React.SetStateAction<Error | undefined>) => void>();

            const { user } = renderApp(<ImportJson setError={setError} />, {
                providers: "query",
            });

            await waitFor(() => {
                expect(
                    screen.getByRole("button", { name: t("dashboard_importJson") }),
                ).toHaveAttribute("aria-haspopup", "dialog");
            });

            await user.click(screen.getByRole("button", { name: t("dashboard_importJson") }));
            await user.click(await screen.findByRole("button", { name: t("common_continue") }));

            const input = clickedInputs[0]!;
            await user.upload(
                input,
                createJsonFile(
                    JSON.stringify([
                        { day: "2026-02-30", usage: { "https://www.youtube.com": 1_000 } },
                    ]),
                ),
            );

            await waitFor(() => {
                expect(setError).toHaveBeenCalledTimes(2);
            });
            const reportedError = setError.mock.calls[1]?.[0];
            expect(reportedError).toBeInstanceOf(Error);
            expect(consoleErrorSpy).toHaveBeenCalledTimes(1);
            expect(await getAllSiteUsage()).toEqual(existingRows);
        });

        test("ignores empty file selection when the file picker is cancelled", async () => {
            const clickedInputs = interceptFileInputClick();
            const setError = mock<(value: React.SetStateAction<Error | undefined>) => void>();

            const { user } = renderApp(<ImportJson setError={setError} />, {
                providers: "query",
            });

            await user.click(screen.getByRole("button", { name: t("dashboard_importJson") }));
            expect(clickedInputs).toHaveLength(1);

            const input = clickedInputs[0]!;
            await user.upload(input, []);

            await new Promise((resolve) => setTimeout(resolve, 10));
            expect(setError).toHaveBeenCalledTimes(1);
            expect(setError).toHaveBeenCalledWith(undefined);
            expect(await getAllSiteUsage()).toEqual([]);
        });

        test("wraps non-Error file read rejections into an Error instance", async () => {
            const clickedInputs = interceptFileInputClick();
            const consoleErrorSpy = spyOn(console, "error").mockImplementation(() => {});
            spies.push(consoleErrorSpy);
            const setError = mock<(value: React.SetStateAction<Error | undefined>) => void>();

            const { user } = renderApp(<ImportJson setError={setError} />, {
                providers: "query",
            });

            await user.click(screen.getByRole("button", { name: t("dashboard_importJson") }));
            const input = clickedInputs[0]!;

            const unreadableFile = createJsonFile("[]");
            spyOn(unreadableFile, "text").mockRejectedValue("disk read failed");
            await user.upload(input, unreadableFile);

            await waitFor(() => {
                expect(setError).toHaveBeenCalledTimes(2);
            });
            const reportedError = setError.mock.calls[1]?.[0];
            expect(reportedError).toBeInstanceOf(Error);
            expect((reportedError as Error).message).toBe("disk read failed");
        });
    });

    describe("ExportToJsonBtn", () => {
        test("reports dashboard_noUsageToExport error when database is empty", async () => {
            const createObjectUrlSpy = spyOn(URL, "createObjectURL");
            spies.push(createObjectUrlSpy);
            const setError = mock<(value: React.SetStateAction<Error | undefined>) => void>();

            const { user } = renderApp(<ExportToJsonBtn setError={setError} />, {
                providers: "query",
            });

            await user.click(screen.getByRole("button", { name: t("dashboard_exportJson") }));

            await waitFor(() => {
                expect(setError).toHaveBeenCalledTimes(1);
            });
            const reportedError = setError.mock.calls[0]?.[0];
            expect(reportedError).toBeInstanceOf(Error);
            expect((reportedError as Error).message).toBe(t("dashboard_noUsageToExport"));
            expect(createObjectUrlSpy).not.toHaveBeenCalled();
        });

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

            const setError = mock<(value: React.SetStateAction<Error | undefined>) => void>();
            const { user } = renderApp(<ExportToJsonBtn setError={setError} />, {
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

            await waitFor(
                () => {
                    expect(revokeObjectUrlSpy).toHaveBeenCalledWith("blob:tubesize-export-1");
                },
                { timeout: 2000 },
            );
        });

        test("forwards export exceptions (Error and non-Error) to setError", async () => {
            const yt = origin("https://www.youtube.com");
            await setAllSiteUsage([{ day: dateKey("2026-05-20"), usage: { [yt]: 1_000 } }]);

            const createObjectUrlSpy = spyOn(URL, "createObjectURL").mockImplementationOnce(() => {
                throw new Error("blob creation failed");
            });
            createObjectUrlSpy.mockImplementationOnce(() => {
                // eslint-disable-next-line no-throw-literal
                throw "non-error export failure";
            });
            spies.push(createObjectUrlSpy);

            const setError = mock<(value: React.SetStateAction<Error | undefined>) => void>();
            const { user } = renderApp(<ExportToJsonBtn setError={setError} />, {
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

            const { user } = renderApp(<ClearUsageButton />, { providers: "query" });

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

        test("logs errors and re-enables the clear button if clearing fails", async () => {
            const consoleErrorSpy = spyOn(console, "error").mockImplementation(() => {});
            const badgeError = new Error("badge update failed");
            const badgeSpy = spyOn(fakeBrowser.action, "setBadgeText").mockImplementation(() =>
                Promise.reject(badgeError),
            );
            spies.push(consoleErrorSpy, badgeSpy);

            const { user } = renderApp(<ClearUsageButton />, { providers: "query" });

            const trigger = screen.getByRole("button", { name: t("dashboard_clearAllUsage") });
            await user.click(trigger);
            await user.click(await screen.findByRole("button", { name: t("common_continue") }));

            await waitFor(() => {
                expect(consoleErrorSpy).toHaveBeenCalledWith(
                    "Failed to clear usage data:",
                    badgeError,
                );
            });
            expect(trigger).not.toBeDisabled();
        });
    });

    describe("FooterBtns error banner integration", () => {
        test("displays and dismisses errors from Export and clears stale errors when starting Import", async () => {
            const clickedInputs = interceptFileInputClick();
            const { user } = renderApp(<FooterBtnsHarness />, { providers: "query" });

            await user.click(screen.getByRole("button", { name: t("dashboard_exportJson") }));
            expect(await screen.findByText(t("dashboard_noUsageToExport"))).toBeInTheDocument();

            await user.click(screen.getByRole("button", { name: t("dashboard_importJson") }));
            expect(clickedInputs).toHaveLength(1);
            await waitFor(() => {
                expect(screen.queryByText(t("dashboard_noUsageToExport"))).not.toBeInTheDocument();
            });
        });
    });
});
