import { readFileSync } from "node:fs";
import { resolve } from "node:path";

interface PackageJson {
    packageManager?: string;
}

const pkgPath = resolve(import.meta.dir, "..", "package.json");
const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as PackageJson;
const expected = pkg.packageManager?.startsWith("bun@") ? pkg.packageManager.slice(4) : null;

if (expected && Bun.semver.order(Bun.version, expected) < 0) {
    console.error(
        `TubeSize requires Bun ${expected} or newer (found Bun ${Bun.version}). Run: bun upgrade`,
    );
    process.exit(1);
}
