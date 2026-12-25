import { describe, expect, test } from "bun:test";
import vm from "node:vm";

import {
    BrowserRequest,
    FakeWorker,
    FakeXMLHttpRequest,
    emitMessage,
    flushAsync,
    setupPageUsageObserverHarness,
    toRequestUrl,
} from "./helpers";

const { setupHarness } = setupPageUsageObserverHarness();

const UPLOAD_URL = "https://example.com/upload";

/** Reads the request body the way the network would, and answers without a body to count. */
async function acceptUpload(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    if (init?.body) await new Response(init.body).arrayBuffer();
    else if (input instanceof Request) await input.arrayBuffer();
    return new Response(null, { status: 204 });
}

function setupUploadHarness(options?: { countSizedUploads?: boolean }) {
    const harness = setupHarness(async (input, init) => {
        if (toRequestUrl(input).endsWith("/fail")) throw new TypeError("Failed to fetch");
        return await acceptUpload(input, init);
    }, options);
    harness.observer.install();
    const takeBytes = () => {
        harness.observer.flush();
        return harness.posted.splice(0).reduce((sum, bytes) => sum + bytes, 0);
    };
    return { ...harness, takeBytes };
}

function streamOf(...sizes: number[]) {
    return new ReadableStream<Uint8Array>({
        start(controller) {
            for (const size of sizes) controller.enqueue(new Uint8Array(size));
            controller.close();
        },
    });
}

function streamInit(...sizes: number[]) {
    return { method: "POST", body: streamOf(...sizes), duplex: "half" };
}

function postRequest(body: BodyInit) {
    return new Request(UPLOAD_URL, { method: "POST", body });
}

function sendXhr(
    method: string,
    body: unknown,
    options: { url?: string; responseURL?: string } = {},
) {
    const xhr = new FakeXMLHttpRequest();
    xhr.open(method, options.url ?? UPLOAD_URL);
    if (options.responseURL !== undefined) xhr.responseURL = options.responseURL;
    xhr.send(body);
    xhr.emitProgress(0, "loadend");
}

function submitForm(
    navigation: EventTarget,
    entries: Array<[string, string | File]> | null,
    url = "https://example.com/submit",
) {
    let formData: FormData | null = null;
    if (entries) {
        formData = new FormData();
        for (const [name, value] of entries) formData.append(name, value);
    }
    navigation.dispatchEvent(
        Object.assign(new Event("navigate"), { formData, destination: { url } }),
    );
}

