import type { PageVideo } from "@app-types/types";

import { createManifestObserver, type ManifestObserverOptions } from "./manifestObserver";
import { scanTabVideos } from "./scanTabVideos";

export interface PageVideoDetector {
    start(): () => void;
    scanTab(tabId: number): Promise<PageVideo[]>;
}

export function createPageVideoDetector(options: ManifestObserverOptions = {}): PageVideoDetector {
    const manifestObserver = createManifestObserver(options);
    return {
        start: () => manifestObserver.start(),
        scanTab: (tabId) => scanTabVideos(tabId, manifestObserver),
    };
}
