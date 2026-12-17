import { Skeleton } from "@components/ui/skeleton";
import DashboardBanner from "@pages/dashboard/overview/dashboardBanner";
import DashboardBody from "@pages/dashboard/shared/dashboardBody";

import VideoTableRowSkeleton from "./videoTableRowSkeleton";

export default function VideosTableSkeleton({ rows = 8 }: { rows?: number }) {
    return (
        <>
            <DashboardBanner />
            <div className="border-dash-border bg-dash-surface border-b">
                <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 px-6 py-5">
                    <Skeleton className="h-4 w-32" />
                    <div className="flex items-end justify-between gap-4">
                        <Skeleton className="h-7 w-64" />
                        <div className="flex flex-col items-end gap-1.5">
                            <Skeleton className="h-3 w-24" />
                            <Skeleton className="h-7 w-20" />
                        </div>
                    </div>
                </div>
            </div>

            <DashboardBody className="flex-1">
                <div className="border-dash-border bg-dash-surface overflow-hidden rounded-xl border">
                    <div className="border-dash-border bg-dash-surface-raised h-10 border-b" />
                    <table className="w-full border-collapse">
                        <tbody>
                            {Array.from({ length: rows }, (_, index) => (
                                <VideoTableRowSkeleton key={index} />
                            ))}
                        </tbody>
                    </table>
                </div>
            </DashboardBody>
        </>
    );
}
