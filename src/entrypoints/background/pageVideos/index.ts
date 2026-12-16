import type { PageVideo } from "@app-types/types";

import { createMediaObserver } from "./mediaObserver";
import { scanTabFrames } from "./scanTabFrames";
import { selectPageVideos } from "./selectPageVideos";

export type PageVideoDiscovery = {
    start(): () => void;
    scanTab(tabId: number): Promise<PageVideo[]>;
};

export function createPageVideoDiscovery(): PageVideoDiscovery {
    const observer = createMediaObserver();

    return {
        start: () => observer.start(),
        async scanTab(tabId) {
            const frames = await scanTabFrames(tabId);
            const observedMedia = await observer.getObservedMedia(tabId);
            return selectPageVideos(frames, observedMedia);
        },
    };
}
