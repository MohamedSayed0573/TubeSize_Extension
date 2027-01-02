import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";

import WelcomePage from "@pages/welcome/welcome";
import type { QueryClient } from "@tanstack/react-query";
import { fakeBrowser } from "@webext-core/fake-browser";

import { setLanguage } from "@/i18n/language";
import { t } from "@/i18n/t";

import { speedUpTimers } from "../fastTimers";
import { act, renderApp, screen, waitFor } from "../render";

let toolbar: { pinned: boolean; open: "popup" | "dashboard" | undefined };
let settingsSpy: ReturnType<typeof stubUserSettings>;
let restore: Array<() => void> = [];

function stubUserSettings() {
    return spyOn(chrome.action, "getUserSettings").mockImplementation(() =>
        Promise.resolve({ isOnToolbar: toolbar.pinned }),
    );
}

function view(pathname: string) {
    return { location: { pathname } } as Window;
}

function stubBrowserDir(dir: "ltr" | "rtl") {
    fakeBrowser.i18n.getMessage = (key) => (key === "@@bidi_dir" ? dir : "");
}

beforeEach(() => {
    toolbar = { pinned: false, open: undefined };
    settingsSpy = stubUserSettings();
    const viewsSpy = spyOn(chrome.extension, "getViews").mockImplementation((props) => {
        if (props?.type === "popup") return toolbar.open === "popup" ? [view("/popup.html")] : [];
        const tabs = [view("/welcome.html")];
        return toolbar.open === "dashboard" ? [...tabs, view("/dashboard.html")] : tabs;
    });
    restore = [() => settingsSpy.mockRestore(), () => viewsSpy.mockRestore()];
});

afterEach(async () => {
    for (const undo of restore) undo();
    await setLanguage("en");
});

