import { describe, expect, mock, setSystemTime, spyOn, test } from "bun:test";

import { ImportJson } from "@pages/dashboard/overview/importJson";
import { setRetentionDays } from "@shared/domain/retentionPolicy";
import { fakeBrowser } from "@webext-core/fake-browser";

import { getAllSiteUsage, setAllSiteUsage, type SiteUsage } from "@/db";
import { t } from "@/i18n/t";

import { renderApp, screen, waitFor } from "../../render";
import { createJsonFile, dateKey, origin, setupDashboardDataActionsHarness } from "./helpers";

const { interceptFileInputClick, spies } = setupDashboardDataActionsHarness();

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

    test.each<{ stored: string; rows: SiteUsage[]; warnings: string[] }>([
        { stored: "no usage", rows: [], warnings: [] },
        {
            stored: "existing usage",
            rows: [{ day: dateKey("2026-05-19"), usage: { [origin("https://github.com")]: 1 } }],
            warnings: [t("dashboard_importWarning")],
        },
    ])("warns that old days are dropped when a period is set, with $stored", async (row) => {
        await setAllSiteUsage(row.rows);
        await setRetentionDays(90);
        const clickedInputs = interceptFileInputClick();
        const { user } = renderApp(<ImportJson setError={() => {}} />, { providers: "query" });

        const expected = [t("dashboard_importRetentionWarning", [90]), ...row.warnings].join(" ");
        await waitFor(() => {
            expect(screen.getByRole("button", { name: t("dashboard_importJson") })).toHaveAttribute(
                "aria-haspopup",
                "dialog",
            );
        });
        await user.click(screen.getByRole("button", { name: t("dashboard_importJson") }));

        expect(await screen.findByText(expected)).toBeInTheDocument();
        expect(clickedInputs).toHaveLength(0);
    });

    test("reports corrupt JSON via setError without modifying existing usage data", async () => {
        const yt = origin("https://www.youtube.com");
        const existingRows: SiteUsage[] = [{ day: dateKey("2026-05-19"), usage: { [yt]: 1_000 } }];
        await setAllSiteUsage(existingRows);

        const clickedInputs = interceptFileInputClick();
        const consoleErrorSpy = spyOn(console, "error").mockImplementation(() => {});
        spies.push(consoleErrorSpy);
        const setError = mock<(value: React.SetStateAction<Error | undefined>) => void>();

        const { user } = renderApp(<ImportJson setError={setError} />, {
            providers: "query",
        });

        await waitFor(() => {
            expect(screen.getByRole("button", { name: t("dashboard_importJson") })).toHaveAttribute(
                "aria-haspopup",
                "dialog",
            );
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
        expect(consoleErrorSpy).toHaveBeenCalledWith(reportedError);
        expect(await getAllSiteUsage()).toEqual(existingRows);
    });

    test("reports schema validation errors via setError without modifying existing usage data", async () => {
        const yt = origin("https://www.youtube.com");
        const existingRows: SiteUsage[] = [{ day: dateKey("2026-05-19"), usage: { [yt]: 2_000 } }];
        await setAllSiteUsage(existingRows);

        const clickedInputs = interceptFileInputClick();
        const consoleErrorSpy = spyOn(console, "error").mockImplementation(() => {});
        spies.push(consoleErrorSpy);
        const setError = mock<(value: React.SetStateAction<Error | undefined>) => void>();

        const { user } = renderApp(<ImportJson setError={setError} />, {
            providers: "query",
        });

        await waitFor(() => {
            expect(screen.getByRole("button", { name: t("dashboard_importJson") })).toHaveAttribute(
                "aria-haspopup",
                "dialog",
            );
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
        expect(consoleErrorSpy).toHaveBeenCalledWith(reportedError);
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
