import { storage } from "@wxt-dev/storage";

type ReleaseTag = `extension-v${number}.${number}.${number}`;

type Migration = {
    name: string;
    /** Shipped `extension-v*` release tag that persisted the legacy state being migrated. */
    fromRelease: ReleaseTag;
    run: () => Promise<void>;
};

export const MIGRATIONS: readonly Migration[] = [
    {
        name: "remove-legacy-quality-ids",
        fromRelease: "extension-v3.0.2",
        run: () => storage.removeItem("sync:qualityIds"),
    },
];

export async function runMigrations(): Promise<void> {
    for (const migration of MIGRATIONS) {
        try {
            // eslint-disable-next-line no-await-in-loop -- migrations must execute sequentially in order
            await migration.run();
        } catch (err) {
            console.error(`Migration "${migration.name}" failed`, err);
        }
    }
}
