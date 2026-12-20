/** Env var that overrides the fixture server port (set by `verify smoke` to a free port). */
export const FIXTURE_PORT_ENV = "TUBESIZE_FIXTURE_PORT";
const DEFAULT_FIXTURE_PORT = 43123;

/** Port the fixture server listens on and the smoke fixtures connect to. */
export function readFixturePort(): number {
    return Number(process.env[FIXTURE_PORT_ENV] ?? DEFAULT_FIXTURE_PORT);
}
