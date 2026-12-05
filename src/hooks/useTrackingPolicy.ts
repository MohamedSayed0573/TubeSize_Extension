import { getTrackingPolicy, saveTrackingPolicy } from "@lib/trackingPolicy";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { refreshUsageBadge } from "@/badge";

export default function useTrackingPolicy() {
    const queryClient = useQueryClient();
    const query = useQuery({
        queryKey: ["trackingPolicy"],
        queryFn: getTrackingPolicy,
    });

    const updateMutation = useMutation({
        mutationFn: saveTrackingPolicy,

        onSuccess: async (_data, variables) => {
            await queryClient.invalidateQueries({ queryKey: ["trackingPolicy"] });
            if (variables.trackingEnabled !== undefined) {
                await refreshUsageBadge().catch((err) => {
                    console.error("Failed to refresh usage badge:", err);
                });
            }
        },
    });

    return { query, updateMutation };
}
