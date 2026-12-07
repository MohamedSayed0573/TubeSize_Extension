import type { PageVideo } from "@app-types/types";

import { createManifestObserver } from "./manifestObserver";
import { scanTabVideos } from "./scanTabVideos";

export type PageVideoDiscovery = {
    start(): () => void;
    scanTab(tabId: number): Promise<PageVideo[]>;
};

export function createPageVideoDiscovery(): PageVideoDiscovery {
    const observer = createManifestObserver();

    return {
        start: () => observer.start(),
        scanTab: (tabId) => scanTabVideos(tabId, observer),
    };
}
