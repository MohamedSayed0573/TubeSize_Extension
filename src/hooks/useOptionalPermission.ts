import {
    type OptionalPermission,
    hasOptionalPermission,
    removeOptionalPermission,
    requestOptionalPermission,
    watchOptionalPermission,
} from "@lib/optionalPermissions";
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
        mutationFn: (enabled: boolean) => {
            if (enabled) {
                return requestOptionalPermission(permission);
            }
            return removeOptionalPermission(permission).then((removed) => !removed);
        },
        onSuccess: (granted) => {
            queryClient.setQueryData(getOptionalPermissionQueryKey(permission), granted);
        },
        onSettled: async () => {
            await queryClient.invalidateQueries({
                queryKey: getOptionalPermissionQueryKey(permission),
            });
        },
    });

    return { query, toggleMutation };
}
