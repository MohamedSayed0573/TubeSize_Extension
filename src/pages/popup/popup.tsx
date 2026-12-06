import Spinner from "@components/spinner";
import { usePopupTarget } from "@hooks/usePopupTarget";
import useSettings from "@hooks/useSettings";
import Header from "@pages/popup/header";

import { NoVideoView } from "./noVideoView";
import { PopupEstimateView } from "./popupEstimateView";

export default function Popup() {
    useSettings();
    const state = usePopupTarget();

    if (state.status === "pending") {
        return (
            <>
                <Header />
                <Spinner />
            </>
        );
    }

    if (state.target.kind === "no-video") {
        return <NoVideoView tabUrl={state.target.tabUrl} />;
    }

    return <PopupEstimateView target={state.target} />;
}
