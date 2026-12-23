import { describe, expect, test } from "bun:test";

import PlatformUsage from "@pages/dashboard/platform/platformUsage";
import { Route, Routes } from "react-router";

import { clearDatabaseData } from "@/db";

import { renderApp, screen } from "../render";

describe("platform usage page title", () => {
    test("formats a date scope for display instead of showing the raw date key", async () => {
        await clearDatabaseData();

        renderApp(
            <Routes>
                <Route path="/platform/:platformId" element={<PlatformUsage />} />
            </Routes>,
            { route: "/platform/youtube?date=2026-03-15" },
        );

        expect(
            await screen.findByText("Total Usage on Mar 15, 2026 on YouTube"),
        ).toBeInTheDocument();
        expect(screen.queryByText(/2026-03-15/)).not.toBeInTheDocument();
    });
});
