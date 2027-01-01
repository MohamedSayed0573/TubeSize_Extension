import { GlobalRegistrator } from "@happy-dom/global-registrator";

export const DEFAULT_TEST_URL = "https://www.youtube.com/watch?v=I82j7AzMU80";

// happy-dom's Response reads bodies through its own public getter. Tests that depend on how a
// browser splits, locks and cancels a body need the real one.
export const NativeResponse = globalThis.Response;

GlobalRegistrator.register({ url: DEFAULT_TEST_URL });