// Reads the toolbar now instead of waiting for the page's next poll.
async function settleToolbarRead(queryClient: QueryClient) {
    await act(async () => {
        await queryClient.refetchQueries({}, { cancelRefetch: false });
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
}

const findTitle = (name: string) => screen.findByRole("heading", { name });
const PIN = "Pin TubeSize to your toolbar";
const OPEN = "Now open your dashboard";
const DONE = "You're all set";

describe("welcome steps", () => {
    test("moves from pinning, to opening the dashboard, to all set as the user does each one", async () => {
        speedUpTimers();
        renderApp(<WelcomePage />);
        expect(await findTitle(PIN)).toBeInTheDocument();

        toolbar.pinned = true;
        expect(await findTitle(OPEN)).toBeInTheDocument();
        const [clickIcon, clickDashboard] = screen.getAllByRole("listitem");
        expect(clickIcon).toHaveAttribute("aria-current", "step");
        expect(clickIcon).toHaveTextContent("1Click the TubeSize icon");

        toolbar.open = "popup";
        await waitFor(() => {
            expect(clickDashboard).toHaveAttribute("aria-current", "step");
        });
        expect(clickIcon).toHaveTextContent(/^Click the TubeSize icon/);

        toolbar.open = "dashboard";
        expect(await findTitle(DONE)).toBeInTheDocument();
        expect(screen.queryByText("puzzle piece")).not.toBeInTheDocument();
    });

    test("starts at the dashboard step when TubeSize is already pinned", async () => {
        toolbar.pinned = true;
        renderApp(<WelcomePage />);

        expect(await screen.findByRole("heading")).toHaveTextContent(OPEN);
    });

    test("finishes when the dashboard is opened before pinning, and stays finished once it closes", async () => {
        const { queryClient } = renderApp(<WelcomePage />);
        await findTitle(PIN);

        toolbar.open = "dashboard";
        await settleToolbarRead(queryClient);
        expect(await findTitle(DONE)).toBeInTheDocument();
        expect(screen.getByText("puzzle piece")).toBeInTheDocument();

        toolbar.open = undefined;
        await settleToolbarRead(queryClient);
        expect(screen.getByRole("heading")).toHaveTextContent(DONE);
    });

    test.each([
        { pinned: false, title: PIN, puzzlePieces: 1 },
        { pinned: true, title: OPEN, puzzlePieces: 0 },
    ])(
        "skipping $title goes to all set with $puzzlePieces puzzle piece(s) in the reminder",
        async ({ pinned, title, puzzlePieces }) => {
            toolbar.pinned = pinned;
            const { user } = renderApp(<WelcomePage />);
            await findTitle(title);

            await user.click(screen.getByRole("button", { name: "Skip for now" }));

            expect(await findTitle(DONE)).toBeInTheDocument();
            expect(screen.queryAllByText("puzzle piece")).toHaveLength(puzzlePieces);
        },
    );

    test("a toolbar read that was already running doesn't undo a skip", async () => {
        const { queryClient, user } = renderApp(<WelcomePage />);
        await findTitle(PIN);

        const read = Promise.withResolvers<chrome.action.UserSettings>();
        settingsSpy.mockClear();
        settingsSpy.mockImplementation(() => read.promise);
        void queryClient.refetchQueries({}, { cancelRefetch: false });
        await waitFor(() => {
            expect(settingsSpy).toHaveBeenCalled();
        });
        await user.click(screen.getByRole("button", { name: "Skip for now" }));
        read.resolve({ isOnToolbar: true });
        await settleToolbarRead(queryClient);

        expect(screen.getByRole("heading")).toHaveTextContent(DONE);
    });

    test("shows the pin step, which can be skipped, when the toolbar can't be read", async () => {
        settingsSpy.mockImplementation(() => Promise.reject(new Error("unavailable")));
        const { user } = renderApp(<WelcomePage />);

        expect(await findTitle(PIN)).toBeInTheDocument();
        await user.click(screen.getByRole("button", { name: "Skip for now" }));
        expect(await findTitle(DONE)).toBeInTheDocument();
    });
});

describe("welcome arrow", () => {
    test("points at the browser's toolbar side, whatever language TubeSize is in", async () => {
        stubBrowserDir("ltr");
        await setLanguage("ar");
        const { unmount } = renderApp(<WelcomePage />);
        await findTitle(t("welcome_pin_title"));
        expect(document.documentElement).toHaveAttribute("dir", "rtl");
        expect(screen.getByRole("complementary")).toHaveStyle({ right: "114px" });
        unmount();

        stubBrowserDir("rtl");
        await setLanguage("en");
        renderApp(<WelcomePage />);
        await findTitle(PIN);
        expect(document.documentElement).toHaveAttribute("dir", "ltr");
        expect(screen.getByRole("complementary")).toHaveStyle({ left: "114px" });
    });

    test.each([
        { layout: "shares its row with the window controls", outerHeight: 784, right: "284px" },
        { layout: "is under a tab row", outerHeight: 822, right: "114px" },
    ])("on Windows, points at $right when the toolbar $layout", async ({ outerHeight, right }) => {
        const spies = [
            spyOn(navigator, "userAgent", "get").mockReturnValue(
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/159.0.0.0 Safari/537.36",
            ),
            spyOn(window, "outerHeight", "get").mockReturnValue(outerHeight),
            spyOn(window, "innerHeight", "get").mockReturnValue(719),
        ];
        restore.push(...spies.map((spy) => () => spy.mockRestore()));
        renderApp(<WelcomePage />);
        await findTitle(PIN);

        expect(screen.getByRole("complementary")).toHaveStyle({ right });
    });

    test("points at Edge's buttons in Edge, then at the pinned icon beside the puzzle piece", async () => {
        const userAgentSpy = spyOn(navigator, "userAgent", "get").mockReturnValue(
            "Mozilla/5.0 Chrome/159.0.0.0 Safari/537.36 Edg/159.0.0.0",
        );
        restore.push(() => userAgentSpy.mockRestore());
        const { queryClient } = renderApp(<WelcomePage />);
        await findTitle(PIN);
        expect(screen.getByRole("complementary")).toHaveStyle({ right: "248px" });

        toolbar.pinned = true;
        await settleToolbarRead(queryClient);
        await findTitle(OPEN);
        expect(screen.getByRole("complementary")).toHaveStyle({ right: "284px" });
    });
});
