import { describe, expect, test } from "bun:test";

import { parseDashManifest } from "@/entrypoints/background/media/dashParser";

describe("parseDashManifest", () => {
    test("parses static VOD MPD with deduplicated video resolutions, codecs, and separate audio track", () => {
        const mpd = `<?xml version="1.0" encoding="UTF-8"?>
<MPD type="static" mediaPresentationDuration="PT2M">
  <Period>
    <AdaptationSet contentType="video" mimeType="video/mp4">
      <Representation id="1" width="1280" height="720" bandwidth="2400000" frameRate="30000/1001" codecs="avc1.4d401f" />
      <Representation id="2" width="1920" height="1080" bandwidth="4000000" frameRate="30" codecs="vp09.00.40.08" />
      <Representation id="3" width="1920" height="1080" bandwidth="6400000" frameRate="60" codecs="av01.0.08M.08" />
    </AdaptationSet>
    <AdaptationSet contentType="audio" mimeType="audio/mp4">
      <Representation id="a1" bandwidth="128000" codecs="mp4a.40.2" />
      <Representation id="a2" bandwidth="160000" codecs="opus" />
    </AdaptationSet>
  </Period>
</MPD>`;

        expect(parseDashManifest(mpd, { title: "DASH Clip" })).toEqual({
            platform: "generic",
            contentType: "vod",
            title: "DASH Clip",
            durationSeconds: 120,
            audio: {
                formatId: 0,
                codec: "opus",
                bitrate: 160_000,
                bytesPerSecond: 20_000,
                sizeBytes: 2_400_000,
                itags: [],
            },
            formats: [
                {
                    kind: "vod",
                    resolution: 1080,
                    sizePerSecondBytes: 800_000,
                    sizeBytes: 96_000_000,
                    fps: 60,
                    codec: "av01",
                },
                {
                    kind: "vod",
                    resolution: 720,
                    sizePerSecondBytes: 300_000,
                    sizeBytes: 36_000_000,
                    fps: 30,
                    codec: "avc",
                },
            ],
        });
    });

    test("falls back to Period duration and handles dynamic live streams", () => {
        const periodVodMpd = `<?xml version="1.0"?>
<MPD type="static">
  <Period duration="PT1H2M3.5S">
    <AdaptationSet mimeType="video/mp4">
      <Representation height="480" bandwidth="1600000" />
    </AdaptationSet>
  </Period>
</MPD>`;

        expect(parseDashManifest(periodVodMpd)).toEqual({
            platform: "generic",
            contentType: "vod",
            durationSeconds: 3723.5,
            formats: [
                {
                    kind: "vod",
                    resolution: 480,
                    sizePerSecondBytes: 200_000,
                    sizeBytes: 744_700_000,
                },
            ],
        });

        const liveMpd = `<?xml version="1.0"?>
<MPD type="dynamic">
  <Period>
    <AdaptationSet mimeType="video/mp4">
      <Representation height="480" bandwidth="1200000" />
    </AdaptationSet>
  </Period>
  <Period>
    <AdaptationSet mimeType="video/mp4">
      <Representation height="720" bandwidth="3200000" />
    </AdaptationSet>
  </Period>
</MPD>`;

        expect(parseDashManifest(liveMpd, { durationSeconds: 180 })).toEqual({
            platform: "generic",
            contentType: "live",
            formats: [{ kind: "live", resolution: 720, sizePerSecondBytes: 400_000 }],
        });
    });

    test("throws no_formats on invalid XML or manifests without video representations", () => {
        expect(() => parseDashManifest("<html>not an mpd</html>")).toThrow(
            "Invalid DASH MPD manifest",
        );
        expect(() =>
            parseDashManifest(
                `<MPD type="static"><Period><AdaptationSet contentType="audio"><Representation bandwidth="128000" /></AdaptationSet></Period></MPD>`,
            ),
        ).toThrow("No video formats found in DASH manifest");
    });
});
