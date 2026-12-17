import { Skeleton } from "@components/ui/skeleton";

export default function VideoTableRowSkeleton() {
    return (
        <tr className="border-dash-border border-b">
            <td className="w-12 p-3 text-center">
                <Skeleton className="mx-auto size-4" />
            </td>
            <td className="p-3">
                <div className="flex items-center gap-4">
                    <Skeleton className="aspect-video w-28 shrink-0 rounded-md" />
                    <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                        <Skeleton className="h-4 w-3/4" />
                        <Skeleton className="h-3 w-2/5" />
                    </div>
                </div>
            </td>
            <td className="w-36 p-3">
                <Skeleton className="ms-auto h-4 w-16" />
            </td>
        </tr>
    );
}
