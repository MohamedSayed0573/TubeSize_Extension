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

/** Follows the user through the welcome steps. `step` is undefined until the toolbar is first read. */
export default function useWelcomeStep() {
    const queryClient = useQueryClient();

    const { data: step } = useQuery({
        queryKey: QUERY_KEY,
        queryFn: async (): Promise<WelcomeStep> => {
            const toolbar = await readToolbarState().catch(() => undefined);
            // Read after the await, so a poll already in flight can't undo a skip.
            const previous = queryClient.getQueryData<WelcomeStep>(QUERY_KEY);
            // If the toolbar can't be read, the pin instructions still hold and can be skipped.
            if (!toolbar) return previous ?? { name: "pin" };
            return nextWelcomeStep(previous, toolbar);
        },
        // No event reports the popup or the dashboard opening.
        refetchInterval: (query) => (query.state.data?.name === "done" ? false : POLL_MS),
        // Opening the dashboard hides this tab.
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
