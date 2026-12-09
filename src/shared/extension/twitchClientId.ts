import { storage } from "@wxt-dev/storage";

// Twitch's public web client ID changes rarely, so cache it instead of
// re-downloading the full Twitch page on every estimate.
const twitchClientIdItem = storage.defineItem<string>("local:twitchClientId");

export async function readTwitchClientId(): Promise<string | null> {
    return (await twitchClientIdItem.getValue()) ?? null;
}

export async function saveTwitchClientId(clientId: string): Promise<void> {
    await twitchClientIdItem.setValue(clientId);
}

export async function clearTwitchClientId(): Promise<void> {
    await twitchClientIdItem.removeValue();
}
