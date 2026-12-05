import { getTrackingEnabled, setTrackingEnabled } from "@lib/trackingPolicy";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { refreshUsageBadge } from "@/badge";

export default function useTrackingPolicy() {
    const queryClient = useQueryClient();
    const query = useQuery({
        queryKey: ["trackingEnabled"],
        queryFn: getTrackingEnabled,
    });

    const updateMutation = useMutation({
        mutationFn: setTrackingEnabled,
        onSuccess: async () => {
            await queryClient.invalidateQueries({ queryKey: ["trackingEnabled"] });
            await refreshUsageBadge().catch((err) => {
                console.error("Failed to refresh usage badge:", err);
            });
        },
    });

    return { query, updateMutation };
}
