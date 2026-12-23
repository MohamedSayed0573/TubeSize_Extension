import type { LiveCheckResult, LiveCheckStatus, LiveReport } from "./types";

const STATUS_LABEL: Record<LiveCheckStatus, string> = {
    passed: "✅ passed",
    failed: "❌ failed",
    inconclusive: "⚠️ inconclusive",
};

function literalCell(text: string): string {
    const safe = text
        .replaceAll(/\s+/g, " ")
        .replaceAll("`", "'")
        .replaceAll("\\", "/")
        .replaceAll("|", "\\|")
        .trim();
    return safe ? `\`${safe}\`` : "";
}

function checkSummary(check: LiveCheckResult): string {
    return check.status === "passed" ? check.detail : (check.error ?? "Failed");
}

export function formatLiveReportMarkdown(report: LiveReport): string {
    const rows = report.checks.map(
        (check) =>
            `| \`${check.name}\` | ${STATUS_LABEL[check.status]} | ${(check.durationMs / 1000).toFixed(1)}s | ${literalCell(checkSummary(check))} | ${check.url ? `<${check.url}>` : ""} |`,
    );
    const lines = [
        `## TubeSize live checks: ${STATUS_LABEL[report.status]}`,
        "",
        "| Check | Status | Time | Result | URL |",
        "| --- | --- | --- | --- | --- |",
        ...rows,
        "",
        `${report.issues.length} extension runtime issue(s) in ${(report.totalDurationMs / 1000).toFixed(1)}s.`,
    ];
    if (report.status === "inconclusive") {
        lines.push(
            "",
            "Inconclusive means an upstream site was unreachable, rate limited, or bot gated, so the extractor could not be judged. It is not a failure.",
        );
    }
    return `${lines.join("\n")}\n`;
}
