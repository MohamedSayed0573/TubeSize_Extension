import { requestPlaylistEstimate } from "@lib/playlistEstimate";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

export function usePlaylistEstimate(url: string, enabled = true) {
    const queryClient = useQueryClient();

    const query = useQuery({
        queryKey: ["playlistEstimate", url],
        queryFn: () => requestPlaylistEstimate(url),
        enabled,
        refetchInterval: (currentQuery) => currentQuery.state.data?.nextPollMs ?? false,
        staleTime: 5 * 60_000,
        retry: false,
        refetchOnReconnect: true,
    });

    const resumeMutation = useMutation({
        mutationFn: () => requestPlaylistEstimate(url, { intent: "resume" }),
        onSuccess: (snapshot) => {
            queryClient.setQueryData(["playlistEstimate", url], snapshot);
        },
    });

    return { query, resumeMutation };
}
