import { storage } from "@wxt-dev/storage";

const REVIEW_PROMPT_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

const reviewFirstSeenAt = storage.defineItem<number>("local:reviewFirstSeenAt");
const reviewPromptDismissed = storage.defineItem<boolean>("local:reviewPromptDismissed");
const reviewSnoozeUntil = storage.defineItem<number>("local:reviewSnoozeUntil");

export async function ensureReviewFirstSeenAt(now: number = Date.now()): Promise<number> {
    const existing = await reviewFirstSeenAt.getValue();
    if (typeof existing === "number" && Number.isFinite(existing)) {
        return existing;
    }

    await reviewFirstSeenAt.setValue(now);
    return now;
}

export async function checkReviewPromptEligibility(now: number = Date.now()): Promise<boolean> {
    try {
        const [dismissed, firstSeenAt, snoozeUntil] = await Promise.all([
            reviewPromptDismissed.getValue(),
            reviewFirstSeenAt.getValue(),
            reviewSnoozeUntil.getValue(),
        ]);

        if (dismissed === true) return false;

        if (typeof firstSeenAt !== "number" || !Number.isFinite(firstSeenAt)) {
            await reviewFirstSeenAt.setValue(now);
            return false;
        }

        if (now - firstSeenAt < REVIEW_PROMPT_WINDOW_MS) return false;

        if (typeof snoozeUntil === "number" && Number.isFinite(snoozeUntil) && now < snoozeUntil) {
            return false;
        }

        return true;
    } catch (err) {
        console.error("Failed to check review prompt eligibility", err);
        return false;
    }
}

export async function markReviewPromptDone(): Promise<void> {
    await reviewPromptDismissed.setValue(true);
    await reviewSnoozeUntil.removeValue();
}

export async function snoozeReviewPrompt(now: number = Date.now()): Promise<void> {
    await reviewSnoozeUntil.setValue(now + REVIEW_PROMPT_WINDOW_MS);
}
