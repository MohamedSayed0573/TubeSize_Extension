import ChangelogNotice from "@components/changelogNotice";
import ReviewPrompt from "@components/reviewPrompt";
import useChangelogNotice from "@hooks/useChangelogNotice";
import useReviewPrompt from "@hooks/useReviewPrompt";

type Props = {
    canPromptForReview: boolean;
};

export function PopupNoticeSlot({ canPromptForReview }: Props) {
    const changelog = useChangelogNotice();
    const review = useReviewPrompt();

    if (changelog.isNewRelease) {
        return <ChangelogNotice version={changelog.version} onDismiss={changelog.dismiss} />;
    }

    if (!changelog.isPending && canPromptForReview && review.isEligible) {
        return (
            <ReviewPrompt
                onRate={review.rate}
                onRemindLater={review.remindLater}
                onDismiss={review.dismiss}
            />
        );
    }

    return null;
}
