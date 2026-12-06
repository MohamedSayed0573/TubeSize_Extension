import Spinner from "@components/spinner";
import { usePlaylistEstimate } from "@hooks/usePlaylistEstimate";
import type { PopupTarget } from "@hooks/usePopupTarget";
import type { ReactNode } from "react";

import { t } from "@/i18n/t";

import Header from "./header";
import MediaEstimateErrorCard from "./platforms/mediaEstimateErrorCard";
import PlaylistView from "./platforms/playlistView";
import { PopupViewContainer } from "./popupViewContainer";

type PlaylistTarget = Extract<PopupTarget, { kind: "youtube-playlist" }>;

type Props = {
    target: PlaylistTarget;
};

export function PopupPlaylistView({ target }: Props) {
    const { query, startMutation, resumeMutation } = usePlaylistEstimate(target.tabUrl);

    const { isPending, isError, isFetching, data: snapshot, error } = query;
    const activeError = startMutation.isError
        ? startMutation.error
        : resumeMutation.isError
          ? resumeMutation.error
          : isError
            ? error
            : null;
    const isRetrying = startMutation.isPending || isFetching;

    const fallbackTitle = snapshot?.title || t("playlist_label");
    const durationSeconds = activeError === null ? snapshot?.durationSeconds : undefined;

    let content: ReactNode;
    if (activeError !== null) {
        content = (
            <MediaEstimateErrorCard
                error={activeError}
                isRetrying={isRetrying}
                onRetry={() => {
                    startMutation.reset();
                    resumeMutation.reset();
                    startMutation.mutate();
                }}
            />
        );
    } else if (isPending || !snapshot) {
        content = <Spinner />;
    } else {
        content = (
            <PlaylistView
                snapshot={snapshot}
                onStart={() => startMutation.mutate()}
                isStarting={startMutation.isPending}
                onResume={() => resumeMutation.mutate()}
                isResuming={resumeMutation.isPending}
            />
        );
    }

    return (
        <>
            <Header fallbackTitle={fallbackTitle} durationSeconds={durationSeconds} />
            <PopupViewContainer tabUrl={target.tabUrl}>{content}</PopupViewContainer>
        </>
    );
}
