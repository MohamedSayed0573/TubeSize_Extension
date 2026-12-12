import type { PageVideoScan } from "@app-types/types";

import { createManifestObserver } from "./manifestObserver";
import { scanTabFrames } from "./scanTabFrames";
import { scanPageVideos } from "./selectPageVideos";

export type PageVideoDiscovery = {
    start(): () => void;
    scanTab(tabId: number): Promise<PageVideoScan>;
};

export function createPageVideoDiscovery(): PageVideoDiscovery {
    const observer = createManifestObserver();

    return {
        start: () => observer.start(),
        async scanTab(tabId) {
            const frames = await scanTabFrames(tabId);
            const observedMedia = await observer.getManifests(tabId);
            return scanPageVideos(frames, observedMedia);
        },
    };
}
