import type { PlaylistEstimate } from "@app-types/platforms.types";
import type { PopupTarget } from "@hooks/usePopupTarget";
import { formatPlaylistHeader, type HeaderViewData } from "@shared/domain/mediaEstimate";
import { requestPlaylistEstimate } from "@shared/domain/mediaEstimateClient";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import usePopupPrefs from "./usePopupPrefs";

type PlaylistPopupTarget = Extract<PopupTarget, { kind: "youtube-playlist" }>;

export type PopupPlaylistState =
    | {
          status: "loading";
          header: HeaderViewData;
      }
    | {
          status: "idle";
          header: HeaderViewData;
          start: () => void;
      }
    | {
          status: "error";
          header: HeaderViewData;
          error: unknown;
          isRetrying: boolean;
          retry: () => void;
      }
    | {
          status: "ready";
          header: HeaderViewData;
          estimate: PlaylistEstimate;
          includeAudio: boolean;
          isUpdatingAudio: boolean;
          setIncludeAudio: (includeAudio: boolean) => void;
      };

export function usePopupPlaylist(target: PlaylistPopupTarget): PopupPlaylistState {
    const queryClient = useQueryClient();
    const queryKey = ["playlistEstimate", target.tabUrl] as const;

    const query = useQuery({
        queryKey,
        queryFn: () => requestPlaylistEstimate(target.tabUrl, { intent: "peek" }),
        staleTime: 0,
        retry: false,
        refetchOnReconnect: true,
    });

    // A retry passes the error it is retrying, so the error card stays up while pending.
    const startMutation = useMutation<PlaylistEstimate | null, Error, { retryingError: unknown }>({
        mutationFn: () => requestPlaylistEstimate(target.tabUrl, { intent: "start" }),
        onSuccess: (est) => queryClient.setQueryData(queryKey, est),
    });

    const { query: popupPrefsQuery, updateMutation } = usePopupPrefs();

    const retryingError = startMutation.isPending ? startMutation.variables.retryingError : null;
    const activeError = startMutation.error ?? retryingError ?? query.error;
    const estimate = query.data ?? null;
    const header = formatPlaylistHeader(estimate, { includeDuration: activeError === null });

    if (activeError !== null) {
        return {
            status: "error",
            header,
            error: activeError,
            isRetrying: startMutation.isPending || query.isFetching,
            retry: () => startMutation.mutate({ retryingError: activeError }),
        };
    }

    if (query.isPending || startMutation.isPending || (estimate && popupPrefsQuery.isPending)) {
        return {
            status: "loading",
            header,
        };
    }

    if (!estimate) {
        return {
            status: "idle",
            header,
            start: () => startMutation.mutate({ retryingError: null }),
        };
    }

    if (popupPrefsQuery.isError) throw popupPrefsQuery.error;

    return {
        status: "ready",
        header,
        estimate,
        includeAudio: popupPrefsQuery.data?.includeAudio ?? true,
        isUpdatingAudio: updateMutation.isPending,
        setIncludeAudio: (includeAudio) => updateMutation.mutate({ includeAudio }),
    };
}
