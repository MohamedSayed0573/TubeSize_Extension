import { parsePlatformUrl, PLATFORM_MATCH_PATTERNS } from "@lib/platformUrl";
import { defineContentScript } from "wxt/utils/define-content-script";

import { initializeLanguage } from "@/i18n/language";
import { onTabMessage } from "@/messaging";

import { createContentSession, isSamePageNavigation } from "./contentSession";
import { createThumbnailHoverController } from "./hoverPreview/thumbnailHover";
import { getCurrentResolution } from "./resolution";

export default defineContentScript({
    matches: PLATFORM_MATCH_PATTERNS,
    runAt: "document_idle",
    allFrames: true,

    async main(ctx) {
        try {
            await initializeLanguage();
        } catch (err) {
            console.error("[content] Failed to initialize language; using browser default", err);
        }

        if (ctx.isInvalid) return;

        const session = createContentSession();
        ctx.onInvalidated(() => session.dispose());
        void session.navigate();

        const thumbnailHover =
            window === window.top && parsePlatformUrl(location.href)?.platform === "youtube"
                ? createThumbnailHoverController()
                : undefined;
        if (thumbnailHover) {
            ctx.onInvalidated(() => thumbnailHover.dispose());
        }

        ctx.addEventListener(window, "wxt:locationchange", ({ oldUrl, newUrl }) => {
            if (isSamePageNavigation(oldUrl, newUrl)) return;
            thumbnailHover?.dismiss();
            void session.navigate(newUrl.href);
        });

        ctx.onInvalidated(onTabMessage("getCurrentResolution", () => getCurrentResolution()));
    },
});
