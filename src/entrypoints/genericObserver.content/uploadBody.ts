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
    const toCrlf = (text: string) => text.replaceAll(/\r\n|\r|\n/g, "\r\n");
    // Every escaped character takes three bytes: %0D, %0A or %22.
    const quotedBytes = (text: string) => utf8Bytes(text.replaceAll(/[\r\n"]/g, "%00"));
    // A file from a chosen folder is sent with its path, unless the page gave it another name.
    const fileName = ({ name, webkitRelativePath: path }: File) =>
        path?.endsWith(`/${name}`) ? path : name;
    /* eslint-enable unicorn/consistent-function-scoping */

    // Follows Chromium's multipart encoding: a 40-character boundary line, and CRLF line breaks.
    const multipartBytes = (form: FormData) => {
        const boundary = "-".repeat(40);
        let bytes = utf8Bytes(`${boundary}--\r\n`);
        form.forEach((value, name) => {
            bytes += quotedBytes(toCrlf(name));
            bytes += utf8Bytes(
                `${boundary}\r\nContent-Disposition: form-data; name=""\r\n\r\n\r\n`,
            );
            if (typeof value === "string") {
                bytes += utf8Bytes(toCrlf(value));
                return;
            }
            const type = value.type || "application/octet-stream";
            bytes += quotedBytes(fileName(value)) + value.size;
            bytes += utf8Bytes(`; filename=""\r\nContent-Type: ${type}`);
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
