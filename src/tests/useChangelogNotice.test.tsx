import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";

import useChangelogNotice from "@hooks/useChangelogNotice";
import { onlineManager } from "@tanstack/react-query";
import { fakeBrowser } from "@webext-core/fake-browser";
import { storage } from "@wxt-dev/storage";
import { Component, type ReactNode } from "react";

import { act, renderAppHook, screen, waitFor } from "./render";

class TestErrorBoundary extends Component<{ children: ReactNode }, { hasError: boolean }> {
    override state = { hasError: false };

    static getDerivedStateFromError() {
        return { hasError: true };
    }

    override render() {
        if (this.state.hasError) return <div data-testid="error-boundary">error</div>;
        return this.props.children;
    }
}

function mountHook() {
    return renderAppHook(() => useChangelogNotice(), {
        providers: "query",
        retry: false,
        wrapper: TestErrorBoundary,
    });
}

describe("useChangelogNotice", () => {
    const spies: Array<{ mockRestore: () => void }> = [];

    beforeEach(() => {
        fakeBrowser.runtime.getManifest = () =>
            ({ version: "3.0.4" }) as ReturnType<typeof fakeBrowser.runtime.getManifest>;
    });

    afterEach(() => {
        onlineManager.setOnline(true);
        for (const spy of spies.splice(0)) {
            spy.mockRestore();
        }
    });

    test("seeds current version on first install and stays hidden", async () => {
        expect(await storage.getItem<string>("local:lastSeenVersion")).toBeNull();

        const { result } = mountHook();

        await waitFor(async () => {
            expect(await storage.getItem<string>("local:lastSeenVersion")).toBe("3.0.4");
        });
        expect(result.current.isNewRelease).toBe(false);
        expect(result.current.version).toBe("3.0.4");
    });

    test("stays hidden when lastSeenVersion matches current version", async () => {
        await storage.setItem("local:lastSeenVersion", "3.0.4");

        const { result, queryClient } = mountHook();

        await waitFor(() => {
            expect(queryClient.isFetching()).toBe(0);
        });
        expect(result.current.isNewRelease).toBe(false);
        expect(result.current.version).toBe("3.0.4");
    });

    test("shows notice on upgrade, hides immediately on dismiss, and persists current version", async () => {
        await storage.setItem("local:lastSeenVersion", "3.0.0");

        const { result, queryClient } = mountHook();
        await waitFor(() => {
            expect(result.current.isNewRelease).toBe(true);
        });

        const realSet = fakeBrowser.storage.local.set.bind(fakeBrowser.storage.local);
        let releaseWrite: (() => void) | undefined;
        const writeGate = new Promise<void>((resolve) => {
            releaseWrite = resolve;
        });

        spies.push(
            spyOn(fakeBrowser.storage.local, "set").mockImplementation((items) =>
                writeGate.then(() => realSet(items)),
            ),
        );

        act(() => {
            result.current.dismiss();
        });

        // Optimistically hidden before storage write resolves
        await waitFor(() => {
            expect(result.current.isNewRelease).toBe(false);
        });
        expect(await storage.getItem<string>("local:lastSeenVersion")).toBe("3.0.0");

        releaseWrite?.();
        await waitFor(async () => {
            expect(queryClient.isMutating()).toBe(0);
            expect(await storage.getItem<string>("local:lastSeenVersion")).toBe("3.0.4");
        });
        expect(result.current.isNewRelease).toBe(false);
    });

    test("logs storage read errors without triggering an error boundary", async () => {
        const consoleErrorSpy = spyOn(console, "error").mockImplementation(() => {});
        spies.push(consoleErrorSpy);
        spies.push(
            spyOn(fakeBrowser.storage.local, "get").mockImplementation(() =>
                Promise.reject(new Error("storage read failed")),
            ),
        );

        const { result } = mountHook();

        await waitFor(() => {
            expect(consoleErrorSpy.mock.calls.length).toBeGreaterThan(0);
        });
        expect(screen.queryByTestId("error-boundary")).not.toBeInTheDocument();
        expect(result.current.isNewRelease).toBe(false);
    });

    test("hides notice and logs storage write errors on dismiss without triggering an error boundary", async () => {
        await storage.setItem("local:lastSeenVersion", "3.0.0");
        const consoleErrorSpy = spyOn(console, "error").mockImplementation(() => {});
        spies.push(consoleErrorSpy);

        const { result } = mountHook();
        await waitFor(() => {
            expect(result.current.isNewRelease).toBe(true);
        });

        spies.push(
            spyOn(fakeBrowser.storage.local, "set").mockImplementation(() =>
                Promise.reject(new Error("storage write failed")),
            ),
        );

        act(() => {
            result.current.dismiss();
        });

        await waitFor(() => {
            expect(consoleErrorSpy.mock.calls.length).toBeGreaterThan(0);
        });
        expect(screen.queryByTestId("error-boundary")).not.toBeInTheDocument();
        expect(result.current.isNewRelease).toBe(false);
    });

    test("reads and persists dismissal in local storage while offline", async () => {
        await storage.setItem("local:lastSeenVersion", "3.0.0");
        onlineManager.setOnline(false);

        const { result, queryClient } = mountHook();
        await waitFor(() => {
            expect(result.current.isNewRelease).toBe(true);
        });

        act(() => {
            result.current.dismiss();
        });

        await waitFor(async () => {
            expect(queryClient.isMutating()).toBe(0);
            expect(await storage.getItem<string>("local:lastSeenVersion")).toBe("3.0.4");
        });
        expect(result.current.isNewRelease).toBe(false);
    });
});
