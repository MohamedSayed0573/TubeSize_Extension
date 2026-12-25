import { readFirefoxDbAndBadge } from "../../firefox/browser";
import { test } from "../helpers/firefoxFixtures";
import { expectUploadsCounted } from "../helpers/sharedFixtures";

test("upload-tracking", async ({ firefoxSession, mainPage, fixtureTarget, resetUsage }) => {
    await resetUsage();
    const { url } = fixtureTarget("fixture:usage-site");
    await expectUploadsCounted(
        mainPage,
        url,
        async () => (await readFirefoxDbAndBadge(firefoxSession)).todayUsage[new URL(url).origin],
    );
});
