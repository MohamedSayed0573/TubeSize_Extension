import {
    isMediaEstimateError,
    MediaEstimateError,
    type MediaEstimateErrorCode,
} from "@shared/domain/mediaEstimateError";
import { Effect } from "effect";

export function toMediaEstimateError(cause: unknown): MediaEstimateError {
    if (isMediaEstimateError(cause)) return cause;
    const message = cause instanceof Error ? cause.message : String(cause);
    return new MediaEstimateError("unknown", message, { cause });
}

export function attempt<A>(evaluate: () => A): Effect.Effect<A, MediaEstimateError> {
    return Effect.try({ try: evaluate, catch: toMediaEstimateError });
}

export function attemptPromise<A>(
    evaluate: () => PromiseLike<A>,
): Effect.Effect<A, MediaEstimateError> {
    return Effect.tryPromise({ try: evaluate, catch: toMediaEstimateError });
}

export function failWith(
    code: MediaEstimateErrorCode,
    message: string,
): Effect.Effect<never, MediaEstimateError> {
    return Effect.fail(new MediaEstimateError(code, message));
}
