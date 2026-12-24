import { Effect, type Scope } from "effect";
import { TestClock } from "effect/testing";

/** Test callback with its own `TestClock`; retries wait until the test advances the clock. */
export function effectTest<Args extends unknown[]>(
    body: (...args: Args) => Effect.fn.Return<void, unknown, Scope.Scope>,
): (...args: Args) => Promise<void> {
    return (...args) =>
        Effect.gen(() => body(...args)).pipe(
            Effect.scoped,
            Effect.provide(TestClock.layer()),
            Effect.runPromise,
        );
}
