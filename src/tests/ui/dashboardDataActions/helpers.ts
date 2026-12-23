import { afterEach, beforeEach, setSystemTime, spyOn } from "bun:test";

import { toOrigin } from "@shared/domain/domain";
import { toDateKey } from "@shared/utils/dateUtils";

import { clearDatabaseData } from "@/db";
import { createUsageTracker } from "@/entrypoints/background/usage";
import { onBackgroundMessage, toBackgroundResponse } from "@/messaging";

export function origin(url: string) {
    const parsed = toOrigin(url);
    if (!parsed) throw new Error(`Invalid test origin: ${url}`);
    return parsed;
}

export function dateKey(value: string) {
    const parsed = toDateKey(value);
    if (!parsed) throw new Error(`Invalid test date key: ${value}`);
    return parsed;
}

export function createJsonFile(content: string, name = "usage.json"): File {
    return new File([content], name, { type: "application/json" });
}

export function setupDashboardDataActionsHarness() {
    const spies: Array<{ mockRestore: () => void }> = [];

    beforeEach(async () => {
        await clearDatabaseData();
        const tracker = createUsageTracker({ downloads: null });
        onBackgroundMessage("clearUsage", () => toBackgroundResponse(() => tracker.clearUsage()));
        onBackgroundMessage("deleteUsage", ({ data }) =>
            toBackgroundResponse(() => tracker.deleteUsage(data)),
        );
        onBackgroundMessage("importUsage", ({ data }) =>
            toBackgroundResponse(() => tracker.importUsage(data.jsonText)),
        );
    });

    afterEach(async () => {
        setSystemTime();
        for (const spy of spies.splice(0)) {
            spy.mockRestore();
        }
        await clearDatabaseData();
    });

    function interceptFileInputClick() {
        const clickedInputs: HTMLInputElement[] = [];
        const spy = spyOn(HTMLInputElement.prototype, "click").mockImplementation(function (
            this: HTMLInputElement,
        ) {
            if (this.type === "file") {
                clickedInputs.push(this);
            }
        });
        spies.push(spy);
        return clickedInputs;
    }

    return { spies, interceptFileInputClick };
}
