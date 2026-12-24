import { describe, expect, test } from "bun:test";

import type { ParsedTwitchMedia } from "@shared/domain/platformUrl";
import { storage } from "@wxt-dev/storage";
import { Effect } from "effect";

import { estimateTwitch } from "@/entrypoints/background/platforms/twitch";

import { effectTest } from "../../effectTest";
import { stubFetch } from "../../fetchStub";
import { MASTER_M3U8 } from "./helpers";

const STALE_ID = "stale-id";

const storedClientId = Effect.promise(() => storage.getItem<string>("local:twitchClientId"));
const storeClientId = (id: string) =>
    Effect.promise(() => storage.setItem("local:twitchClientId", id));

function liveMedia(channelName: string): ParsedTwitchMedia {
    return {
        kind: "media",
        platform: "twitch",
        contentType: "live",
        mediaId: channelName,
        channelName,
    };
}

/** Serves pages carrying `fresh-id`; GQL rejects `STALE_ID`. */
function stubTwitch() {
    const pageFetches: string[] = [];
    const gqlIds: Array<string | null> = [];
    stubFetch((input, init) => {
        const url = input.toString();
        if (url.startsWith("https://www.twitch.tv/")) {
            pageFetches.push(url);
            return new Response('clientId = "fresh-id"');
        }
        if (url === "https://gql.twitch.tv/gql") {
            const clientId = new Headers(init?.headers).get("Client-Id");
            gqlIds.push(clientId);
            if (clientId === STALE_ID) {
                return new Response('The "Client-ID" header is invalid.', { status: 400 });
            }
            return Response.json({
                data: { streamPlaybackAccessToken: { value: "tok", signature: "sig" } },
            });
        }
        return new Response(MASTER_M3U8);
    });
    return { pageFetches, gqlIds };
}

describe("estimateTwitch client ID cache", () => {
    test(
        "fetches the page once and reuses the stored id for later lookups",
        effectTest(function* () {
            const { pageFetches, gqlIds } = stubTwitch();

            yield* estimateTwitch(liveMedia("hivise"));
            yield* estimateTwitch(liveMedia("shroud"));

            expect(pageFetches).toEqual(["https://www.twitch.tv/hivise"]);
            expect(gqlIds).toEqual(["fresh-id", "fresh-id"]);
            expect(yield* storedClientId).toBe("fresh-id");
        }),
    );

    test(
        "refreshes a rejected cached id once and retries the GQL call",
        effectTest(function* () {
            yield* storeClientId(STALE_ID);
            const { pageFetches, gqlIds } = stubTwitch();

            yield* estimateTwitch(liveMedia("hivise"));

            expect(pageFetches).toEqual(["https://www.twitch.tv/hivise"]);
            expect(gqlIds).toEqual([STALE_ID, "fresh-id"]);
            expect(yield* storedClientId).toBe("fresh-id");
        }),
    );

    test(
        "does not refetch the page for a non-auth failure",
        effectTest(function* () {
            yield* storeClientId("cached-id");
            const fetchSpy = stubFetch(() => new Response("Forbidden", { status: 403 }));

            expect(yield* Effect.flip(estimateTwitch(liveMedia("hivise")))).toMatchObject({
                code: "restricted_content",
            });

            expect(fetchSpy).toHaveBeenCalledTimes(1);
            expect(yield* storedClientId).toBe("cached-id");
        }),
    );

    test(
        "shares one page download across concurrent cold lookups",
        effectTest(function* () {
            const { pageFetches } = stubTwitch();

            yield* Effect.all(
                [estimateTwitch(liveMedia("hivise")), estimateTwitch(liveMedia("shroud"))],
                { concurrency: "unbounded" },
            );

            expect(pageFetches).toHaveLength(1);
        }),
    );
});
