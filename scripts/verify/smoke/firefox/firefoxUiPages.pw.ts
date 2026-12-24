import { inspectUiReadiness, type UiReadinessResult } from "../../browser";
import { type FirefoxExtensionSession } from "../../firefox/browser";
import { expect, test } from "../helpers/firefoxFixtures";

interface FirefoxUiProbeResult extends UiReadinessResult {
    text: string;
}

const FIREFOX_UI_PROBE_EXPR = `(() => {
    const s = (${inspectUiReadiness.toString()})();
    const text = (document.getElementById("root")?.innerText || "").replace(/\\s+/g, " ").trim();
    return { ...s, text };
})()`;

async function probeUiPage(
    session: FirefoxExtensionSession,
    opts: {
        urlSubstring: string;
        tabUrl: string;
        requiredTexts: readonly string[];
        description: string;
    },
): Promise<{ tabId: number; state: FirefoxUiProbeResult }> {
    const tabId = await session.evalBg<number>(
        `(async () => {
            const tab = await browser.tabs.create({ url: browser.runtime.getURL(${JSON.stringify(opts.tabUrl)}) });
            return tab.id;
        })()`,
    );
    let state: FirefoxUiProbeResult | undefined;
    await expect
        .poll(
            async () => {
                state = await session.evalInUrlTarget<FirefoxUiProbeResult>(
                    opts.urlSubstring,
                    FIREFOX_UI_PROBE_EXPR,
                );
                return (
                    (state.textLength > 0 && state.hasErrorBoundary) ||
                    (state.ready &&
                        !state.hasErrorBoundary &&
                        opts.requiredTexts.every((expected) => state!.text.includes(expected)))
                );
            },
            { timeout: 8_000, message: opts.description },
        )
        .toBe(true);

    expect(state?.hasErrorBoundary, `${opts.urlSubstring} rendered error boundary`).toBe(false);
    expect(state?.ready, `${opts.urlSubstring} did not become ready`).toBe(true);
    return { tabId, state: state! };
}

test("firefox-ui-pages", async ({ firefoxSession }) => {
    const dash = await probeUiPage(firefoxSession, {
        urlSubstring: "dashboard.html",
        tabUrl: "dashboard.html#/daily",
        requiredTexts: ["TODAY", "LIFETIME"],
        description: "Firefox Dashboard overview settle",
    });
    const popup = await probeUiPage(firefoxSession, {
        urlSubstring: "popup.html",
        tabUrl: "popup.html#/",
        requiredTexts: ["TubeSize", "Settings", "Dashboard"],
        description: "Firefox Popup shell settle",
    });

    await firefoxSession.evalBg(`browser.tabs.remove([${dash.tabId}, ${popup.tabId}])`);
});
