import SettingsHeader from "@components/settingsHeader";
import { useLayoutEffect } from "react";
import { Outlet } from "react-router";

export default function SettingsLayout() {
    useLayoutEffect(() => {
        document.documentElement.style.width = "290px";
        return () => {
            document.documentElement.style.removeProperty("width");
        };
    }, []);

    return (
        <div className="w-full">
            <SettingsHeader />
            <Outlet />
        </div>
    );
}
