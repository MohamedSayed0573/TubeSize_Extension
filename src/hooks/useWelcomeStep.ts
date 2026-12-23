import { readToolbarState, type ToolbarState } from "@shared/extension/toolbar";
import { useQuery, useQueryClient } from "@tanstack/react-query";

export type WelcomeStep =
    | { name: "pin" }
    | { name: "open-dashboard"; popupOpen: boolean }
    | { name: "done"; pinned: boolean };

const QUERY_KEY = ["welcomeStep"] as const;
const POLL_MS = 250;

function nextWelcomeStep(previous: WelcomeStep | undefined, toolbar: ToolbarState): WelcomeStep {
    if (previous?.name === "done") return previous;
    if (toolbar.open === "dashboard") return { name: "done", pinned: toolbar.pinned };
    if (!toolbar.pinned) return { name: "pin" };
    return { name: "open-dashboard", popupOpen: toolbar.open === "popup" };
}

export default function useWelcomeStep() {
    const queryClient = useQueryClient();

    const { data: step } = useQuery({
        queryKey: QUERY_KEY,
        queryFn: async (): Promise<WelcomeStep> => {
            const toolbar = await readToolbarState().catch(() => undefined);
            const previous = queryClient.getQueryData<WelcomeStep>(QUERY_KEY);
            if (!toolbar) return previous ?? { name: "pin" };
            return nextWelcomeStep(previous, toolbar);
        },
        refetchInterval: (query) => (query.state.data?.name === "done" ? false : POLL_MS),
        refetchIntervalInBackground: true,
    });

    function skip() {
        queryClient.setQueryData<WelcomeStep>(QUERY_KEY, {
            name: "done",
            pinned: step?.name === "open-dashboard",
        });
    }

    return { step, skip };
}
