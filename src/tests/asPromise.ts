import { Effect } from "effect";

export function asPromise<Args extends unknown[], A, E>(
    run: (...args: Args) => Effect.Effect<A, E>,
): (...args: Args) => Promise<A> {
    return (...args) => Effect.runPromise(run(...args));
}
