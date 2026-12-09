import {
    type OptionalPermission,
    hasOptionalPermission,
    removeOptionalPermission,
    requestOptionalPermission,
    watchOptionalPermission,
} from "@shared/extension/optionalPermissions";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";

function getOptionalPermissionQueryKey(permission: OptionalPermission) {
    return ["optionalPermission", permission] as const;
}

export default function useOptionalPermission(permission: OptionalPermission) {
    const queryClient = useQueryClient();

    const query = useQuery({
        queryKey: getOptionalPermissionQueryKey(permission),
        queryFn: () => hasOptionalPermission(permission),
    });

    useEffect(
        () =>
            watchOptionalPermission(permission, (granted) => {
                queryClient.setQueryData(getOptionalPermissionQueryKey(permission), granted);
            }),
        [permission, queryClient],
    );

    const toggleMutation = useMutation({
        mutationFn: (pendingResult: Promise<boolean>) => pendingResult,
        onSuccess: (granted) => {
            queryClient.setQueryData(getOptionalPermissionQueryKey(permission), granted);
        },
        onSettled: async () => {
            await queryClient.invalidateQueries({
                queryKey: getOptionalPermissionQueryKey(permission),
            });
        },
    });

    function toggle(enabled: boolean) {
        if (toggleMutation.isPending) return;
        // Start the browser request before TanStack Query's `await onMutate?.()` microtask so Firefox preserves the click gesture.
        const pendingResult = enabled
            ? requestOptionalPermission(permission)
            : removeOptionalPermission(permission).then((removed) => !removed);
        toggleMutation.mutate(pendingResult);
    }

    return { query, isToggling: toggleMutation.isPending, toggle };
}
