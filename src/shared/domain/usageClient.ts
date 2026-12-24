import type { UsageDeletion } from "@app-types/types";

import { type BackgroundResponse, sendBackgroundMessage } from "@/messaging";

function assertSuccess(response: BackgroundResponse<null>): void {
    if (!response.success) throw new Error(response.message);
}

export async function requestClearUsage(): Promise<void> {
    assertSuccess(await sendBackgroundMessage("clearUsage", undefined));
}

export async function requestDeleteUsage(deletion: UsageDeletion): Promise<void> {
    assertSuccess(await sendBackgroundMessage("deleteUsage", deletion));
}

export async function requestImportUsage(jsonText: string): Promise<void> {
    assertSuccess(await sendBackgroundMessage("importUsage", { jsonText }));
}

export async function requestFillSampleUsage(): Promise<void> {
    assertSuccess(await sendBackgroundMessage("fillSampleUsage", undefined));
}
