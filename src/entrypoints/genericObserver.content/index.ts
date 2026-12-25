import { defineContentScript } from "wxt/utils/define-content-script";

import { createPageUsageObserver } from "./observer";

export default defineContentScript({
    matches: ["<all_urls>"],
    runAt: "document_start",
    allFrames: true,
    world: "MAIN",

    main() {
        // Firefox reports request Content-Length to background webRequest; Chromium never does.
        createPageUsageObserver({ countSizedUploads: !import.meta.env.FIREFOX }).install();
    },
});
