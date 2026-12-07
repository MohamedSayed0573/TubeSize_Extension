import ChangelogNotice from "@components/changelogNotice";
import { Outlet } from "react-router";

export function PopupLayout() {
    return (
        <div className="w-full">
            <ChangelogNotice />
            <Outlet />
        </div>
    );
}
