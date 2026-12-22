import { type BackgroundResponse, sendBackgroundMessage } from "@/messaging";

function assertSuccess(response: BackgroundResponse<null>): void {
    if (!response.success) throw new Error(response.message);
}

export async function requestClearUsage(): Promise<void> {
    assertSuccess(await sendBackgroundMessage("clearUsage", undefined));
}

export async function requestImportUsage(jsonText: string): Promise<void> {
    assertSuccess(await sendBackgroundMessage("importUsage", { jsonText }));
}
