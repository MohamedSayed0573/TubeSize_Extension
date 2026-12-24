import type { DisplayFormat } from "@app-types/platforms.types";
import { formatDisplaySizes } from "@shared/utils/format";
import van from "vanjs-core";

import { waitForElement } from "@/entrypoints/content/dom";

const TUBESIZE_QUALITY_MENU_CLASS = "tubesize-quality-menu-panel";
const ROOT_WAIT_TIMEOUT = 5_000;
const BADGE_STYLE =
    "font-size:13px;color:#38bdf8;font-weight:500;margin-inline-start:6px;opacity:.9";
const QUALITY_LABEL_REGEX = /^\s*(\d{3,4})p/;

type QualityMenuOption = {
    label: string;
    badgeHost: HTMLElement;
};

export type QualityMenuAdapter = {
    rootSelector: string;
    findOptions: (root: Element) => Iterable<QualityMenuOption>;
    badgeTag: "div" | "span";
};

export const YOUTUBE_QUALITY_MENU: QualityMenuAdapter = {
    rootSelector: ".ytp-settings-menu",
    badgeTag: "div",
    *findOptions(root) {
        const labels = root.querySelectorAll(
            ".ytp-panel.ytp-quality-menu .ytp-panel-menu .ytp-menuitem-label",
        );
        for (const label of labels) {
            const innerDiv = label.querySelector<HTMLElement>("div");
            const innerSpan = innerDiv?.querySelector("span");
            if (!innerDiv || !innerSpan) continue;
            if (innerSpan.querySelector(".ytp-premium-label")) continue;
            yield { label: innerSpan.textContent, badgeHost: innerDiv };
        }
    },
};

export const TWITCH_QUALITY_MENU: QualityMenuAdapter = {
    // Twitch portals the player settings menu into a body-level `.tw-dialog-layer`.
    rootSelector: "body",
    badgeTag: "span",
    *findOptions(root) {
        const options = root.querySelectorAll(
            '[data-a-target="player-settings-submenu-quality-option"] label',
        );
        for (const option of options) {
            const row = readQualityTextRow(option);
            if (row) yield row;
        }
    },
};

export const KICK_QUALITY_MENU: QualityMenuAdapter = {
    // Kick's player settings menu is a Radix dropdown portaled outside the player.
    rootSelector: "body",
    badgeTag: "span",
    *findOptions(root) {
        const options = root.querySelectorAll('[data-radix-menu-content] [role="menuitemradio"]');
        for (const option of options) {
            const row = readQualityTextRow(option);
            if (row) yield row;
        }
    },
};

function readQualityTextRow(option: Element): QualityMenuOption | undefined {
    const walker = document.createTreeWalker(option, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const text = node.textContent ?? "";
        if (!text.trim()) continue;
        const host = node.parentElement;
        if (!host || host.classList.contains(TUBESIZE_QUALITY_MENU_CLASS)) return undefined;
        return QUALITY_LABEL_REGEX.test(text) ? { label: text, badgeHost: host } : undefined;
    }
    return undefined;
}

export function clearQualityMenu() {
    for (const badge of document.querySelectorAll(`.${TUBESIZE_QUALITY_MENU_CLASS}`)) {
        badge.remove();
    }
}

export async function injectQualityMenu(
    adapter: QualityMenuAdapter,
    formats: readonly DisplayFormat[],
    signal: AbortSignal,
): Promise<void> {
    if (signal.aborted) return;

    const root = await waitForElement<HTMLElement>(adapter.rootSelector, {
        timeoutMs: ROOT_WAIT_TIMEOUT,
        signal,
    });
    if (!root || signal.aborted) return;

    const lookup = createQualitySizeLookup(formats);
    const render = () => injectBadges(adapter, root, lookup);

    const observer = new MutationObserver(() => {
        if (signal.aborted) return;
        render();
    });

    signal.addEventListener(
        "abort",
        () => {
            observer.disconnect();
            clearQualityMenu();
        },
        { once: true },
    );

    observer.observe(root, { childList: true, subtree: true });
    render();
}

function injectBadges(adapter: QualityMenuAdapter, root: Element, lookup: Map<number, string>) {
    for (const { label, badgeHost } of adapter.findOptions(root)) {
        const resolution = parseQualityLabel(label);
        const size = resolution === undefined ? undefined : lookup.get(resolution);
        if (!size) continue;

        const existingBadge = badgeHost.querySelector<HTMLElement>(
            `:scope > .${TUBESIZE_QUALITY_MENU_CLASS}`,
        );
        if (existingBadge) {
            // Writing the same text still counts as a DOM mutation and would
            // retrigger this observer forever, so only write when it changes.
            if (existingBadge.textContent !== size) existingBadge.textContent = size;
            continue;
        }

        badgeHost.append(
            van.tags[adapter.badgeTag](
                { class: TUBESIZE_QUALITY_MENU_CLASS, style: BADGE_STYLE },
                size,
            ),
        );
    }
}

function parseQualityLabel(label: string): number | undefined {
    const match = QUALITY_LABEL_REGEX.exec(label);
    return match?.[1] ? Number(match[1]) : undefined;
}

function createQualitySizeLookup(formats: readonly DisplayFormat[]) {
    const lookup = new Map<number, string>();
    for (const format of formats) {
        lookup.set(format.resolution, formatDisplaySizes(format).primary);
    }
    return lookup;
}
