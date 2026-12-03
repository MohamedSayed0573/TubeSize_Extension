import { getSettings, saveSettings } from "@lib/settings";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { refreshUsageBadge } from "@/badge";

export default function useSettings() {
    const queryClient = useQueryClient();
    const query = useQuery({
        queryKey: ["settings"],
        queryFn: getSettings,
    });

    const updateSettingsMutation = useMutation({
        mutationFn: saveSettings,

        onSuccess: async (_data, variables) => {
            await queryClient.invalidateQueries({ queryKey: ["settings"] });
            if (variables.trackingEnabled !== undefined) {
                await refreshUsageBadge().catch((err) => {
                    console.error("Failed to refresh usage badge:", err);
                });
            }
        },
    });

    return { query, updateSettingsMutation };
}
