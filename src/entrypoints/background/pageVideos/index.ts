import type { PageVideo } from "@app-types/types";

import { createManifestObserver } from "./manifestObserver";
import { scanTabFrames } from "./scanTabFrames";
import { selectPageVideos } from "./selectPageVideos";

export type PageVideoDiscovery = {
    start(): () => void;
    scanTab(tabId: number): Promise<PageVideo[]>;
};

export function createPageVideoDiscovery(): PageVideoDiscovery {
    const observer = createManifestObserver();

    return {
        start: () => observer.start(),
        async scanTab(tabId) {
            const [frames, observedMedia] = await Promise.all([
                scanTabFrames(tabId),
                observer.getManifests(tabId),
            ]);
            return selectPageVideos(frames, observedMedia);
        },
    };
}
