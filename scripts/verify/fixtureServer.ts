import { readFixturePort } from "./fixturePort";
import {
    FIXTURE_WEBSOCKET_HANDLER,
    handleUsageFixtureRequest,
    upgradeFixtureWebSocket,
} from "./fixtures";

const port = readFixturePort();

const server = Bun.serve({
    hostname: "127.0.0.1",
    port,
    websocket: FIXTURE_WEBSOCKET_HANDLER,
    fetch(req, srv) {
        if (upgradeFixtureWebSocket(req, srv)) return undefined;
        return handleUsageFixtureRequest(req) ?? new Response("Not found", { status: 404 });
    },
});

const shutdown = () => {
    void server.stop(true);
    process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
