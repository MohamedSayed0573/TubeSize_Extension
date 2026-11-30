import { storage } from "@wxt-dev/storage";

type Migration = {
    name: string;
    run: () => Promise<void>;
};

const migrations: Migration[] = [
    {
        name: "remove-legacy-quality-ids",
        run: () => storage.removeItem("sync:qualityIds"),
    },
];

export async function runMigrations(): Promise<void> {
    for (const migration of migrations) {
        try {
            // eslint-disable-next-line no-await-in-loop -- migrations must execute sequentially in order
            await migration.run();
        } catch (err) {
            console.error(`Migration "${migration.name}" failed`, err);
        }
    }
}
