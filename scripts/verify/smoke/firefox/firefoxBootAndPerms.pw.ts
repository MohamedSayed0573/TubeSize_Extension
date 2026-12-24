import { expect, test } from "../helpers/firefoxFixtures";

test("firefox-boot-and-perms", async ({ firefoxSession }) => {
    const { addon } = firefoxSession;
    expect(addon.backgroundScriptStatus).toBe("RUNNING");
    expect(addon.warnings ?? []).toEqual([]);

    const perms = await firefoxSession.evalBg<{
        permissions: string[];
        origins: string[];
    }>(`browser.permissions.getAll()`);
    expect(perms.permissions).not.toContain("favicon");
    expect(perms.permissions).not.toContain("webNavigation");
    expect(perms.permissions).not.toContain("downloads");
    for (const required of ["activeTab", "alarms", "scripting", "storage", "webRequest"]) {
        expect(perms.permissions).toContain(required);
    }

    const optionalPermissions = await firefoxSession.evalBg<string[]>(
        `browser.runtime.getManifest().optional_permissions ?? []`,
    );
    expect(optionalPermissions).toContain("downloads");
    expect(perms.origins).toContain("<all_urls>");

    const { isOnToolbar } = await firefoxSession.evalBg<{ isOnToolbar: boolean }>(
        `browser.action.getUserSettings()`,
    );
    expect(isOnToolbar, "a new install puts the TubeSize icon on the toolbar").toBe(true);
});
