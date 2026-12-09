import type { MediaEstimate } from "@app-types/platforms.types";
import Spinner from "@components/spinner";
import useSettings from "@hooks/useSettings";
import { projectEstimateFormats } from "@shared/domain/mediaEstimate";

import { TooltipProvider } from "@/components/ui/tooltip";
import usePopupPrefs from "@/hooks/usePopupPrefs";

import AdvancedFormatItem from "./advancedFormatItem";
import AudioFormatItem from "./audioFormatItem";
import FormatItem from "./formatItem";
import { IncludeAudioToggle } from "./includeAudioToggle";

type Props = {
    estimate: MediaEstimate;
    currentQuality?: number;
};

export default function FormatView({ estimate, currentQuality }: Props) {
    const { query } = useSettings();
    const { query: popupPrefsQuery, updateMutation: updatePopupPrefsMutation } = usePopupPrefs();
    const { mutate: updatePopupPrefs, isPending } = updatePopupPrefsMutation;

    if (query.isPending || (query.data?.advancedView && popupPrefsQuery.isPending)) {
        return <Spinner />;
    }
    if (query.isError) throw query.error;
    if (query.data.advancedView && popupPrefsQuery.isError) throw popupPrefsQuery.error;

    const { advancedView } = query.data;
    const includeAudio = popupPrefsQuery.data?.includeAudio ?? true;

    const { audio } = estimate;
    const showAudioControls = advancedView && audio !== undefined;
    const formats = projectEstimateFormats(estimate, {
        includeAudio: advancedView ? includeAudio : true,
    });

    return (
        <TooltipProvider delay={200}>
            {showAudioControls && (
                <IncludeAudioToggle
                    checked={includeAudio}
                    disabled={isPending}
                    onCheckedChange={(checked) => updatePopupPrefs({ includeAudio: checked })}
                />
            )}
            {formats.map((format) =>
                advancedView ? (
                    <AdvancedFormatItem
                        key={format.key}
                        format={format}
                        currentQuality={currentQuality}
                    />
                ) : (
                    <FormatItem key={format.key} format={format} currentQuality={currentQuality} />
                ),
            )}
            {showAudioControls && formats[0] && (
                <AudioFormatItem
                    audio={audio}
                    kind={formats[0].kind}
                    hideRate={formats[0].hideRate}
                />
            )}
        </TooltipProvider>
    );
}
