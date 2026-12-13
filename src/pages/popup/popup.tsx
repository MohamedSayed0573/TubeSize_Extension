import { PopupNoticeSlot } from "@components/popupNoticeSlot";
import Spinner from "@components/spinner";
import { usePopupTarget } from "@hooks/usePopupTarget";
import useSettings from "@hooks/useSettings";
import Header from "@pages/popup/header";

import { NoVideoView } from "./noVideoView";
import { PopupEstimateView } from "./popupEstimateView";
import { PopupPlaylistView } from "./popupPlaylistView";

export default function Popup() {
    // Pre-warm settings in parallel with tab resolution so FormatView avoids a second spinner flash.
    useSettings();
    const state = usePopupTarget();

    if (state.status === "pending") {
        return (
            <>
                <PopupNoticeSlot canPromptForReview={false} />
                <Header />
                <Spinner />
            </>
        );
    }

    if (state.target.kind === "no-video") {
        return (
            <NoVideoView
                tabUrl={state.target.tabUrl}
                hasOffscreenVideo={state.target.hasOffscreenVideo}
            />
        );
    }

    if (state.target.kind === "youtube-playlist") {
        return <PopupPlaylistView target={state.target} />;
    }

    return <PopupEstimateView target={state.target} />;
}
