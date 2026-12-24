export const FIXTURE_PORT_ENV = "TUBESIZE_FIXTURE_PORT";
const DEFAULT_FIXTURE_PORT = 43123;

export function readFixturePort(): number {
    return Number(process.env[FIXTURE_PORT_ENV] ?? DEFAULT_FIXTURE_PORT);
}
