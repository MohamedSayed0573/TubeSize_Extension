import type CONFIG from "@shared/utils/constants";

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

/** A response whose size only the page can tell: its own HTML file, or a download it stopped. */
export type PageDownload = {
    url: string;
    bytes: number;
};

/** Bytes a page received and sent. */
export type Traffic = {
    downloaded: number;
    uploaded: number;
};

export type EstimateMediaMessage =
    | {
          kind: "platform";
          url: string;
          isFromPopup?: boolean;
          html?: string;
          av1Supported?: boolean;
          /** Set when the sender may cancel this estimate with `cancelEstimate`. */
          requestId?: string;
      }
    | {
          kind: "generic";
          source: GenericVideoSource;
          title?: string;
      };

export type EstimatePlaylistMessage = {
    url: string;
    av1Supported?: boolean;
    intent?: "peek" | "start";
};

/** How many of a playlist's videos are done, counting cached and skipped ones. */
export type PlaylistProgress = {
    completed: number;
    total: number;
};

export type BackfillVideoMetadataMessage = {
    videoKeys: VideoKey[];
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

export type PageVideo = {
    id: string;
    source: PageVideoSource;
    title?: string;
    isPlaying: boolean;
    currentResolution?: number;
};

export type VideoContentType = "live" | "vod";

export type UsageRange = (typeof CONFIG.RANGES)[number];

export type UsageScope =
    | { type: "date"; date: DateKey }
    | { type: "range"; range: UsageRange }
    | { type: "custom"; from: DateKey; to: DateKey };

export type UsageDeletion =
    | { type: "site"; siteKey: SiteKey }
    | { type: "dates"; from: DateKey; to: DateKey }
    | { type: "video"; day: DateKey; videoKey: VideoKey };
