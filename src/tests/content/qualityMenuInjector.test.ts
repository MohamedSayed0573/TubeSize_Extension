import { afterEach, describe, expect, test } from "bun:test";

import type { DisplayFormat } from "@app-types/platforms.types";
import { within } from "@testing-library/dom";

import {
    clearQualityMenu,
    injectQualityMenu,
    KICK_QUALITY_MENU,
    TWITCH_QUALITY_MENU,
    YOUTUBE_QUALITY_MENU,
} from "@/entrypoints/content/qualityMenuInjector";

import { waitFor } from "../waitFor";

const controllers: AbortController[] = [];

function createSignal(): AbortController {
    const controller = new AbortController();
    controllers.push(controller);
    return controller;
}

afterEach(() => {
    while (controllers.length > 0) controllers.pop()?.abort();
    clearQualityMenu();
    document.body.replaceChildren();
});

function createSettingsMenu(qualityLabels: Array<{ label: string; isPremium?: boolean }> = []) {
    const settingsMenu = document.createElement("div");
    settingsMenu.className = "ytp-settings-menu";

    if (qualityLabels.length > 0) {
        settingsMenu.append(createQualityPanel(qualityLabels));
    }

    document.body.append(settingsMenu);
    return settingsMenu;
}

function createMenuItem(entry: { label: string; isPremium?: boolean }) {
    const menuItem = document.createElement("div");
    menuItem.className = "ytp-menuitem";
    const itemLabel = document.createElement("div");
    itemLabel.className = "ytp-menuitem-label";
    const innerDiv = document.createElement("div");
    const span = document.createElement("span");
    span.textContent = entry.label;
    if (entry.isPremium) {
        const premium = document.createElement("span");
        premium.className = "ytp-premium-label";
        premium.textContent = "Premium";
        span.append(premium);
    }
    innerDiv.append(span);
    itemLabel.append(innerDiv);
    menuItem.append(itemLabel);
    return menuItem;
}

function createQualityPanel(qualityLabels: Array<{ label: string; isPremium?: boolean }>) {
    const qualityPanel = document.createElement("div");
    qualityPanel.className = "ytp-panel ytp-quality-menu";

    const panelMenu = document.createElement("div");
    panelMenu.className = "ytp-panel-menu";

    for (const entry of qualityLabels) {
        panelMenu.append(createMenuItem(entry));
    }

    qualityPanel.append(panelMenu);
    return qualityPanel;
}

const sampleVodFormats: DisplayFormat[] = [
    {
        kind: "vod",
        key: 137,
        resolution: 1080,
        sizeBytes: 500_000_000,
        sizePerSecondBytes: 500_000_000 / 3600,
    },
    {
        kind: "vod",
        key: 136,
        resolution: 720,
        sizeBytes: 250_000_000,
        sizePerSecondBytes: 250_000_000 / 3600,
    },
];

const sampleLiveFormats: DisplayFormat[] = [
    {
        kind: "live",
        key: 1080,
        resolution: 1080,
        sizePerSecondBytes: 500_000,
    },
];

