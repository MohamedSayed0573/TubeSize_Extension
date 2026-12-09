import { getSettings, saveSettings, watchSettings } from "@shared/extension/settings";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";

export default function useSettings() {
    const queryClient = useQueryClient();
    const query = useQuery({
        queryKey: ["settings"],
        queryFn: getSettings,
    });

    useEffect(() => {
        return watchSettings(() => {
            void queryClient.invalidateQueries({ queryKey: ["settings"] });
        });
    }, [queryClient]);

    const updateSettingsMutation = useMutation({
        mutationFn: saveSettings,

        onSuccess: async () => {
            await queryClient.invalidateQueries({ queryKey: ["settings"] });
        },
    });

    return { query, updateSettingsMutation };
}
