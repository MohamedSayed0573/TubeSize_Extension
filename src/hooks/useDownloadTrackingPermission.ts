import {
    hasDownloadsPermission,
    removeDownloadsPermission,
    requestDownloadsPermission,
    watchDownloadsPermission,
} from "@lib/downloadPermission";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";

const DOWNLOADS_PERMISSION_QUERY_KEY = ["downloadsPermission"] as const;

export default function useDownloadTrackingPermission() {
    const queryClient = useQueryClient();

    const query = useQuery({
        queryKey: DOWNLOADS_PERMISSION_QUERY_KEY,
        queryFn: hasDownloadsPermission,
    });

    useEffect(
        () =>
            watchDownloadsPermission((granted) => {
                queryClient.setQueryData(DOWNLOADS_PERMISSION_QUERY_KEY, granted);
            }),
        [queryClient],
    );

    const toggleMutation = useMutation({
        mutationFn: (enabled: boolean) => {
            if (enabled) {
                return requestDownloadsPermission();
            }
            return removeDownloadsPermission().then((removed) => !removed);
        },
        onSuccess: (granted) => {
            queryClient.setQueryData(DOWNLOADS_PERMISSION_QUERY_KEY, granted);
        },
        onSettled: async () => {
            await queryClient.invalidateQueries({ queryKey: DOWNLOADS_PERMISSION_QUERY_KEY });
        },
    });

    return { query, toggleMutation };
}
