import { YOUTUBE_VOD_URL } from "../helpers/youtube";
import { defineYoutubePopupCheck } from "../helpers/youtubePopupCheck";

export const youtubeVod = defineYoutubePopupCheck({
    name: "youtube-vod",
    kind: "platform-vod",
    url: YOUTUBE_VOD_URL,
    isLive: false,
});
