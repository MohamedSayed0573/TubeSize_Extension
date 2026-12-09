import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";

import { getPopupPrefs, savePopupPrefs, watchPopupPrefs } from "@/ui/popupPrefs";

export default function usePopupPrefs() {
    const queryClient = useQueryClient();
    const query = useQuery({
        queryKey: ["popupPrefs"],
        queryFn: getPopupPrefs,
    });

    useEffect(() => {
        return watchPopupPrefs(() => {
            void queryClient.invalidateQueries({ queryKey: ["popupPrefs"] });
        });
    }, [queryClient]);

    const updateMutation = useMutation({
        mutationFn: savePopupPrefs,
        onSuccess: async () => {
            await queryClient.invalidateQueries({ queryKey: ["popupPrefs"] });
        },
    });

    return { query, updateMutation };
}
