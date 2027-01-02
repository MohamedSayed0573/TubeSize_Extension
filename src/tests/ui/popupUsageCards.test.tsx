import { afterEach, beforeEach, expect, test } from "bun:test";

import { PopupViewContainer } from "@pages/popup/popupViewContainer";
import { toOrigin } from "@shared/domain/domain";

import { clearDatabaseData, commitUsageBatch } from "@/db";

import { renderApp, screen } from "../render";

const github = toOrigin("https://github.com")!;
const drive = toOrigin("https://drive.google.com")!;

beforeEach(clearDatabaseData);
afterEach(clearDatabaseData);

test("both usage cards show how much was downloaded and how much was uploaded", async () => {
    await commitUsageBatch({
        origins: { [github]: 5_000_000, [drive]: 3_000_000 },
        uploads: { [drive]: 2_000_000 },
    });
    renderApp(
        <PopupViewContainer tabUrl="https://drive.google.com/drive">{null}</PopupViewContainer>,
    );

    expect(await screen.findByRole("button", { name: /Total Usage Today/ })).toHaveTextContent(
        /8MBDownloaded6 MB Uploaded2 MB$/,
    );
    expect(screen.getByRole("button", { name: /Google Drive Usage/ })).toHaveTextContent(
        /3MBDownloaded1 MB Uploaded2 MB$/,
    );
});
