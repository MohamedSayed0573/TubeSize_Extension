import { afterEach, describe, expect, test } from "bun:test";

import Dashboard from "@pages/dashboard/overview/dashboard";
import ScopePage from "@pages/dashboard/scope/scopePage";
import { Route, Routes } from "react-router";

import { clearDatabaseData } from "@/db";

import { renderApp, screen } from "../render";

const OVERVIEW_MESSAGE = "Your data will show up here as you browse";
const SCOPE_MESSAGE = "No usage data available.";

afterEach(async () => {
    await clearDatabaseData();
});

describe("dashboard with no usage", () => {
    test("the overview says data will show up as the user browses", async () => {
        renderApp(<Dashboard chart="daily" />);

        expect(await screen.findByText(OVERVIEW_MESSAGE)).toBeInTheDocument();
        expect(screen.queryByText(SCOPE_MESSAGE)).not.toBeInTheDocument();
    });

    test("a past day's page says there is no data for it", async () => {
        renderApp(
            <Routes>
                <Route path="/:date" element={<ScopePage />} />
            </Routes>,
            { route: "/2020-01-01" },
        );

        expect(await screen.findByText(SCOPE_MESSAGE)).toBeInTheDocument();
        expect(screen.queryByText(OVERVIEW_MESSAGE)).not.toBeInTheDocument();
    });
});
