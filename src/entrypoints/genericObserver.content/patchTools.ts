import { watchCancelledFetch } from "./cancelledDownloads";
import type { DownloadSizer } from "./downloadSizes";
import {
    hasPositiveContentLength,
    matchUrlProtocol,
    readBinaryBytes,
    type UsageMeter,
} from "./helpers";
import { patchRequest } from "./requestPatch";
import type { UploadSizer } from "./uploadBody";

/** Helpers the patches call. Passed in because a blob: worker has no access to this module. */
export const PATCH_HELPERS = {
    watchCancelledFetch,
    hasPositiveContentLength,
    matchUrlProtocol,
    patchRequest,
    readBinaryBytes,
};

export type PatchTools = typeof PATCH_HELPERS & {
    meter: UsageMeter;
    downloads: DownloadSizer;
    /** Undefined where background webRequest counts uploads instead. */
    sizeOfBody: UploadSizer | undefined;
};
