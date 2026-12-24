import { expect, test } from "../helpers/chromiumFixtures";

test("twitch-client-id-cache", async ({
    mainPage,
    serviceWorker,
    fixtureTarget,
    navigateMainPage,
    withToolbarPopup,
    assertPopupSettles,
}) => {
    await navigateMainPage(fixtureTarget("fixture:twitch-live"));

    await serviceWorker.evaluate(async () => {
        await chrome.storage.local.set({ twitchClientId: "stale-client-id" });
    });

    const clientIdFetches: string[] = [];
    const gqlClientIds: string[] = [];
    const onRequest = (request: {
        url: () => string;
        resourceType: () => string;
        headers: () => Record<string, string>;
    }) => {
        const url = request.url();
        if (url === "https://www.twitch.tv/hivise" && request.resourceType() === "fetch") {
            clientIdFetches.push(url);
        }
        if (url === "https://gql.twitch.tv/gql") {
            const clientId = request.headers()["client-id"];
            if (clientId) gqlClientIds.push(clientId);
        }
    };
    const context = mainPage.context();
    context.on("request", onRequest);

    try {
        await withToolbarPopup(async (popupPage) => {
            await assertPopupSettles({
                popupPage,
                requiredPatterns: [{ label: "hourly SI rate", pattern: /\b(?:KB|MB|GB)\/hour\b/ }],
            });
        });

        const storedId = await serviceWorker.evaluate(
            async () =>
                (await chrome.storage.local.get("twitchClientId")).twitchClientId as
                    | string
                    | undefined,
        );
        expect(storedId).toBeDefined();
        expect(storedId).not.toBe("stale-client-id");
        expect(clientIdFetches).toHaveLength(1);
        expect(gqlClientIds[0]).toBe("stale-client-id");
        expect(gqlClientIds.slice(1)).not.toHaveLength(0);
        expect(gqlClientIds.slice(1).every((clientId) => clientId === storedId)).toBe(true);
    } finally {
        context.off("request", onRequest);
    }
});
