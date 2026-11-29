import { getPopupIncludeAudio, setPopupIncludeAudio } from "@lib/settings";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

export default function usePopupIncludeAudio() {
    const queryClient = useQueryClient();
    const query = useQuery({
        queryKey: ["popupIncludeAudio"],
        queryFn: getPopupIncludeAudio,
    });

    const updateMutation = useMutation({
        mutationFn: setPopupIncludeAudio,

        onSuccess: async () => {
            await queryClient.invalidateQueries({ queryKey: ["popupIncludeAudio"] });
        },
    });

    return { query, updateMutation };
}
