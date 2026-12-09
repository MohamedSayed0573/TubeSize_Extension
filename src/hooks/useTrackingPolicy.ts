import {
    getTrackingEnabled,
    setTrackingEnabled,
    watchTrackingEnabled,
} from "@shared/domain/trackingPolicy";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";

import { refreshUsageBadge } from "@/badge";

export default function useTrackingPolicy() {
    const queryClient = useQueryClient();
    const query = useQuery({
        queryKey: ["trackingEnabled"],
        queryFn: getTrackingEnabled,
    });

    useEffect(() => {
        return watchTrackingEnabled((enabled) => {
            queryClient.setQueryData(["trackingEnabled"], enabled);
        });
    }, [queryClient]);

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
