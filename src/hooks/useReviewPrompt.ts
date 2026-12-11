import {
    checkReviewPromptEligibility,
    markReviewPromptDone,
    snoozeReviewPrompt,
} from "@shared/extension/reviewPrompt";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

const REVIEW_PROMPT_QUERY_KEY = ["reviewPrompt"] as const;

export default function useReviewPrompt() {
    const queryClient = useQueryClient();

    const query = useQuery({
        queryKey: REVIEW_PROMPT_QUERY_KEY,
        queryFn: () => checkReviewPromptEligibility(),
    });

    const hideOptimistically = async () => {
        queryClient.setQueryData<boolean>(REVIEW_PROMPT_QUERY_KEY, false);
        await queryClient.cancelQueries({ queryKey: REVIEW_PROMPT_QUERY_KEY });
    };

    const doneMutation = useMutation({
        mutationFn: () => markReviewPromptDone(),
        onMutate: hideOptimistically,
        onError: (err) => {
            console.error("Failed to dismiss review prompt", err);
        },
    });

    const snoozeMutation = useMutation({
        mutationFn: () => snoozeReviewPrompt(),
        onMutate: hideOptimistically,
        onError: (err) => {
            console.error("Failed to snooze review prompt", err);
        },
    });

    const markDone = () => {
        doneMutation.mutate();
    };

    return {
        isEligible: query.data ?? false,
        rate: markDone,
        remindLater: () => {
            snoozeMutation.mutate();
        },
        dismiss: markDone,
    };
}
