import { describe, expect, test } from "bun:test";
import vm from "node:vm";

import {
    BrowserRequest,
    FakeWorker,
    FakeXMLHttpRequest,
    emitMessage,
    flushAsync,
    readProp,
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

function setupUploadHarness(options?: { countUploads?: boolean }) {
    const harness = setupHarness(async (input, init) => {
        if (toRequestUrl(input).endsWith("/fail")) throw new TypeError("Failed to fetch");
        return await acceptUpload(input, init);
    }, options);
    harness.observer.install();
    const takeBytes = () => {
        harness.observer.flush();
        return harness.uploaded.splice(0).reduce((sum, bytes) => sum + bytes, 0);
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

function postRequest(body: BodyInit) {
    return new Request(UPLOAD_URL, { method: "POST", body });
}

function keepaliveRequest(body: BodyInit) {
    return Object.defineProperty(postRequest(body), "keepalive", { value: true });
}

function postInitThrowingOn(key: string) {
    return Object.defineProperty({ method: "POST" }, key, {
        get() {
            throw new Error("from the page");
        },
    });
}

/** Browsers only convert it to a string, and never read `url`. */
function urlWithThrowingGetter() {
    return {
        toString: () => UPLOAD_URL,
        get url() {
            throw new Error("from the page");
        },
    } as unknown as string;
}

function sendXhr(
    method: string,
    body: unknown,
    options: { url?: string; responseURL?: string } = {},
) {
    const xhr = new FakeXMLHttpRequest();
    xhr.open(method, options.url ?? UPLOAD_URL);
    xhr.send(body);
    xhr.finish(options.responseURL);
}

function submitForm(
    navigation: EventTarget,
    entries: Array<[string, string | File]> | null,
    { url = "https://example.com/submit", source }: { url?: string; source?: HTMLElement } = {},
) {
    let formData: FormData | null = null;
    if (entries) {
        formData = new FormData();
        for (const [name, value] of entries) formData.append(name, value);
    }
    navigation.dispatchEvent(
        Object.assign(new Event("navigate"), {
            formData,
            destination: { url },
            sourceElement: source,
        }),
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
        form.append('a "b"\nc', new File(["x"], "d\ne"));
        for (const name of ["a.txt", "renamed.txt"]) {
            const chosen = new File(["x"], name);
            Object.defineProperty(chosen, "webkitRelativePath", { value: "folder/a.txt" });
            form.append("dir", chosen);
        }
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
            'Content-Disposition: form-data; name="a %22b%22%0D%0Ac"; filename="d%0Ae"',
            "Content-Type: application/octet-stream",
            "",
            "x",
            `--${boundary}`,
            'Content-Disposition: form-data; name="dir"; filename="folder/a.txt"',
            "Content-Type: application/octet-stream",
            "",
            "x",
            `--${boundary}`,
            'Content-Disposition: form-data; name="dir"; filename="renamed.txt"',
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

    test("never shows the page an error of its own", async () => {
        const harness = setupHarness(async (_input, init) => {
            if (init && "readOnce" in init) void init.body;
            return new Response(null, { status: 204 });
        });
        harness.observer.install();
        let reads = 0;
        const readOnce = {
            method: "POST",
            readOnce: true,
            get body() {
                reads += 1;
                if (reads > 1) throw new Error("from the page");
                return "12345";
            },
        };
        const calls = [
            [null],
            [UPLOAD_URL, postInitThrowingOn("body")],
            [UPLOAD_URL, postInitThrowingOn("keepalive")],
            [UPLOAD_URL, readOnce],
            [urlWithThrowingGetter(), { method: "POST", body: "12345" }],
            [urlWithThrowingGetter(), { method: "POST", body: "12345", keepalive: true }],
        ];
        for (const args of calls) {
            const response = await globalThis.fetch(...(args as Parameters<typeof fetch>));
            expect(response.status).toBe(204);
        }
        harness.observer.flush();
        expect(harness.uploaded).toEqual([]);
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

        const fromRequest = globalThis.fetch(keepaliveRequest("123"));
        expect(takeBytes()).toBe(3);
        await fromRequest;
        expect(takeBytes()).toBe(0);

        const tooLarge = { method: "POST", body: "x".repeat(65_537), keepalive: true };
        await expect(globalThis.fetch("https://example.com/fail", tooLarge)).rejects.toThrow();
        expect(takeBytes()).toBe(0);

        const overridden = globalThis.fetch(keepaliveRequest("123"), { keepalive: false });
        expect(takeBytes()).toBe(0);
        await overridden;
        expect(takeBytes()).toBe(3);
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

    test("takes the size from a Request passed as init, as when its URL is changed", async () => {
        const { takeBytes } = setupUploadHarness();
        await globalThis.fetch("https://example.com/other", postRequest("1234"));
        expect(takeBytes()).toBe(4);
        await globalThis.fetch(new Request("https://example.com/other", postRequest("12345")));
        expect(takeBytes()).toBe(5);
    });

    test("hands the browser exactly what the page passed, and leaves streams uncounted", async () => {
        const calls: unknown[][] = [];
        const harness = setupHarness(async (...args) => {
            calls.push(args);
            return new Response(null, { status: 204 });
        });
        harness.observer.install();

        const body = streamOf(1_000);
        let duplexReads = 0;
        const streamed = {
            method: "POST",
            body,
            // Libraries detect streaming support by checking whether the browser reads this.
            get duplex() {
                duplexReads += 1;
                return "half";
            },
        };
        const request = postRequest("12345");
        for (const args of [[UPLOAD_URL, streamed], [UPLOAD_URL, request], [request]]) {
            await globalThis.fetch(...(args as Parameters<typeof fetch>));
            const received = calls.pop() ?? [];
            expect(received).toHaveLength(args.length);
            for (const [index, arg] of args.entries()) expect(received[index]).toBe(arg);
        }
        expect(body.locked).toBe(false);
        expect(duplexReads).toBe(0);
        expect(request.constructor).toBe(Request);
        harness.observer.flush();
        expect(harness.uploaded).toEqual([10]);
    });
});

test("counts uploads to an empty URL, which means the page's own address", async () => {
    const harness = setupHarness(async () => {
        const response = new Response(null, { status: 204 });
        return Object.defineProperty(response, "url", { value: "https://example.com/page" });
    });
    harness.observer.install();
    await globalThis.fetch("", { method: "POST", body: "1234567", keepalive: true });
    harness.observer.flush();
    expect(navigator.sendBeacon("", "12345")).toBe(true);
    harness.observer.flush();
    expect(harness.uploaded).toEqual([7, 5]);
});

describe("XMLHttpRequest uploads", () => {
    test("counts the sent body once the server has answered", () => {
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
        // eslint-disable-next-line unicorn/new-for-builtins, no-new-wrappers -- browsers convert it to "GET"
        sendXhr(new String("GET") as string, "dropped by the browser");
        sendXhr("POST", "failed or aborted", { responseURL: "" });
        sendXhr("POST", "local", { url: "blob:https://example.com/1" });
        expect(takeBytes()).toBe(0);
    });

    test("counts every upload when one request object is reused, and drops a failed one", () => {
        const { takeBytes } = setupUploadHarness();
        const xhr = new FakeXMLHttpRequest();
        const send = (body: string) => {
            xhr.open("POST", UPLOAD_URL);
            xhr.send(body);
        };
        xhr.addEventListener("load", () => send("1234567"), { once: true });
        send("12345");
        xhr.finish();
        expect(takeBytes()).toBe(5);
        xhr.finish();
        expect(takeBytes()).toBe(7);

        send("failed");
        xhr.finish("");
        send("123");
        xhr.finish();
        expect(takeBytes()).toBe(3);
    });

    test("counts an upload while it is being sent, and only the rest once answered", () => {
        const { takeBytes } = setupUploadHarness();
        const xhr = new FakeXMLHttpRequest();
        xhr.open("POST", UPLOAD_URL);
        xhr.send("1234567890");
        xhr.progressUpload(4);
        expect(takeBytes()).toBe(4);
        // A redirect sends the body again, which counts once.
        xhr.progressUpload(2);
        xhr.progressUpload(7);
        expect(takeBytes()).toBe(3);
        xhr.finish();
        xhr.progressUpload(10);
        expect(takeBytes()).toBe(3);
    });

    test("keeps what a cancelled upload sent, and starts again when the request is reused", () => {
        const { takeBytes } = setupUploadHarness();
        const xhr = new FakeXMLHttpRequest();
        xhr.open("POST", UPLOAD_URL);
        xhr.send("1234567890");
        xhr.progressUpload(6);
        // Opening again cancels without a `loadend` event.
        xhr.open("POST", UPLOAD_URL);
        xhr.send("12345");
        xhr.progressUpload(3);
        xhr.finish("");
        expect(takeBytes()).toBe(9);
    });

    test("listens for upload progress only after sending, so the browser adds no preflight", () => {
        setupUploadHarness();
        const xhr = new FakeXMLHttpRequest();
        const order: string[] = [];
        const addListener = xhr.upload.addEventListener.bind(xhr.upload);
        xhr.upload.addEventListener = (...args: Parameters<typeof addListener>) => {
            order.push("listen");
            addListener(...args);
        };
        xhr.open("POST", UPLOAD_URL);
        xhr.onSend = () => order.push("send");
        xhr.send("12345");
        expect(order).toEqual(["send", "listen"]);
    });

    test.each(["readystatechange", "load", "loadend"])(
        "stops listening before a request is sent again from its own %s handler",
        (eventName) => {
            const { takeBytes } = setupUploadHarness();
            const xhr = new FakeXMLHttpRequest();
            let listeners = 0;
            const addListener = xhr.upload.addEventListener.bind(xhr.upload);
            const removeListener = xhr.upload.removeEventListener.bind(xhr.upload);
            xhr.upload.addEventListener = (...args: Parameters<typeof addListener>) => {
                listeners += 1;
                addListener(...args);
            };
            xhr.upload.removeEventListener = (...args: Parameters<typeof removeListener>) => {
                listeners -= 1;
                removeListener(...args);
            };
            const listenersAtSend: number[] = [];
            xhr.onSend = () => listenersAtSend.push(listeners);
            let calls = 0;
            const sendAgain = () => {
                // The first two changes are for opening the request and for its headers.
                calls += 1;
                if (eventName === "readystatechange" && calls < 3) return;
                xhr.removeEventListener(eventName, sendAgain);
                xhr.open("POST", UPLOAD_URL);
                xhr.send("123");
            };
            xhr.addEventListener(eventName, sendAgain);

            xhr.open("POST", UPLOAD_URL);
            xhr.send("12345");
            xhr.finish();
            xhr.finish();
            expect(listenersAtSend).toEqual([0, 0]);
            expect(takeBytes()).toBe(8);
        },
    );

    test("keeps the size of an upload on its way when the browser refuses a second send", () => {
        const { takeBytes } = setupUploadHarness();
        const xhr = new FakeXMLHttpRequest();
        xhr.open("POST", UPLOAD_URL);
        xhr.send("12345");
        xhr.sendError = new Error("InvalidStateError");
        expect(() => xhr.send("1234567")).toThrow("InvalidStateError");
        xhr.finish();
        expect(takeBytes()).toBe(5);
    });

    test("counts a body sent as soon as a reused request opens, and drops one if opening fails", () => {
        const { takeBytes } = setupUploadHarness();
        const xhr = new FakeXMLHttpRequest();
        xhr.open("GET", UPLOAD_URL);
        xhr.addEventListener("readystatechange", () => xhr.send("12345"), { once: true });
        xhr.open("POST", UPLOAD_URL);
        xhr.finish();
        expect(takeBytes()).toBe(5);

        xhr.open("GET", UPLOAD_URL);
        expect(() => xhr.open("POST", "https://")).toThrow();
        xhr.send("dropped by the browser");
        xhr.finish();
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

    test("returns what the browser returned even when the body cannot be measured", () => {
        const { takeBytes } = setupUploadHarness();
        const form = new FormData();
        form.forEach = () => {
            throw new Error("from the page");
        };
        expect(navigator.sendBeacon("/collect", form)).toBe(true);
        expect(takeBytes()).toBe(0);
        expect(navigator.sendBeacon(urlWithThrowingGetter(), "12345")).toBe(true);
        expect(takeBytes()).toBe(5);
    });

    test("relays a beacon that the page sends from a pagehide handler added later", () => {
        const harness = setupUploadHarness();
        window.addEventListener("pagehide", () => navigator.sendBeacon("/collect", "1234567"), {
            once: true,
        });
        harness.triggerPageHide();
        expect(harness.uploaded).toEqual([7]);
    });

    test("relays a beacon that the page sends from its own visibilitychange handler", () => {
        const harness = setupUploadHarness();
        document.addEventListener(
            "visibilitychange",
            () => navigator.sendBeacon("/collect", "1234567"),
            { once: true },
        );
        harness.triggerVisibilityChange("hidden");
        expect(harness.uploaded).toEqual([7]);
    });
});

describe("form uploads", () => {
    test("counts a POST form when the page is replaced", () => {
        const harness = setupUploadHarness();
        submitForm(harness.navigation, [["my\nnote", "a\nb"]]);
        expect(harness.takeBytes()).toBe(0);
        harness.triggerPageHide();
        harness.triggerPageHide();
        expect(harness.uploaded).toEqual(["my%0D%0Anote=a%0D%0Ab".length]);
    });

    test("counts chosen files", () => {
        const harness = setupUploadHarness();
        submitForm(harness.navigation, [["file", new File([new Uint8Array(5_000)], "a.bin")]]);
        harness.triggerPageHide();
        expect(harness.uploaded[0]).toBeGreaterThan(5_000);
        expect(harness.uploaded[0]).toBeLessThan(5_300);
    });

    test("counts only the name of a chosen file when the form is not multipart", () => {
        const harness = setupUploadHarness();
        const form = document.createElement("form");
        const button = document.createElement("button");
        form.append(button);
        const entries: Array<[string, File]> = [
            ["file", new File([new Uint8Array(5_000)], "a.bin")],
        ];
        for (const source of [form, button]) {
            submitForm(harness.navigation, entries, { source });
            harness.triggerPageHide();
            expect(harness.uploaded.splice(0)).toEqual(["file=a.bin".length]);
        }

        button.setAttribute("formenctype", "multipart/form-data");
        submitForm(harness.navigation, entries, { source: button });
        harness.triggerPageHide();
        expect(harness.uploaded[0]).toBeGreaterThan(5_000);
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

        submitForm(harness.navigation, entries, { url: "mailto:someone@example.com" });
        harness.triggerPageHide();

        expect(harness.uploaded).toEqual([]);
    });
});

test("counts uploads made inside blob: workers", async () => {
    // A worker has its own XMLHttpRequest, which the page's patches do not reach.
    class WorkerXMLHttpRequest extends FakeXMLHttpRequest {}
    Object.assign(WorkerXMLHttpRequest.prototype, {
        open: readProp(FakeXMLHttpRequest.prototype, "open"),
        send: readProp(FakeXMLHttpRequest.prototype, "send"),
    });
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
        XMLHttpRequest: WorkerXMLHttpRequest,
    };
    vm.runInNewContext(await harness.createdBlobs.get(wrappedUrl)!.text(), {
        self: fakeSelf,
        location: { origin: "https://example.com" },
        performance,
        setTimeout,
        clearTimeout,
        URL,
        TextEncoder,
        Blob,
    });

    await fakeSelf.fetch(UPLOAD_URL, { method: "POST", body: "café" });
    expect(harness.takeBytes()).toBe(5);
    await fakeSelf.fetch(new fakeSelf.Request(UPLOAD_URL, { method: "POST", body: "123" }));
    expect(harness.takeBytes()).toBe(3);
    const xhr = new fakeSelf.XMLHttpRequest();
    xhr.open("POST", UPLOAD_URL);
    xhr.send("1234567");
    xhr.finish();
    expect(harness.takeBytes()).toBe(7);
});

test("leaves uploads alone when the background counts them", async () => {
    const harness = setupUploadHarness({ countUploads: false });
    expect(Request).toBe(BrowserRequest);
    await globalThis.fetch(UPLOAD_URL, { method: "POST", body: "12345" });
    await globalThis.fetch(new Request(UPLOAD_URL, { method: "POST", body: "12345" }));
    sendXhr("POST", "12345");
    navigator.sendBeacon("/collect", "12345");
    submitForm(harness.navigation, [["note", "hello"]]);
    harness.triggerPageHide();
    expect(harness.uploaded).toEqual([]);
});
