import type { readBinaryBytes } from "./helpers";

export interface UploadBodyReader {
    /** Bytes the browser sends for a body whose size is known up front. */
    sizeOf(body: unknown): number;
    /** The body to send in place of `body`, and how much of it has been read so far. */
    measure(body: unknown): [body: unknown, uploadedBytes: () => number];
}

// Serialized into blob: workers via Function.prototype.toString(), so it must
// stay self-contained and reference only its parameters and JS/DOM globals.
export function createUploadBodyReader(
    countSizedUploads: boolean,
    readBin: typeof readBinaryBytes,
): UploadBodyReader {
    /* eslint-disable unicorn/consistent-function-scoping -- must stay self-contained, see above */
    const hasTag = (value: unknown, tag: string) =>
        Object.prototype.toString.call(value) === `[object ${tag}]`;
    const utf8Bytes = (text: string) => new TextEncoder().encode(text).byteLength;
    /* eslint-enable unicorn/consistent-function-scoping */

    // Follows Chromium's multipart encoding: a 40-character boundary line, and CRLF line breaks.
    const multipartBytes = (form: FormData) => {
        const boundary = "-".repeat(40);
        let bytes = utf8Bytes(`${boundary}--\r\n`);
        form.forEach((value, name) => {
            let head = `${boundary}\r\nContent-Disposition: form-data; name="${name}"`;
            if (typeof value !== "string") {
                const type = value.type || "application/octet-stream";
                head += `; filename="${value.name}"\r\nContent-Type: ${type}`;
            }
            bytes += utf8Bytes(`${head}\r\n\r\n\r\n`);
            bytes +=
                typeof value === "string"
                    ? utf8Bytes(value.replaceAll(/\r\n|\r|\n/g, "\r\n"))
                    : value.size;
        });
        return bytes;
    };

    const isFormData = (body: unknown): body is FormData => hasTag(body, "FormData");
    const isStream = (body: unknown): body is ReadableStream<unknown> =>
        hasTag(body, "ReadableStream");

    const sizeOf = (body: unknown) => {
        if (!countSizedUploads || body === null || body === undefined) return 0;
        if (isFormData(body)) return multipartBytes(body);
        // eslint-disable-next-line typescript/no-base-to-string -- browsers send any other body as its string form
        return readBin(body) ?? utf8Bytes(String(body));
    };

    return {
        sizeOf,
        measure(body) {
            if (!isStream(body)) {
                const bytes = sizeOf(body);
                return [body, () => bytes];
            }
            let uploaded = 0;
            try {
                const counted = body.pipeThrough(
                    new TransformStream<unknown, unknown>({
                        transform(chunk, controller) {
                            uploaded += readBin(chunk) ?? 0;
                            controller.enqueue(chunk);
                        },
                    }),
                );
                return [counted, () => uploaded];
            } catch {
                // Already in use, or from a page's own streams polyfill: leave it to the browser.
                return [body, () => 0];
            }
        },
    };
}
