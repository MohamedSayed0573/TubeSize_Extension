import type { PlatformId } from "@app-types/types";
import kickLogo from "@assets/kick.svg";
import twitchLogo from "@assets/twitch.svg";
import youtubeLogo from "@assets/youtube.svg";

export type PlatformTheme = {
    logo: string;
    ring: string;
    card: string;
    placeholderImage: string;
};

const PLACEHOLDER_IMAGE = "/thumbnail-placeholder.svg";

export const PLATFORM_THEME: Record<PlatformId, PlatformTheme> = {
    youtube: {
        logo: youtubeLogo,
        ring: "ring-red-500/25",
        card: "hover:border-red-500/40",
        placeholderImage: PLACEHOLDER_IMAGE,
    },
    twitch: {
        logo: twitchLogo,
        ring: "ring-violet-500/25",
        card: "hover:border-violet-500/40",
        placeholderImage: "/thumbnail-placeholder-twitch.svg",
    },
    kick: {
        logo: kickLogo,
        ring: "ring-lime-500/25",
        card: "hover:border-lime-500/40",
        placeholderImage: PLACEHOLDER_IMAGE,
    },
};
