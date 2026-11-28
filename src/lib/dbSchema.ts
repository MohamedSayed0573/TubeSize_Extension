export const DB_NAME = "TubeSize";
export const DB_SCHEMA_VERSION = 2;
export const DB_IDB_VERSION = DB_SCHEMA_VERSION * 10;

export const DB_STORES = {
    siteUsage: "day",
    watchHistory: "day",
    videoMetaData: "videoKey",
    downloadCheckpoints: "id",
} as const;

export type DbStoreName = keyof typeof DB_STORES;

export const DB_STORE_NAMES: ReadonlyArray<DbStoreName> = Object.keys(DB_STORES).filter(
    (key): key is DbStoreName => key in DB_STORES,
);
