import type { readBinaryBytes } from "./helpers";

/** Bytes the browser sends for a request body, or 0 for a stream, whose size is not known up front. */
export type UploadSizer = (body: unknown) => number;

// Serialized into blob: workers via Function.prototype.toString(), so it must
// stay self-contained and reference only its parameters and JS/DOM globals.
export function createUploadSizer(readBin: typeof readBinaryBytes): UploadSizer {
    /* eslint-disable unicorn/consistent-function-scoping -- must stay self-contained, see above */
    const hasTag = (value: unknown, tag: string) =>
        Object.prototype.toString.call(value) === `[object ${tag}]`;
    const utf8Bytes = (text: string) => new TextEncoder().encode(text).byteLength;
    const escapeName = (name: string) =>
        name.replaceAll(/\r\n|\r|\n/g, "%0D%0A").replaceAll('"', "%22");
    /* eslint-enable unicorn/consistent-function-scoping */

    // Follows Chromium's multipart encoding: a 40-character boundary line, and CRLF line breaks.
    const multipartBytes = (form: FormData) => {
        const boundary = "-".repeat(40);
        let bytes = utf8Bytes(`${boundary}--\r\n`);
        form.forEach((value, name) => {
            let head = `${boundary}\r\nContent-Disposition: form-data; name="${escapeName(name)}"`;
            if (typeof value !== "string") {
                const type = value.type || "application/octet-stream";
                head += `; filename="${escapeName(value.name)}"\r\nContent-Type: ${type}`;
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

    const sizeOf: UploadSizer = (body) => {
        // Counting a stream means handing the browser a different one, and Firefox then drops data.
        if (body === null || body === undefined || hasTag(body, "ReadableStream")) return 0;
        if (isFormData(body)) return multipartBytes(body);
        // eslint-disable-next-line typescript/no-base-to-string -- browsers send any other body as its string form
        return readBin(body) ?? utf8Bytes(String(body));
    };

    return (body) => {
        try {
            return sizeOf(body);
        } catch {
            // The page must only ever see the browser's own errors.
            return 0;
        }
    };
}
