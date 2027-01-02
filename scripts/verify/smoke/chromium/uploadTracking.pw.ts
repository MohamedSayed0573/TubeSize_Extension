import { inspectDb } from "../../seed";
import { test } from "../helpers/chromiumFixtures";
import { expectUploadsCounted } from "../helpers/sharedFixtures";

test("upload-tracking", async ({ mainPage, serviceWorker, fixtureTarget, resetUsage }) => {
    await resetUsage("empty");
    const { url } = fixtureTarget("fixture:usage-site");
    await expectUploadsCounted(
        mainPage,
        url,
        async () => (await inspectDb(serviceWorker)).todayUsage[new URL(url).origin],
    );
});
