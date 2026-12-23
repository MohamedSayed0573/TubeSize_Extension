/**
 * True in `bun run dev` and `bun run build:dev`. Must stay foldable at build time (no function
 * calls), so that release builds drop the code behind it.
 */
export const DEV_TOOLS_ENABLED = import.meta.env.DEV || import.meta.env.WXT_DEV_TOOLS === "true";
