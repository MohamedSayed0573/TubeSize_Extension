import type { MediaEstimate } from "@app-types/platforms.types";
import Spinner from "@components/spinner";
import useSettings from "@hooks/useSettings";
import { projectEstimateFormats } from "@lib/mediaEstimate";

import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Switch } from "@/components/ui/switch";
import { TooltipProvider } from "@/components/ui/tooltip";
import usePopupPrefs from "@/hooks/usePopupPrefs";
import { t } from "@/i18n/t";

import AdvancedFormatItem from "./advancedFormatItem";
import AudioFormatItem from "./audioFormatItem";
import FormatItem from "./formatItem";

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
                <FieldGroup className="rounded-lg border border-teal-950 bg-stone-800 px-3 py-1.5">
                    <Field orientation="horizontal">
                        <FieldLabel
                            htmlFor="includeAudioToggle"
                            className="cursor-pointer text-xs font-medium text-zinc-400"
                        >
                            {t("popup_includeAudio")}
                        </FieldLabel>
                        <Switch
                            id="includeAudioToggle"
                            size="sm"
                            className="cursor-pointer"
                            checked={includeAudio}
                            disabled={isPending}
                            onCheckedChange={(checked) =>
                                updatePopupPrefs({ includeAudio: checked })
                            }
                        />
                    </Field>
                </FieldGroup>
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
