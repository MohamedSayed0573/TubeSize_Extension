import {
    getTrackingEnabled,
    setTrackingEnabled,
    watchTrackingEnabled,
} from "@shared/domain/trackingPolicy";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";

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
        onSuccess: () => queryClient.invalidateQueries({ queryKey: ["trackingEnabled"] }),
    });

    return { query, updateMutation };
}
