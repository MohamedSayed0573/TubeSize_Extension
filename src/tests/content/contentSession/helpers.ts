import { afterEach, beforeEach } from "bun:test";

import type { LiveMediaEstimate, VodMediaEstimate } from "@app-types/platforms.types";
import { saveSettings } from "@shared/extension/settings";

import { type ContentSession, createContentSession } from "@/entrypoints/content/contentSession";
import { unmountHoverStrip } from "@/entrypoints/content/hoverPreview/hoverStrip";
import { unmountPlaylistSummary } from "@/entrypoints/content/playlistSummary";
import { setLanguage } from "@/i18n/language";

export function createVideo(height: number): HTMLVideoElement {
    const video = document.createElement("video");
    Object.defineProperty(video, "videoHeight", {
        value: height,
        configurable: true,
    });
    return video;
}

export function createYoutubeQualityMenu(labels: string[]) {
    const settingsMenu = document.createElement("div");
    settingsMenu.className = "ytp-settings-menu";

    const qualityPanel = document.createElement("div");
    qualityPanel.className = "ytp-panel ytp-quality-menu";

    const panelMenu = document.createElement("div");
    panelMenu.className = "ytp-panel-menu";

    for (const label of labels) {
        const menuItem = document.createElement("div");
        menuItem.className = "ytp-menuitem";
        const itemLabel = document.createElement("div");
        itemLabel.className = "ytp-menuitem-label";
        const innerDiv = document.createElement("div");
        const span = document.createElement("span");
        span.textContent = label;
        innerDiv.append(span);
        itemLabel.append(innerDiv);
        menuItem.append(itemLabel);
        panelMenu.append(menuItem);
    }

    qualityPanel.append(panelMenu);
    settingsMenu.append(qualityPanel);
    document.body.append(settingsMenu);
    return settingsMenu;
}

// Twitch portals its player settings menu into a body-level dialog layer.
export function createTwitchQualityMenu(labels: string[]) {
    const layer = document.createElement("div");
    layer.className = "tw-dialog-layer";
    layer.innerHTML = `<div data-a-target="player-settings-menu">${labels
        .map(
            (label) =>
                `<div data-a-target="player-settings-submenu-quality-option"><input type="radio" /><label><div><div>${label}</div></div></label></div>`,
        )
        .join("")}</div>`;
    document.body.append(layer);
    return layer;
}

// Kick's player settings menu is a Radix dropdown of `menuitemradio` rows.
export function createKickQualityMenu(labels: string[]) {
    const wrapper = document.createElement("div");
    wrapper.setAttribute("data-radix-popper-content-wrapper", "");
    wrapper.innerHTML = `<div role="menu" data-radix-menu-content="">${labels
        .map((label) => `<div role="menuitemradio"><span>${label}</span></div>`)
        .join("")}</div>`;
    document.body.append(wrapper);
    return wrapper;
}

export function getToastHost(): HTMLElement | null {
    return document.querySelector("#TubeSize-Toast-Host");
}

export function getToastContainer(): HTMLElement | null {
    return getToastHost()?.shadowRoot?.querySelector<HTMLElement>(".container") ?? null;
}

export function getHoverHost(): HTMLElement | null {
    return document.querySelector("#TubeSize-Hover-Host");
}

export const HIGH_BITRATE_VOD: VodMediaEstimate = {
    platform: "youtube",
    contentType: "vod",
    title: "High Bitrate VOD",
    durationSeconds: 3600,
    channelName: "Creator",
    formats: [
        {
            kind: "vod",
            formatId: 313,
            resolution: 2160,
            sizeBytes: 900_000_000,
            sizePerSecondBytes: 250_000,
        },
        {
            kind: "vod",
            formatId: 137,
            resolution: 1080,
            sizeBytes: 180_000_000,
            sizePerSecondBytes: 50_000,
        },
    ],
};

export const SECOND_YOUTUBE_VOD: VodMediaEstimate = {
    platform: "youtube",
    contentType: "vod",
    title: "Second VOD",
    durationSeconds: 3600,
    channelName: "Creator 2",
    formats: [
        {
            kind: "vod",
            formatId: 313,
            resolution: 2160,
            sizeBytes: 720_000_000,
            sizePerSecondBytes: 200_000,
        },
    ],
};

export const SAMPLE_TWITCH_LIVE: LiveMediaEstimate = {
    platform: "twitch",
    contentType: "live",
    channelName: "shroud",
    channelUrl: "https://www.twitch.tv/shroud",
    formats: [{ kind: "live", resolution: 1080, sizePerSecondBytes: 500_000 }],
};

export const SAMPLE_KICK_LIVE: LiveMediaEstimate = {
    platform: "kick",
    contentType: "live",
    channelName: "xqc",
    channelUrl: "https://kick.com/xqc",
    formats: [{ kind: "live", resolution: 1080, sizePerSecondBytes: 500_000 }],
};

export function setupContentSessionHarness() {
    let session: ContentSession | undefined;
    const messageCleanups: Array<() => void> = [];

    beforeEach(async () => {
        session = createContentSession();
        await setLanguage("en");
        await saveSettings({ toasterEnabled: true, toasterThreshold: 500 });
    });

    afterEach(() => {
        while (messageCleanups.length > 0) messageCleanups.pop()?.();
        session?.dispose();
        session = undefined;
        unmountHoverStrip();
        unmountPlaylistSummary();
    });

    return {
        messageCleanups,
        getSession: () => session!,
    };
}
