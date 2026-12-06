import type { PlaylistEstimateSnapshot } from "@app-types/platforms.types";
import { requestPlaylistEstimate } from "@lib/playlistEstimate";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

export function usePlaylistEstimate(url: string) {
    const queryClient = useQueryClient();

    const query = useQuery({
        queryKey: ["playlistEstimate", url],
        queryFn: ({ queryKey }) => {
            const current = queryClient.getQueryData<PlaylistEstimateSnapshot>(queryKey);
            const intent = current?.status === "running" ? "poll" : "peek";
            return requestPlaylistEstimate(url, { intent });
        },
        refetchInterval: (currentQuery) => currentQuery.state.data?.nextPollMs ?? false,
        staleTime: 0,
        retry: false,
        refetchOnReconnect: true,
    });

    const startMutation = useMutation({
        mutationFn: () => requestPlaylistEstimate(url, { intent: "poll" }),
        onSuccess: (snapshot) => {
            queryClient.setQueryData(["playlistEstimate", url], snapshot);
        },
    });

    const resumeMutation = useMutation({
        mutationFn: () => requestPlaylistEstimate(url, { intent: "resume" }),
        onSuccess: (snapshot) => {
            queryClient.setQueryData(["playlistEstimate", url], snapshot);
        },
    });

    return { query, startMutation, resumeMutation };
}
