import DashboardBanner from "@components/dashboardBanner";
import { Outlet } from "react-router";

export default function DashboardLayout() {
    return (
        <div className="bg-dash-bg flex min-h-screen w-full flex-col">
            <DashboardBanner />
            <main className="flex flex-1 flex-col">
                <Outlet />
            </main>
        </div>
    );
}