describe("qualityMenuInjector", () => {
    test("injects VOD format sizes while skipping Premium and Auto labels", async () => {
        const settingsMenu = createSettingsMenu([
            { label: "1080p", isPremium: true },
            { label: "1080p" },
            { label: "720p" },
            { label: "Auto" },
        ]);

        await injectQualityMenu(YOUTUBE_QUALITY_MENU, sampleVodFormats, createSignal().signal);

        const badges = [...settingsMenu.querySelectorAll(".tubesize-quality-menu-panel")].map(
            (node) => node.textContent,
        );
        expect(badges).toEqual(["500 MB", "250 MB"]);

        const labels = [...settingsMenu.querySelectorAll(".ytp-menuitem-label > div")];
        expect(labels[0]?.querySelector(".tubesize-quality-menu-panel")).not.toBeInTheDocument();
        expect(labels[1]?.querySelector(".tubesize-quality-menu-panel")).toHaveTextContent(
            "500 MB",
        );
        expect(labels[2]?.querySelector(".tubesize-quality-menu-panel")).toHaveTextContent(
            "250 MB",
        );
        expect(labels[3]?.querySelector(".tubesize-quality-menu-panel")).not.toBeInTheDocument();
    });

    test("observes dynamic quality menu mounts and renders live hourly rates", async () => {
        const settingsMenu = createSettingsMenu();

        await injectQualityMenu(YOUTUBE_QUALITY_MENU, sampleLiveFormats, createSignal().signal);
        expect(settingsMenu.querySelectorAll(".tubesize-quality-menu-panel")).toHaveLength(0);

        settingsMenu.append(createQualityPanel([{ label: "1080p" }]));
        expect(await within(settingsMenu).findByText("1.8 GB/hour")).toBeInTheDocument();
        expect(settingsMenu.querySelectorAll(".tubesize-quality-menu-panel")).toHaveLength(1);
    });

    test("reuses existing badges in place across observer mutations and clears on abort", async () => {
        const settingsMenu = createSettingsMenu([{ label: "1080p" }]);

        const firstController = createSignal();
        await injectQualityMenu(YOUTUBE_QUALITY_MENU, sampleVodFormats, firstController.signal);
        expect(settingsMenu.querySelectorAll(".tubesize-quality-menu-panel")).toHaveLength(1);
        const firstBadge = within(settingsMenu).getByText("500 MB");

        firstBadge.textContent = "stale";
        const panelMenu = settingsMenu.querySelector(".ytp-panel-menu");
        if (!panelMenu) throw new Error("Expected .ytp-panel-menu element");
        panelMenu.append(createMenuItem({ label: "720p" }));

        await waitFor(() => {
            expect(firstBadge).toHaveTextContent("500 MB");
        });
        expect(settingsMenu.querySelectorAll(".tubesize-quality-menu-panel")).toHaveLength(2);
        await Promise.resolve();

        const reusedBadges = [...settingsMenu.querySelectorAll(".tubesize-quality-menu-panel")];
        expect(reusedBadges).toHaveLength(2);
        expect(reusedBadges[0]).toBe(firstBadge);
        expect(reusedBadges.map((node) => node.textContent)).toEqual(["500 MB", "250 MB"]);

        firstController.abort();
        expect(settingsMenu.querySelectorAll(".tubesize-quality-menu-panel")).toHaveLength(0);

        const secondController = createSignal();
        await injectQualityMenu(
            YOUTUBE_QUALITY_MENU,
            [
                {
                    kind: "vod",
                    key: 137,
                    resolution: 1080,
                    sizeBytes: 900_000_000,
                    sizePerSecondBytes: 250_000,
                },
            ],
            secondController.signal,
        );
        expect(await within(settingsMenu).findByText("900 MB")).toBeInTheDocument();
        expect(settingsMenu.querySelectorAll(".tubesize-quality-menu-panel")).toHaveLength(1);

        secondController.abort();
        expect(settingsMenu.querySelectorAll(".tubesize-quality-menu-panel")).toHaveLength(0);
    });
});

// Mirrors the Twitch player settings menu (captured 2026-12-18): it is portaled
// into a body-level `.tw-dialog-layer`, and each tier is a radio whose label
// nests the tier text in hashed-class divs, e.g. `1080p60<span>(Source)</span>`.
function twitchQualityOption(labelHtml: string) {
    return `<div role="menuitemradio"><div class="tw-radio" data-a-target="player-settings-submenu-quality-option">
        <input type="radio" name="player-settings-submenu-quality-option" />
        <label class="tw-radio__label"><div class="Layout-a">${labelHtml}</div></label>
    </div></div>`;
}

function mountTwitchQualityMenu(labelsHtml: string[]) {
    const layer = document.createElement("div");
    layer.className = "tw-dialog-layer";
    layer.innerHTML = `<div data-a-target="player-settings-menu">${labelsHtml
        .map(twitchQualityOption)
        .join("")}</div>`;
    document.body.append(layer);
    return layer;
}

