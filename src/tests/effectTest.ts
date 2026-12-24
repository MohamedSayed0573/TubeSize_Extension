import { Effect, Fiber, type Scope } from "effect";
import { TestClock } from "effect/testing";

type EffectTestBody<Args extends unknown[]> = (
    ...args: Args
) => Generator<Effect.Effect<unknown, unknown, Scope.Scope>, void, never>;

/** Test callback with its own `TestClock`; retries wait until the test advances the clock. */
export function effectTest<Args extends unknown[]>(
    body: EffectTestBody<Args>,
): (...args: Args) => Promise<void> {
    return (...args) =>
        Effect.gen(() => body(...args)).pipe(
            Effect.scoped,
            Effect.provide(TestClock.layer()),
            Effect.runPromise,
        );
}

/** Runs an effect to completion, advancing the test clock past every wait. */
export const runThroughWaits = Effect.fnUntraced(function* <A, E>(effect: Effect.Effect<A, E>) {
    const fiber = yield* Effect.forkChild(effect);
    while (fiber.pollUnsafe() === undefined) yield* TestClock.adjust("1 second");
    return yield* Fiber.join(fiber);
});