describe("fetch uploads", () => {
    test("counts every kind of sized body once the server has answered", async () => {
        const { takeBytes } = setupUploadHarness();
        const cases: Array<[BodyInit | null | undefined, number]> = [
            ["café", 5],
            [new Uint8Array(new ArrayBuffer(20), 4, 9), 9],
            [new ArrayBuffer(64), 64],
            [new Blob(["1234567"]), 7],
            [new URLSearchParams({ q: "é b" }), "q=%C3%A9+b".length],
            ["", 0],
            [null, 0],
            [undefined, 0],
        ];
        for (const [body, expectedBytes] of cases) {
            const response = globalThis.fetch(UPLOAD_URL, { method: "POST", body });
            expect(takeBytes()).toBe(0);
            await response;
            expect(takeBytes()).toBe(expectedBytes);
        }
    });

    test("measures FormData with the multipart framing Chromium adds", async () => {
        const { takeBytes } = setupUploadHarness();
        const boundary = "----WebKitFormBoundaryAdrZLA8itSjEzfOT";
        const form = new FormData();
        form.append("note", "line one\nline two");
        form.append("file", new File([new Uint8Array(400)], "photo.png", { type: "image/png" }));
        form.append("raw", new File(["x"], "blob"));
        const framing = [
            `--${boundary}`,
            'Content-Disposition: form-data; name="note"',
            "",
            "line one",
            "line two",
            `--${boundary}`,
            'Content-Disposition: form-data; name="file"; filename="photo.png"',
            "Content-Type: image/png",
            "",
            "",
            `--${boundary}`,
            'Content-Disposition: form-data; name="raw"; filename="blob"',
            "Content-Type: application/octet-stream",
            "",
            "x",
            `--${boundary}--`,
            "",
        ].join("\r\n");

        await globalThis.fetch(UPLOAD_URL, { method: "POST", body: form });
        expect(takeBytes()).toBe(framing.length + 400);
    });

    test("does not count failed uploads or uploads to non-network URLs", async () => {
        const { takeBytes } = setupUploadHarness();
        const init = { method: "POST", body: "12345" };

        await expect(globalThis.fetch("https://example.com/fail", init)).rejects.toThrow(
            "Failed to fetch",
        );
        await globalThis.fetch("blob:https://example.com/1", init);
        await globalThis.fetch("chrome-extension://abcdef/api", init);
        await flushAsync();
        expect(takeBytes()).toBe(0);
    });

    test("counts keepalive uploads right away, because the page may be gone before the response", async () => {
        const { takeBytes } = setupUploadHarness();

        const fromInit = globalThis.fetch(UPLOAD_URL, {
            method: "POST",
            body: "12345",
            keepalive: true,
        });
        expect(takeBytes()).toBe(5);
        await fromInit;
        expect(takeBytes()).toBe(0);

        const request = new Request(UPLOAD_URL, { method: "POST", body: "123" });
        Object.defineProperty(request, "keepalive", { value: true });
        const fromRequest = globalThis.fetch(request);
        expect(takeBytes()).toBe(3);
        await fromRequest;
        expect(takeBytes()).toBe(0);
    });

    test("counts a Request body when it is fetched, through copies and clones, and not when it is only read", async () => {
        const { takeBytes } = setupUploadHarness();
        await postRequest("only read locally").text();
        expect(takeBytes()).toBe(0);

        await globalThis.fetch(postRequest("1234"));
        expect(takeBytes()).toBe(4);
        await globalThis.fetch(postRequest("12345").clone());
        expect(takeBytes()).toBe(5);
        await globalThis.fetch(new Request(postRequest("123456"), { headers: { "x-retry": "1" } }));
        expect(takeBytes()).toBe(6);
        await globalThis.fetch(postRequest("replaced by init"), {
            method: "POST",
            body: "1234567",
        });
        expect(takeBytes()).toBe(7);
    });

    test("counts streamed bodies as they are read, and keeps them intact", async () => {
        const received: number[] = [];
        const harness = setupHarness(async (input, init) => {
            const source = input instanceof Request ? input : new Response(init?.body);
            received.push((await source.arrayBuffer()).byteLength);
            return new Response(null, { status: 204 });
        });
        harness.observer.install();

        await globalThis.fetch(UPLOAD_URL, streamInit(1_000, 500));
        await globalThis.fetch(new Request(UPLOAD_URL, streamInit(700)));
        harness.observer.flush();

        expect(received).toEqual([1_500, 700]);
        expect(harness.posted).toEqual([2_200]);
    });

    test("leaves a stream that is already in use for the browser to reject", async () => {
        const { takeBytes } = setupUploadHarness();
        const init = streamInit(100);
        (init.body as ReadableStream).getReader();
        await expect(globalThis.fetch(UPLOAD_URL, init)).rejects.toThrow();
        await flushAsync();
        expect(takeBytes()).toBe(0);
    });

    test("passes the page's own init through, and reads a `duplex` getter only if the browser does", async () => {
        const inits: Array<RequestInit | undefined> = [];
        const harness = setupHarness(async (_input, init) => {
            inits.push(init);
            return new Response(null, { status: 204 });
        });
        harness.observer.install();

        const sized: RequestInit = { method: "POST", body: "12345" };
        await globalThis.fetch(UPLOAD_URL, sized);
        expect(inits[0]).toBe(sized);

        let duplexReads = 0;
        await globalThis.fetch(UPLOAD_URL, {
            method: "POST",
            body: streamOf(1),
            get duplex() {
                duplexReads += 1;
                return "half";
            },
        } as RequestInit);
        expect(duplexReads).toBe(0);
        expect(inits[1]?.method).toBe("POST");
        expect((inits[1] as { duplex?: string }).duplex).toBe("half");
    });
});

describe("XMLHttpRequest uploads", () => {
    test("counts the sent body when the request finishes", () => {
        const { takeBytes } = setupUploadHarness();
        sendXhr("POST", "café");
        expect(takeBytes()).toBe(5);
        sendXhr("put", new Blob(["1234567"]));
        expect(takeBytes()).toBe(7);
        sendXhr("POST", undefined);
        sendXhr("POST", null);
        expect(takeBytes()).toBe(0);
    });

    test("ignores bodies that never leave the browser", () => {
        const { takeBytes } = setupUploadHarness();
        sendXhr("GET", "dropped by the browser");
        sendXhr("head", "dropped by the browser");
        sendXhr("POST", "failed or aborted", { responseURL: "" });
        sendXhr("POST", "local", { url: "blob:https://example.com/1" });
        expect(takeBytes()).toBe(0);
    });
});