// Mirrors Kick's Radix player settings dropdown (captured 2026-12-18).
function mountKickQualityMenu(rowsHtml: string[]) {
    const wrapper = document.createElement("div");
    wrapper.setAttribute("data-radix-popper-content-wrapper", "");
    wrapper.innerHTML = `<div role="menu" data-radix-menu-content="">
        <div role="menuitem"><span class="sr-only">Back</span>Quality</div>
        ${rowsHtml.map((row) => `<div role="menuitemradio">${row}</div>`).join("")}
    </div>`;
    document.body.append(wrapper);
    return wrapper;
}

const twitchLiveFormats: DisplayFormat[] = [
    { kind: "live", key: 1080, resolution: 1080, sizePerSecondBytes: 1_000_000 },
    { kind: "live", key: 720, resolution: 720, sizePerSecondBytes: 500_000 },
    { kind: "live", key: 160, resolution: 160, sizePerSecondBytes: 50_000 },
];

function badgeTexts(root: ParentNode) {
    return [...root.querySelectorAll(".tubesize-quality-menu-panel")].map(
        (node) => node.textContent,
    );
}

describe("qualityMenuInjector on Twitch", () => {
    test("badges tier rows inline after the label text, skipping Auto", async () => {
        const layer = mountTwitchQualityMenu([
            "Auto",
            '<div class="Layout-b">1080p60<span>(Source)</span></div>',
            '<div class="Layout-b">720p60</div>',
            '<div class="Layout-b">160p</div>',
        ]);

        await injectQualityMenu(TWITCH_QUALITY_MENU, twitchLiveFormats, createSignal().signal);

        expect(badgeTexts(layer)).toEqual(["3.6 GB/hour", "1.8 GB/hour", "180 MB/hour"]);
        const sourceBadge = within(layer).getByText("3.6 GB/hour");
        expect(sourceBadge.tagName).toBe("SPAN");
        expect(sourceBadge.parentElement).toHaveTextContent("1080p60(Source)3.6 GB/hour");
    });

    test("badges a menu that opens after injection and clears on abort", async () => {
        const controller = createSignal();
        await injectQualityMenu(TWITCH_QUALITY_MENU, twitchLiveFormats, controller.signal);
        expect(badgeTexts(document.body)).toEqual([]);

        const layer = mountTwitchQualityMenu(['<div class="Layout-b">720p60</div>']);
        expect(await within(layer).findByText("1.8 GB/hour")).toBeInTheDocument();

        controller.abort();
        expect(badgeTexts(document.body)).toEqual([]);
    });
});

describe("qualityMenuInjector on Kick", () => {
    test("badges Radix quality rows, including login-gated tiers, and ignores other menus", async () => {
        const wrapper = mountKickQualityMenu([
            '<span>Auto</span><span data-state="checked"></span>',
            "<span>1080p60</span><div>Login required</div>",
            "<span>720p60</span>",
            "<span>160p</span>",
        ]);
        const captionsMenu = mountKickQualityMenu(["<span>English</span>", "<span>Off</span>"]);

        await injectQualityMenu(KICK_QUALITY_MENU, twitchLiveFormats, createSignal().signal);

        expect(badgeTexts(wrapper)).toEqual(["3.6 GB/hour", "1.8 GB/hour", "180 MB/hour"]);
        expect(within(wrapper).getByText("3.6 GB/hour").parentElement).toHaveTextContent(
            "1080p603.6 GB/hour",
        );
        expect(badgeTexts(captionsMenu)).toEqual([]);
    });

    test("keeps one badge per row when the menu re-renders around it", async () => {
        const wrapper = mountKickQualityMenu(["<span>720p60</span>"]);
        await injectQualityMenu(KICK_QUALITY_MENU, twitchLiveFormats, createSignal().signal);
        expect(badgeTexts(wrapper)).toEqual(["1.8 GB/hour"]);

        wrapper.querySelector('[role="menu"]')?.append(document.createElement("div"));
        await waitFor(() => {
            expect(badgeTexts(wrapper)).toEqual(["1.8 GB/hour"]);
        });
    });
});
