import type { PlaylistScope } from "@app-types/platforms.types";
import Spinner from "@components/spinner";
import { usePlaylistEstimate } from "@hooks/usePlaylistEstimate";
import type { PopupTarget } from "@hooks/usePopupTarget";
import { type ReactNode, useState } from "react";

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
    const [scope, setScope] = useState<PlaylistScope>("all");
    const { query, resumeMutation } = usePlaylistEstimate(target.tabUrl);
    const [retryingError, setRetryingError] = useState<{
        key: string;
        error: unknown;
    } | null>(null);

    const { isPending, isError, isFetching, data: snapshot, error, refetch } = query;
    const retryKey = target.tabUrl;
    const activeError = isError
        ? error
        : isFetching && retryingError?.key === retryKey
          ? retryingError.error
          : null;

    const bucket = snapshot?.buckets[scope];
    const headerEstimate = activeError === null ? bucket?.estimate : undefined;
    const fallbackTitle = snapshot?.title || t("playlist_label");

    let content: ReactNode;
    if (activeError !== null) {
        content = (
            <MediaEstimateErrorCard
                error={activeError}
                isRetrying={isFetching}
                onRetry={() => {
                    setRetryingError({ key: retryKey, error: activeError });
                    void refetch().finally(() => {
                        setRetryingError((current) => (current?.key === retryKey ? null : current));
                    });
                }}
            />
        );
    } else if (isPending || !snapshot) {
        content = <Spinner />;
    } else {
        content = (
            <PlaylistView
                snapshot={snapshot}
                scope={scope}
                onScopeChange={setScope}
                onResume={() => resumeMutation.mutate()}
                isResuming={resumeMutation.isPending}
            />
        );
    }

    return (
        <>
            <Header estimate={headerEstimate} fallbackTitle={fallbackTitle} />
            <PopupViewContainer tabUrl={target.tabUrl}>{content}</PopupViewContainer>
        </>
    );
}
