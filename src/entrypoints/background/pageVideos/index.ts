import type { PageVideoScan } from "@app-types/types";

import { createManifestObserver } from "./manifestObserver";
import { scanTabFrames } from "./scanTabFrames";
import { selectPageVideos } from "./selectPageVideos";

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
            const observedMedia = await observer.getObservedMedia(tabId);
            return selectPageVideos(frames, observedMedia);
        },
    };
}
