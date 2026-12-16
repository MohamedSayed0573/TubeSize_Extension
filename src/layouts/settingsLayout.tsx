import SettingsHeader from "@components/settingsHeader";
import { isToolbarPopup } from "@shared/extension/browser";
import { useLayoutEffect } from "react";
import { Outlet } from "react-router";

const SETTINGS_WIDTH = "320px";

export default function SettingsLayout() {
    useLayoutEffect(() => {
        const { style } = document.documentElement;
        // The toolbar popup sizes itself from its content, so it needs a fixed width
        // (a `vw`/media-query width makes it shrink). Anywhere else, such as a tab or a
        // narrow host, reflow up to the same width instead of clipping.
        if (isToolbarPopup()) {
            style.width = SETTINGS_WIDTH;
        } else {
            style.width = "auto";
            style.maxWidth = SETTINGS_WIDTH;
        }
        return () => {
            style.removeProperty("width");
            style.removeProperty("max-width");
        };
    }, []);

    return (
        <div className="w-full">
            <SettingsHeader />
            <Outlet />
        </div>
    );
}