describe("beacons", () => {
    test("counts queued beacons only, and returns what the browser returned", () => {
        const { takeBytes, baseSendBeacon } = setupUploadHarness();
        expect(navigator.sendBeacon("/collect", "12345")).toBe(true);
        expect(navigator.sendBeacon("/collect")).toBe(true);
        expect(takeBytes()).toBe(5);

        baseSendBeacon.mockReturnValue(false);
        expect(navigator.sendBeacon("/collect", "over the size limit")).toBe(false);
        expect(takeBytes()).toBe(0);
        expect(baseSendBeacon.mock.calls[0]).toEqual(["/collect", "12345"]);
    });

    test("relays a beacon that the page sends from its own visibilitychange handler", () => {
        const harness = setupUploadHarness();
        document.addEventListener(
            "visibilitychange",
            () => navigator.sendBeacon("/collect", "1234567"),
            { once: true },
        );
        harness.triggerVisibilityChange("hidden");
        expect(harness.posted).toEqual([7]);
    });
});

describe("form uploads", () => {
    test("counts a POST form when the page is replaced", () => {
        const harness = setupUploadHarness();
        submitForm(harness.navigation, [["note", "a\nb"]]);
        expect(harness.takeBytes()).toBe(0);
        harness.triggerPageHide();
        harness.triggerPageHide();
        expect(harness.posted).toEqual(["note=a%0D%0Ab".length]);
    });

    test("counts chosen files", () => {
        const harness = setupUploadHarness();
        submitForm(harness.navigation, [["file", new File([new Uint8Array(5_000)], "a.bin")]]);
        harness.triggerPageHide();
        expect(harness.posted[0]).toBeGreaterThan(5_000);
        expect(harness.posted[0]).toBeLessThan(5_300);
    });

    test("ignores forms the page handled itself, cancelled forms, and other navigations", () => {
        const harness = setupUploadHarness();
        const entries: Array<[string, string]> = [["note", "hello"]];

        submitForm(harness.navigation, entries);
        harness.navigation.dispatchEvent(new Event("navigatesuccess"));
        harness.triggerPageHide();

        submitForm(harness.navigation, entries);
        harness.navigation.dispatchEvent(new Event("navigateerror"));
        harness.triggerPageHide();

        submitForm(harness.navigation, entries);
        submitForm(harness.navigation, null);
        harness.triggerPageHide();

        submitForm(harness.navigation, entries, "mailto:someone@example.com");
        harness.triggerPageHide();

        expect(harness.posted).toEqual([]);
    });
});

test("counts uploads made inside blob: workers", async () => {
    const harness = setupUploadHarness();
    const blobUrl = "blob:https://example.com/upload-worker";
    FakeXMLHttpRequest.sources.set(blobUrl, { status: 200, responseText: "1;" });
    const worker = new globalThis.Worker(blobUrl) as unknown as FakeWorker;
    const wrappedUrl = FakeWorker.constructed[0]?.url as string;

    const fakeSelf = {
        location: { href: wrappedUrl },
        postMessage: (message: unknown) => emitMessage(worker, message),
        fetch: acceptUpload as unknown as typeof fetch,
        Request: BrowserRequest,
    };
    vm.runInNewContext(await harness.createdBlobs.get(wrappedUrl)!.text(), {
        self: fakeSelf,
        URL,
        TextEncoder,
        TransformStream,
        Blob,
    });

    await fakeSelf.fetch(UPLOAD_URL, { method: "POST", body: "café" });
    expect(harness.takeBytes()).toBe(5);
    await fakeSelf.fetch(new fakeSelf.Request(UPLOAD_URL, { method: "POST", body: "123" }));
    expect(harness.takeBytes()).toBe(3);
    await fakeSelf.fetch(UPLOAD_URL, streamInit(1_000));
    expect(harness.takeBytes()).toBe(1_000);
});

test("leaves uploads with a Content-Length to the background when told to, but still counts streams", async () => {
    const harness = setupUploadHarness({ countSizedUploads: false });
    await globalThis.fetch(UPLOAD_URL, { method: "POST", body: "12345" });
    await globalThis.fetch(new Request(UPLOAD_URL, { method: "POST", body: "12345" }));
    sendXhr("POST", "12345");
    navigator.sendBeacon("/collect", "12345");
    submitForm(harness.navigation, [["note", "hello"]]);
    harness.triggerPageHide();
    expect(harness.posted).toEqual([]);

    await globalThis.fetch(UPLOAD_URL, streamInit(1_000, 500));
    expect(harness.takeBytes()).toBe(1_500);
});
