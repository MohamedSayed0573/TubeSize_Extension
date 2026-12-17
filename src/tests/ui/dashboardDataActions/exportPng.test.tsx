import { describe, expect, mock, setSystemTime, spyOn, test } from "bun:test";

import { ExportPngBtn } from "@pages/dashboard/overview/exportPngBtn";
import { within } from "@testing-library/react";

import type { SiteUsage } from "@/db";
import { t } from "@/i18n/t";

import { renderApp, screen, waitFor } from "../../render";
import { dateKey, origin, setupDashboardDataActionsHarness } from "./helpers";

const domToBlob = mock((_node: Node, _options?: object) =>
    Promise.resolve(new Blob(["png"], { type: "image/png" })),
);
void mock.module("modern-screenshot", () => ({ domToBlob }));

const { spies } = setupDashboardDataActionsHarness();

const yt = origin("https://www.youtube.com");
const gh = origin("https://github.com");

// Today is 2026-12-17, so the last 30 days run from 2026-11-18 to 2026-12-17.
const usage: SiteUsage[] = [
    { day: dateKey("2026-11-17"), usage: { [gh]: 9_000_000_000 } }, // 31 days back: excluded
    { day: dateKey("2026-11-18"), usage: { [gh]: 4_000_000_000 } },
    { day: dateKey("2026-12-01"), usage: { [yt]: 6_500_000_000 } },
    { day: dateKey("2026-12-17"), usage: { [yt]: 1_000_000_000, [gh]: 500_000_000 } },
];

function renderExportPngBtn(siteUsage: SiteUsage[]) {
    setSystemTime(new Date("2026-12-17T12:00:00"));
    const setError = mock<(value: React.SetStateAction<Error | undefined>) => void>();
    return { ...renderApp(<ExportPngBtn usage={siteUsage} setError={setError} />), setError };
}

describe("ExportPngBtn", () => {
    test("is disabled and explains why when the last 30 days have no usage", async () => {
        const { user } = renderExportPngBtn([
            { day: dateKey("2026-11-17"), usage: { [yt]: 5_000_000 } },
        ]);

        const button = screen.getByRole("button", { name: t("dashboard_exportPng") });
        expect(button).toBeDisabled();

        await user.hover(button);
        expect(await screen.findByText(t("dashboard_exportPngEmpty"))).toBeInTheDocument();
    });

    test("previews the last 30 days' total, daily average and busiest day, without site names", async () => {
        const { user } = renderExportPngBtn(usage);

        await user.click(screen.getByRole("button", { name: t("dashboard_exportPng") }));

        const dialog = await screen.findByRole("dialog", { name: t("dashboard_exportPng") });
        const stat = (name: string) => within(dialog).getByRole("figure", { name });
        expect(stat(t("common_total"))).toHaveTextContent("12 GB");
        expect(stat(t("dashboard_dailyAverage"))).toHaveTextContent("400 MB");
        expect(stat(t("dashboard_busiestDay"))).toHaveTextContent("6.5 GB");
        expect(stat(t("dashboard_busiestDay"))).toHaveTextContent("Dec 1, 2026");
        expect(dialog).not.toHaveTextContent(/youtube|github/i);
    });

    test("downloads the previewed card as a 2x 16:9 PNG named after today", async () => {
        const createObjectUrlSpy = spyOn(URL, "createObjectURL").mockImplementation(
            () => "blob:tubesize-png",
        );
        const downloads: string[] = [];
        const anchorClickSpy = spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(
            function (this: HTMLAnchorElement) {
                downloads.push(this.download);
            },
        );
        spies.push(createObjectUrlSpy, anchorClickSpy);
        const { user, setError } = renderExportPngBtn(usage);

        await user.click(screen.getByRole("button", { name: t("dashboard_exportPng") }));
        const dialog = await screen.findByRole("dialog");
        await user.click(within(dialog).getByRole("button", { name: t("dashboard_downloadPng") }));

        await waitFor(() => expect(downloads).toEqual(["tubesize-last-30-days-2026-12-17.png"]));
        expect(setError).not.toHaveBeenCalled();
        const [capturedNode, options] = domToBlob.mock.lastCall!;
        expect(capturedNode).toHaveTextContent("12 GB");
        expect(dialog).toContainElement(capturedNode as HTMLElement);
        expect(options).toMatchObject({ width: 960, height: 540, scale: 2, type: "image/png" });
    });
});
