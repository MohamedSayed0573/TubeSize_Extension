import { describe, expect, test } from "bun:test";

import type { ParsedTwitchMedia } from "@shared/domain/platformUrl";
import { storage } from "@wxt-dev/storage";

import { estimateTwitch as estimateTwitchEffect } from "@/entrypoints/background/platforms/twitch";

import { asPromise } from "../../asPromise";
import { stubFetch } from "../../fetchStub";
import { MASTER_M3U8 } from "./helpers";

const estimateTwitch = asPromise(estimateTwitchEffect);

function liveMedia(channelName: string): ParsedTwitchMedia {
    return {
        kind: "media",
        platform: "twitch",
        contentType: "live",
        mediaId: channelName,
        channelName,
    };
}

function isClientIdPageRequest(url: string): boolean {
    const parsed = new URL(url);
    return (
        parsed.origin === "https://www.twitch.tv" &&
        parsed.pathname !== "/gql" &&
        !parsed.pathname.startsWith("/videos")
    );
}

describe("estimateTwitch client ID cache", () => {
    test("fetches the page once and reuses the stored id for later lookups", async () => {
        const pageFetches: string[] = [];
        const gqlIds: Array<string | null> = [];

        stubFetch(async (input, init) => {
            const url = input.toString();
            if (isClientIdPageRequest(url)) {
                pageFetches.push(url);
                return new Response('clientId = "cached-id"', { status: 200 });
            }
            if (url === "https://gql.twitch.tv/gql") {
                gqlIds.push(new Headers(init?.headers).get("Client-Id"));
                return Response.json({
                    data: {
                        streamPlaybackAccessToken: { value: "tok", signature: "sig" },
                    },
                });
            }
            return new Response(MASTER_M3U8, { status: 200 });
        });

        await estimateTwitch(liveMedia("hivise"), { isFromPopup: false });
        await estimateTwitch(liveMedia("shroud"), { isFromPopup: false });

        expect(pageFetches).toEqual(["https://www.twitch.tv/hivise"]);
        expect(gqlIds).toEqual(["cached-id", "cached-id"]);
        expect(await storage.getItem<string>("local:twitchClientId")).toBe("cached-id");
    });

    test("refreshes a rejected cached id once and retries the GQL call", async () => {
        await storage.setItem("local:twitchClientId", "stale-id");
        const pageFetches: string[] = [];
        const gqlIds: Array<string | null> = [];

        stubFetch(async (input, init) => {
            const url = input.toString();
            if (isClientIdPageRequest(url)) {
                pageFetches.push(url);
                return new Response('clientId = "fresh-id"', { status: 200 });
            }
            if (url === "https://gql.twitch.tv/gql") {
                const clientId = new Headers(init?.headers).get("Client-Id");
                gqlIds.push(clientId);
                if (clientId === "stale-id") {
                    return new Response('The "Client-ID" header is invalid.', { status: 400 });
                }
                return Response.json({
                    data: {
                        streamPlaybackAccessToken: { value: "tok", signature: "sig" },
                    },
                });
            }
            return new Response(MASTER_M3U8, { status: 200 });
        });

        await estimateTwitch(liveMedia("hivise"), { isFromPopup: false });

        expect(pageFetches).toEqual(["https://www.twitch.tv/hivise"]);
        expect(gqlIds).toEqual(["stale-id", "fresh-id"]);
        expect(await storage.getItem<string>("local:twitchClientId")).toBe("fresh-id");
    });

    test("does not refetch the page for a non-auth failure", async () => {
        await storage.setItem("local:twitchClientId", "cached-id");
        const pageFetches: string[] = [];

        stubFetch(async (input) => {
            const url = input.toString();
            if (isClientIdPageRequest(url)) {
                pageFetches.push(url);
                return new Response('clientId = "fresh-id"', { status: 200 });
            }
            return new Response("Forbidden", { status: 403 });
        });

        await expect(
            estimateTwitch(liveMedia("hivise"), { isFromPopup: false }),
        ).rejects.toMatchObject({ code: "restricted_content" });

        expect(pageFetches).toEqual([]);
        expect(await storage.getItem<string>("local:twitchClientId")).toBe("cached-id");
    });

    test("shares one page download across concurrent cold lookups", async () => {
        const pageFetches: string[] = [];

        stubFetch(async (input) => {
            const url = input.toString();
            if (isClientIdPageRequest(url)) {
                pageFetches.push(url);
                await new Promise((resolve) => setTimeout(resolve, 10));
                return new Response('clientId = "shared-id"', { status: 200 });
            }
            if (url === "https://gql.twitch.tv/gql") {
                return Response.json({
                    data: {
                        streamPlaybackAccessToken: { value: "tok", signature: "sig" },
                    },
                });
            }
            return new Response(MASTER_M3U8, { status: 200 });
        });

        await Promise.all([
            estimateTwitch(liveMedia("hivise"), { isFromPopup: false }),
            estimateTwitch(liveMedia("shroud"), { isFromPopup: false }),
        ]);

        expect(pageFetches).toHaveLength(1);
        expect(await storage.getItem<string>("local:twitchClientId")).toBe("shared-id");
    });
});
