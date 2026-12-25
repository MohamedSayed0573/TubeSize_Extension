import { matchUrlProtocol, type UsageMeter } from "./helpers";
import type { UploadBodyReader } from "./uploadBody";

interface NavigationScope {
    navigation?: EventTarget;
}

function getSubmittedForm(event: Event): FormData | undefined {
    const formData: unknown = "formData" in event ? event.formData : undefined;
    if (!(formData instanceof FormData)) return undefined;
    const destination: unknown = "destination" in event ? event.destination : undefined;
    return matchUrlProtocol(undefined, destination, undefined, /^https?:$/) ? formData : undefined;
}

/**
 * Counts POST form submissions that navigate this frame. The page is replaced only once the
 * server has answered, so call `commit` as the page goes away.
 */
export function trackFormUploads(
    scope: NavigationScope,
    m: UsageMeter,
    bodyReader: UploadBodyReader,
): [commit: () => void, stop: () => void] {
    const { navigation } = scope;
    if (!navigation) return [() => undefined, () => undefined];

    let pending = 0;
    const onNavigate = (event: Event) => {
        const form = getSubmittedForm(event);
        if (!form) {
            pending = 0;
            return;
        }
        // The event does not say how the form is encoded, but only multipart forms send files.
        const entries = [...form];
        const texts = entries.flatMap(([name, value]) =>
            typeof value === "string" ? [[name, value.replaceAll(/\r\n|\r|\n/g, "\r\n")]] : [],
        );
        const hasFiles = texts.length < entries.length;
        pending = bodyReader.sizeOf(hasFiles ? form : new URLSearchParams(texts));
    };
    // Either the page handled the submission itself, or it was cancelled.
    const onSettled = () => {
        pending = 0;
    };
    navigation.addEventListener("navigate", onNavigate);
    navigation.addEventListener("navigatesuccess", onSettled);
    navigation.addEventListener("navigateerror", onSettled);

    return [
        () => {
            m.add(pending);
            pending = 0;
        },
        () => {
            navigation.removeEventListener("navigate", onNavigate);
            navigation.removeEventListener("navigatesuccess", onSettled);
            navigation.removeEventListener("navigateerror", onSettled);
        },
    ];
}
