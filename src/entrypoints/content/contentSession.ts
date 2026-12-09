import type { PlatformId } from "@app-types/types";
import { projectEstimateFormats } from "@shared/domain/mediaEstimate";
import { requestMediaEstimate } from "@shared/domain/mediaEstimateClient";
import { isExpectedMediaEstimateError } from "@shared/domain/mediaEstimateError";
import { parsePlatformUrl } from "@shared/domain/platformUrl";
import { getSettings } from "@shared/extension/settings";

import {
    CONTENT_PLATFORM_HOOKS,
    type ContentPlatformHooks,
    type PlatformSessionController,
} from "./platformHooks";
import { trackResolutionChanges } from "./resolution";
import { createToaster, unmountToast } from "./toaster";

export type ContentSession = {
    navigate: (url?: string) => Promise<void>;
    dispose: () => void;
};

export function isSamePageNavigation(previous: URL, next: URL): boolean {
    return (
        previous.origin === next.origin &&
        previous.pathname === next.pathname &&
        previous.search === next.search
    );
}

export function createContentSession(): ContentSession {
    let activeController: AbortController | undefined;
    let activeHooks: ContentPlatformHooks | undefined;
    let mountedPlatform: PlatformId | undefined;
    let platformController: PlatformSessionController | undefined;
    let hasNavigated = false;

    const resetNavigation = () => {
        activeController?.abort();
        activeController = undefined;
        activeHooks?.onDispose?.();
        activeHooks = undefined;
        unmountToast();
    };

    const syncPlatformController = (platform: PlatformId | undefined, url: string) => {
        if (platform && platform === mountedPlatform) {
            platformController?.onNavigate?.(url);
            return;
        }
        platformController?.dispose();
        platformController = undefined;
        mountedPlatform = platform;
        if (platform) {
            platformController = CONTENT_PLATFORM_HOOKS[platform]?.mount?.({
                isTopFrame: window === window.top,
                url,
            });
        }
    };

    const dispose = () => {
        resetNavigation();
        platformController?.dispose();
        platformController = undefined;
        mountedPlatform = undefined;
    };

    const navigate = async (url = location.href) => {
        resetNavigation();

        const controller = new AbortController();
        activeController = controller;
        const { signal } = controller;

        const isInitialLoad = !hasNavigated;
        hasNavigated = true;

        try {
            const parsed = parsePlatformUrl(url);
            syncPlatformController(parsed?.platform, url);
            if (parsed?.kind !== "media") return;

            const hooks = CONTENT_PLATFORM_HOOKS[parsed.platform];
            activeHooks = hooks;

            const estimate = await requestMediaEstimate(url, {
                isFromPopup: false,
                ...hooks?.getLoadOptions?.({ isInitialLoad }),
            });

            if (signal.aborted) return;

            const formats = projectEstimateFormats(estimate);
            hooks?.onFormatsLoaded?.(formats, signal);

            const { toasterEnabled, toasterThreshold } = await getSettings();
            if (!toasterEnabled || signal.aborted) return;

            const toaster = createToaster(signal);
            await trackResolutionChanges((resolution) => {
                if (signal.aborted) return;
                void toaster.show({
                    formats,
                    currentQuality: resolution,
                    thresholdMbph: toasterThreshold,
                });
            }, signal);
        } catch (err) {
            if (signal.aborted) return;
            if (isExpectedMediaEstimateError(err)) return;
            console.error("[content] Error handling page navigation", err);
        }
    };

    return { navigate, dispose };
}
