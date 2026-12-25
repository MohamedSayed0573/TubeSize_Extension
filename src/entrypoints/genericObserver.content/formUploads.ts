import { matchUrlProtocol, type UsageMeter } from "./helpers";
import type { UploadSizer } from "./uploadBody";

interface NavigationScope {
    navigation?: EventTarget;
}

function getSubmittedForm(event: Event): FormData | undefined {
    const formData: unknown = "formData" in event ? event.formData : undefined;
    if (!(formData instanceof FormData)) return undefined;
    const destination: unknown = "destination" in event ? event.destination : undefined;
    return matchUrlProtocol(undefined, destination, undefined, /^https?:$/) ? formData : undefined;
}

function isMultipart(event: Event, form: FormData): boolean {
    const source: unknown = "sourceElement" in event ? event.sourceElement : undefined;
    if (source instanceof HTMLFormElement) return source.enctype === "multipart/form-data";
    if (source instanceof HTMLButtonElement || source instanceof HTMLInputElement) {
        return (source.formEnctype || source.form?.enctype) === "multipart/form-data";
    }
    // Chromium before 134 does not say which element submitted the form.
    return [...form.values()].some((value) => typeof value !== "string");
}

/**
 * Counts POST form submissions that navigate this frame. The page is replaced only once the
 * server has answered, so call `commit` as the page goes away.
 */
export function trackFormUploads(
    scope: NavigationScope,
    m: UsageMeter,
    sizeOfBody: UploadSizer,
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
        if (isMultipart(event, form)) {
            pending = sizeOfBody(form);
            return;
        }
        // Only multipart forms send files. Others send the file's name.
        const texts = [...form].map(([name, value]) =>
            [name, typeof value === "string" ? value : value.name].map((text) =>
                text.replaceAll(/\r\n|\r|\n/g, "\r\n"),
            ),
        );
        pending = sizeOfBody(new URLSearchParams(texts));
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
