import type { PlaylistEstimate } from "@app-types/platforms.types";
import type { PlaylistProgress } from "@app-types/types";
import type { PopupTarget } from "@hooks/usePopupTarget";
import { formatPlaylistHeader, type HeaderViewData } from "@shared/domain/mediaEstimate";
import {
    PLAYLIST_PROGRESS_POLL_MS,
    requestPlaylistEstimate,
    requestPlaylistProgress,
} from "@shared/domain/mediaEstimateClient";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { sendTabMessage } from "@/messaging";

import usePopupPrefs from "./usePopupPrefs";
import useSettings from "./useSettings";

type PlaylistPopupTarget = Extract<PopupTarget, { kind: "youtube-playlist" }>;

export type PopupPlaylistState =
    | {
          status: "loading";
          header: HeaderViewData;
          /** False while only checking for a cached result. */
          isEstimating: boolean;
          /** Missing until the playlist's videos are known. */
          progress?: PlaylistProgress;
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
          showAudioToggle: boolean;
          includeAudio: boolean;
          isUpdatingAudio: boolean;
          setIncludeAudio: (includeAudio: boolean) => void;
      };

function notifyPlaylistCard({ tabId, playlistId }: PlaylistPopupTarget): void {
    if (tabId === undefined) return;
    // The tab may have no content script, such as one opened before TubeSize was installed.
    sendTabMessage("playlistEstimateStarted", { playlistId }, { tabId, frameId: 0 }).catch(
        () => undefined,
    );
}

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

    const startMutation = useMutation<PlaylistEstimate | null, Error, { retryingError: unknown }>({
        mutationFn: () => {
            notifyPlaylistCard(target);
            return requestPlaylistEstimate(target.tabUrl, { intent: "start" });
        },
        onSuccess: (est) => queryClient.setQueryData(queryKey, est),
    });

    // The first check joins a run that is already going, so it can have progress to show too.
    const { data: progress } = useQuery({
        queryKey: ["playlistProgress", target.tabUrl],
        queryFn: () => requestPlaylistProgress(target.tabUrl),
        enabled: query.isPending || startMutation.isPending,
        refetchInterval: PLAYLIST_PROGRESS_POLL_MS,
        retry: false,
    });

    const { query: settingsQuery } = useSettings();
    const { query: popupPrefsQuery, updateMutation } = usePopupPrefs();
    const advancedView = settingsQuery.data?.advancedView ?? false;
    const arePreferencesPending =
        settingsQuery.isPending || (advancedView && popupPrefsQuery.isPending);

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

    if (query.isPending || startMutation.isPending || (estimate && arePreferencesPending)) {
        return {
            status: "loading",
            header,
            isEstimating: startMutation.isPending || Boolean(progress),
            ...(progress && { progress }),
        };
    }

    if (!estimate) {
        return {
            status: "idle",
            header,
            start: () => startMutation.mutate({ retryingError: null }),
        };
    }

    if (settingsQuery.isError) throw settingsQuery.error;
    if (advancedView && popupPrefsQuery.isError) throw popupPrefsQuery.error;

    return {
        status: "ready",
        header,
        estimate,
        showAudioToggle: advancedView && estimate.hasAudio,
        includeAudio: advancedView ? (popupPrefsQuery.data?.includeAudio ?? true) : true,
        isUpdatingAudio: updateMutation.isPending,
        setIncludeAudio: (includeAudio) => updateMutation.mutate({ includeAudio }),
    };
}
