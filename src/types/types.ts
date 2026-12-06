import CONFIG from "@lib/constants";

type Brand<T, Name extends string> = T & { readonly __brand: Name };

export type Origin = Brand<string, "Origin">;
export type SiteKey = Brand<string, "SiteKey">;
export type VideoKey = Brand<`${PlatformId}:${string}`, "VideoKey">;
export type DateKey = Brand<
    `${number}${number}${number}${number}-${number}${number}-${number}${number}`,
    "DateKey"
>;

export type SettingsMap = {
    toasterEnabled: boolean;
    toasterThreshold: number;
    cacheTTL: number;
    advancedView: boolean;
    hoverPreviewEnabled: boolean;
};

export type AddUsageMessage = {
    bytes: number;
};

export type EstimateMediaMessage = {
    url: string;
    isFromPopup?: boolean;
    html?: string;
    av1Supported?: boolean;
    generic?: GenericEstimateRequest;
};

export type PlaylistEstimateIntent = "peek" | "poll" | "resume" | "cancel";

export type EstimatePlaylistMessage = {
    url: string;
    html?: string;
    av1Supported?: boolean;
    intent?: PlaylistEstimateIntent;
};

export type YoutubeContinuationRequest = {
    token: string;
    innertubeKey: string;
    clientVersion: string;
    visitorData?: string;
};

export type PlatformId = (typeof CONFIG.PLATFORMS)[number];

type PageVideoSource =
    | {
          kind: "platform-embed";
          url: string;
      }
    | {
          kind: "hls";
          url: string;
          durationSeconds?: number;
      }
    | {
          kind: "dash";
          url: string;
          durationSeconds?: number;
      }
    | {
          kind: "direct";
          url: string;
          durationSeconds?: number;
          videoHeight?: number;
      };

export type GenericVideoSource = Exclude<PageVideoSource, { kind: "platform-embed" }>;

type GenericEstimateRequest = GenericVideoSource & { title?: string };

export type PageVideo = {
    id: string;
    source: PageVideoSource;
    title?: string;
    isPlaying: boolean;
    currentResolution?: number;
};

export type VideoContentType = "live" | "vod";

export type UsageRange = (typeof CONFIG.RANGES)[number];

export type UsageScope = { type: "date"; date: DateKey } | { type: "range"; range: UsageRange };
