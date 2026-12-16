/** Visible keyboard focus shared by every Settings control (≥ 3:1 against the popup background). */
export const SETTINGS_FOCUS_RING =
    "outline-none focus-visible:ring-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-zinc-200";

export function settingDescriptionId(controlId: string): string {
    return `${controlId}-description`;
}
