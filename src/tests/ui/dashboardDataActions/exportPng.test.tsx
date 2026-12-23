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

function renderExportPngBtn(siteUsage: SiteUsage[], now = "2026-12-17T12:00:00") {
    setSystemTime(new Date(now));
    const setError = mock<(value: React.SetStateAction<Error | undefined>) => void>();
    return { ...renderApp(<ExportPngBtn usage={siteUsage} setError={setError} />), setError };
}

async function openDialog(user: ReturnType<typeof renderExportPngBtn>["user"]) {
    await user.click(screen.getByRole("button", { name: t("dashboard_exportPng") }));
    const dialog = await screen.findByRole("dialog");
    const button = (name: string) => within(dialog).getByRole("button", { name });
    return {
        dialog,
        downloadBtn: button(t("dashboard_downloadPng")),
        copyBtn: button(t("dashboard_copyImage")),
    };
}

/** Like a real clipboard, `write` settles only once the PNG promised to `ClipboardItem` does. */
function stubClipboardWrite() {
    const copied: Blob[] = [];
    // `userEvent.setup()` installs its own `navigator.clipboard`, so call this after rendering.
    const writeSpy = spyOn(navigator.clipboard, "write").mockImplementation(async (items) => {
        for (const item of items) copied.push(await item.getType("image/png"));
    });
    spies.push(writeSpy);
    return { copied, writeSpy };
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
        expect(stat(t("dashboard_exportPngDailyAverage"))).toHaveTextContent("400 MB");
        expect(stat(t("dashboard_busiestDay"))).toHaveTextContent("6.5 GB");
        expect(stat(t("dashboard_busiestDay"))).toHaveTextContent("Dec 1, 2026");
        expect(dialog).not.toHaveTextContent(/youtube|github/i);
    });

    test("dates every bar, naming the month on the first day and on the 1st", async () => {
        const { user } = renderExportPngBtn(usage);

        await user.click(screen.getByRole("button", { name: t("dashboard_exportPng") }));

        expect(await screen.findByRole("dialog")).toHaveTextContent(
            "18Nov1920212223242526272829301Dec234567891011121314151617Today",
        );
    });

    test("drops the month name that would overlap a neighbouring day's caption", async () => {
        // The 30 days run from Nov 30 to Dec 29, so "Nov" would collide with "Dec".
        const { user } = renderExportPngBtn(usage, "2026-12-29T12:00:00");

        await user.click(screen.getByRole("button", { name: t("dashboard_exportPng") }));

        expect(await screen.findByRole("dialog")).toHaveTextContent(/301Dec23.*2829Today/);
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

    test("copies the previewed card to the clipboard as a PNG and confirms it", async () => {
        const { user, setError } = renderExportPngBtn(usage);
        const { copied } = stubClipboardWrite();
        const { dialog, copyBtn } = await openDialog(user);

        await user.click(copyBtn);

        await waitFor(() => expect(copyBtn).toHaveTextContent(t("dashboard_imageCopied")));
        expect(copied).toHaveLength(1);
        expect(copied[0]!.type).toBe("image/png");
        expect(await copied[0]!.text()).toBe("png");
        expect(dialog).toContainElement(domToBlob.mock.lastCall![0] as HTMLElement);
        expect(setError).not.toHaveBeenCalled();
    });

    test.each(["downloadBtn", "copyBtn"] as const)(
        "keeps both actions disabled until the PNG started by %s is ready",
        async (action) => {
            spies.push(
                spyOn(URL, "createObjectURL").mockImplementation(() => "blob:tubesize-png"),
                spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined),
            );
            const png = Promise.withResolvers<Blob>();
            domToBlob.mockImplementationOnce(() => png.promise);
            const { user } = renderExportPngBtn(usage);
            stubClipboardWrite();
            const buttons = await openDialog(user);

            await user.click(buttons[action]);
            expect(buttons.downloadBtn).toBeDisabled();
            expect(buttons.copyBtn).toBeDisabled();

            png.resolve(new Blob(["png"], { type: "image/png" }));
            await waitFor(() => expect(buttons.downloadBtn).toBeEnabled());
            expect(buttons.copyBtn).toBeEnabled();
        },
    );

    test.each(["downloadBtn", "copyBtn"] as const)(
        "closes the dialog and reports the error when rendering fails after %s",
        async (action) => {
            const error = new Error("render failed");
            domToBlob.mockImplementationOnce(() => Promise.reject(error));
            const { user, setError } = renderExportPngBtn(usage);
            stubClipboardWrite();
            const buttons = await openDialog(user);

            await user.click(buttons[action]);

            await waitFor(() => expect(setError).toHaveBeenCalledWith(error));
            await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
        },
    );

    test("closes the dialog and reports the error when the browser refuses the copy", async () => {
        const { user, setError } = renderExportPngBtn(usage);
        const { writeSpy } = stubClipboardWrite();
        const error = new Error("Write permission denied.");
        writeSpy.mockImplementation(() => Promise.reject(error));
        const { copyBtn } = await openDialog(user);

        await user.click(copyBtn);

        await waitFor(() => expect(setError).toHaveBeenCalledWith(error));
        await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
        expect(copyBtn).not.toHaveTextContent(t("dashboard_imageCopied"));
    });
});
