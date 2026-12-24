import { Button } from "@components/ui/button";
import {
    Dialog,
    DialogClose,
    DialogContent,
    DialogFooter,
    DialogTitle,
    DialogTrigger,
} from "@components/ui/dialog";
import { Tooltip, TooltipContent, TooltipTrigger } from "@components/ui/tooltip";
import { buildPngExportReport, type PngExportReport } from "@shared/domain/usageAggregation";
import { useRef, useState } from "react";

import type { SiteUsage } from "@/db";
import { t } from "@/i18n/t";

import { downloadBlob } from "./downloadBlob";
import {
    PNG_EXPORT_HEIGHT,
    PNG_EXPORT_SCALE,
    PNG_EXPORT_WIDTH,
    PngExportCard,
} from "./pngExportCard";

const PREVIEW_SCALE = 0.75;
const COPIED_LABEL_MS = 2000;

async function renderPng(card: HTMLElement): Promise<Blob> {
    const { domToBlob } = await import("modern-screenshot");
    return domToBlob(card, {
        width: PNG_EXPORT_WIDTH,
        height: PNG_EXPORT_HEIGHT,
        scale: PNG_EXPORT_SCALE,
        type: "image/png",
    });
}

function pngFileName(report: PngExportReport) {
    return `tubesize-last-30-days-${report.days.at(-1)!.date}.png`;
}

export function ExportPngBtn({
    usage,
    setError,
}: {
    usage: SiteUsage[];
    setError: React.Dispatch<React.SetStateAction<Error | undefined>>;
}) {
    const report = buildPngExportReport(usage);
    const cardRef = useRef<HTMLDivElement>(null);
    const [open, setOpen] = useState(false);
    const [busy, setBusy] = useState(false);
    const [copied, setCopied] = useState(false);

    if (!report) {
        return (
            <Tooltip>
                <TooltipTrigger delay={200} render={<span className="block w-full" />}>
                    <Button variant="outline" className="w-full" disabled>
                        {t("dashboard_exportPng")}
                    </Button>
                </TooltipTrigger>
                <TooltipContent>{t("dashboard_exportPngEmpty")}</TooltipContent>
            </Tooltip>
        );
    }

    function runWithCard(action: (card: HTMLElement) => Promise<void>) {
        const card = cardRef.current;
        if (!card) return;
        setBusy(true);
        action(card)
            .catch((err: unknown) => {
                setOpen(false);
                setError(err instanceof Error ? err : new Error(String(err)));
            })
            .finally(() => setBusy(false));
    }

    const download = (card: HTMLElement) =>
        renderPng(card).then((blob) => downloadBlob(blob, pngFileName(report)));

    const copy = async (card: HTMLElement) => {
        await navigator.clipboard.write([new ClipboardItem({ "image/png": renderPng(card) })]);
        setCopied(true);
        setTimeout(() => setCopied(false), COPIED_LABEL_MS);
    };

    return (
        <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger render={<Button variant="outline" className="w-full" />}>
                {t("dashboard_exportPng")}
            </DialogTrigger>
            <DialogContent>
                <DialogTitle className="sr-only">{t("dashboard_exportPng")}</DialogTitle>
                <div
                    className="relative overflow-hidden rounded-lg"
                    style={{
                        width: PNG_EXPORT_WIDTH * PREVIEW_SCALE,
                        height: PNG_EXPORT_HEIGHT * PREVIEW_SCALE,
                    }}
                >
                    <div
                        className="absolute top-0 left-0 origin-top-left"
                        style={{ transform: `scale(${PREVIEW_SCALE})` }}
                    >
                        <PngExportCard ref={cardRef} report={report} />
                    </div>
                </div>
                <DialogFooter>
                    <DialogClose render={<Button variant="ghost" />}>
                        {t("common_close")}
                    </DialogClose>
                    <Button variant="outline" disabled={busy} onClick={() => runWithCard(copy)}>
                        {t(copied ? "dashboard_imageCopied" : "dashboard_copyImage")}
                    </Button>
                    <Button disabled={busy} onClick={() => runWithCard(download)}>
                        {t("dashboard_downloadPng")}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
