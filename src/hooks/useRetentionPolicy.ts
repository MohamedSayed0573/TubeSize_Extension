import {
    getRetentionDays,
    setRetentionDays,
    watchRetentionDays,
} from "@shared/domain/retentionPolicy";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";

export default function useRetentionPolicy() {
    const queryClient = useQueryClient();
    const query = useQuery({
        queryKey: ["retentionDays"],
        queryFn: getRetentionDays,
    });

    useEffect(() => {
        return watchRetentionDays((days) => {
            queryClient.setQueryData(["retentionDays"], days);
        });
    }, [queryClient]);

    const updateMutation = useMutation({
        mutationFn: setRetentionDays,
        onSuccess: () => queryClient.invalidateQueries({ queryKey: ["retentionDays"] }),
    });

    return { query, updateMutation };
}
