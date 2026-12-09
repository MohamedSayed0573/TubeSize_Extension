import {
    getMediaEstimateErrorCode,
    MEDIA_ESTIMATE_ERROR_TITLE_KEYS,
    type MediaEstimateErrorCode,
} from "@shared/domain/mediaEstimateError";
import { cn } from "@shared/utils/utils";
import {
    AlertTriangle,
    Clock,
    Crown,
    Film,
    GlobeLock,
    Link2Off,
    Lock,
    LogIn,
    Radio,
    RefreshCw,
    VideoOff,
    WifiOff,
    type LucideIcon,
} from "lucide-react";

import { t, type MessageKey } from "@/i18n/t";

type ErrorTone = "neutral" | "error";
type RetryMode = "none" | "secondary" | "primary";

type ErrorPresentation = {
    icon: LucideIcon;
    descriptionKey: MessageKey;
    tone: ErrorTone;
    retry: RetryMode;
};

const ICON_TONE_CLASSES: Record<ErrorTone, string> = {
    neutral: "text-zinc-300",
    error: "text-red-400",
};

const RETRY_BUTTON_CLASSES: Record<Exclude<RetryMode, "none">, string> = {
    secondary: "border-white/15 bg-white/8 text-neutral-50 hover:border-white/25 hover:bg-white/15",
    primary: "border-transparent bg-zinc-100 font-semibold text-zinc-950 hover:bg-white",
};

const ERROR_PRESENTATION: Record<MediaEstimateErrorCode, ErrorPresentation> = {
    stream_offline: {
        icon: Radio,
        descriptionKey: "popup_error_streamOffline_description",
        tone: "neutral",
        retry: "secondary",
    },
    sign_in_required: {
        icon: LogIn,
        descriptionKey: "popup_error_signInRequired_description",
        tone: "neutral",
        retry: "secondary",
    },
    members_only: {
        icon: Crown,
        descriptionKey: "popup_error_membersOnly_description",
        tone: "neutral",
        retry: "secondary",
    },
    geo_blocked: {
        icon: GlobeLock,
        descriptionKey: "popup_error_geoBlocked_description",
        tone: "neutral",
        retry: "secondary",
    },
    restricted_content: {
        icon: Lock,
        descriptionKey: "popup_error_restrictedContent_description",
        tone: "neutral",
        retry: "secondary",
    },
    unavailable: {
        icon: VideoOff,
        descriptionKey: "popup_error_unavailable_description",
        tone: "neutral",
        retry: "secondary",
    },
    rate_limited: {
        icon: Clock,
        descriptionKey: "popup_error_rateLimited_description",
        tone: "neutral",
        retry: "secondary",
    },
    network_error: {
        icon: WifiOff,
        descriptionKey: "popup_error_networkError_description",
        tone: "error",
        retry: "primary",
    },
    no_formats: {
        icon: Film,
        descriptionKey: "popup_error_noFormats_description",
        tone: "neutral",
        retry: "secondary",
    },
    unsupported_url: {
        icon: Link2Off,
        descriptionKey: "popup_error_unsupportedUrl_description",
        tone: "neutral",
        retry: "none",
    },
    unknown: {
        icon: AlertTriangle,
        descriptionKey: "popup_error_unknown_description",
        tone: "error",
        retry: "primary",
    },
};

type Props = {
    error: unknown;
    isRetrying: boolean;
    onRetry: () => void;
};

export default function MediaEstimateErrorCard({ error, isRetrying, onRetry }: Props) {
    const code = getMediaEstimateErrorCode(error);
    const presentation = ERROR_PRESENTATION[code];
    const titleKey = MEDIA_ESTIMATE_ERROR_TITLE_KEYS[code];
    const Icon = presentation.icon;

    return (
        <div
            role="alert"
            data-error-code={code}
            className="flex flex-col items-center gap-1.5 px-1.5 pt-3 pb-1.5 text-center"
        >
            <div
                className="mb-0.5 flex size-8 items-center justify-center rounded-lg border border-white/10 bg-white/5"
                aria-hidden="true"
            >
                <Icon className={cn("size-3.5 shrink-0", ICON_TONE_CLASSES[presentation.tone])} />
            </div>
            <div className="text-[12.5px] font-semibold text-neutral-50">{t(titleKey)}</div>
            <p className="max-w-[202px] text-[11px] leading-relaxed text-zinc-400">
                {t(presentation.descriptionKey)}
            </p>
            {presentation.retry !== "none" && (
                <button
                    type="button"
                    disabled={isRetrying}
                    onClick={onRetry}
                    className={cn(
                        "mt-1.5 inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-full border px-3 py-1.5 text-[11px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/40 disabled:cursor-not-allowed disabled:opacity-65",
                        RETRY_BUTTON_CLASSES[presentation.retry],
                    )}
                >
                    <RefreshCw
                        className={cn("size-3 shrink-0", isRetrying && "animate-spin")}
                        aria-hidden="true"
                    />
                    <span>{isRetrying ? t("common_retrying") : t("common_retry")}</span>
                </button>
            )}
        </div>
    );
}
