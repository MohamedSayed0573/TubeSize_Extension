import { requestPlaylistEstimate } from "@lib/playlistEstimate";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

export function usePlaylistEstimate(url: string) {
    const queryClient = useQueryClient();

    const query = useQuery({
        queryKey: ["playlistEstimate", url],
        queryFn: () => requestPlaylistEstimate(url, { intent: "peek" }),
        staleTime: 0,
        retry: false,
        refetchOnReconnect: true,
    });

    const startMutation = useMutation({
        mutationFn: () => requestPlaylistEstimate(url, { intent: "start" }),
        onSuccess: (snapshot) => {
            queryClient.setQueryData(["playlistEstimate", url], snapshot);
        },
    });

    return { query, startMutation };
}
