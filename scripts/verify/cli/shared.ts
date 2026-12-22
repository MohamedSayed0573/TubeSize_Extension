import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

import { type Command, InvalidArgumentError } from "commander";
import { filesize } from "filesize";
import { z } from "zod";

import {
    type BrowserTarget,
    BrowserTargetSchema,
    type SessionState,
    SessionStateSchema,
    type VerifyResponse,
    VerifyResponseSchema,
} from "../protocol";

export type SetExitCode = (code: number) => void;

export const ROOT = resolve(import.meta.dir, "..", "..", "..");
export const EXT_DIR = join(ROOT, ".output", "chrome-mv3");
export const FIREFOX_EXT_DIR = join(ROOT, ".output", "firefox-mv3");
export const EVIDENCE_DIR = join(ROOT, ".verify-evidence");
export const STATE_FILE = join(EVIDENCE_DIR, ".session.json");
export const LOG_FILE = join(EVIDENCE_DIR, ".session.log");
export const SERVER_PATH = resolve(import.meta.dir, "..", "server.ts");

export const out = (s: string) => process.stdout.write(s.endsWith("\n") ? s : `${s}\n`);

export function formatSiBytes(bytes: number): string {
    const safeBytes = Number.isFinite(bytes) && bytes >= 0 ? bytes : 0;
    const [value, unit] = filesize(safeBytes, {
        base: 10,
        standard: "si",
        round: 2,
        pad: safeBytes >= 1000,
    }).split(" ");
    return `${value} ${unit!.toUpperCase()}`;
}

export function maybeSaveJson(
    savePath: string | undefined,
    payload: unknown,
    toStderr = false,
): void {
    if (!savePath) return;
    const dest = resolve(savePath);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, `${JSON.stringify(payload, null, 2)}\n`);
    const msg = `Saved perf report → ${relative(ROOT, dest)}\n`;
    if (toStderr) process.stderr.write(msg);
    else out(msg);
}

export function readSession(): SessionState | null {
    if (!existsSync(STATE_FILE)) return null;
    try {
        const parsed = SessionStateSchema.safeParse(JSON.parse(readFileSync(STATE_FILE, "utf8")));
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}

export function report(data: VerifyResponse): number {
    const errs = data.newIssues ?? [];
    for (const e of errs) out(`  [✗] ${e.source}/${e.level}: ${e.message}`);
    if (data.ready === false)
        out("  [✗] UI did not settle (blank page or persistent loading state)");
    if (data.page?.hasErrorBoundary) out("  [✗] Error boundary rendered");
    return errs.length > 0 || data.ready === false || data.page?.hasErrorBoundary ? 1 : 0;
}

/**
 * Sends a request to the verify session server. `session` pins the request to one session
 * (e.g. the temporary one `perf` started) instead of whatever the state file names now.
 */
export async function call(
    endpoint: string,
    payload?: Record<string, unknown>,
    session?: SessionState,
): Promise<VerifyResponse> {
    const s = session ?? readSession();
    if (!s) {
        out('INCONCLUSIVE: No active session. Run "bun run verify start" first.');
        process.exit(2);
    }
    try {
        const res = await fetch(`http://127.0.0.1:${s.port}${endpoint}`, {
            method: payload ? "POST" : "GET",
            headers: payload ? { "content-type": "application/json" } : undefined,
            body: payload ? JSON.stringify(payload) : undefined,
        });
        const data = VerifyResponseSchema.parse(await res.json());
        if (!res.ok || data.ok === false) {
            out(`FAIL: ${data.error ?? `HTTP ${res.status}`}`);
            process.exit(1);
        }
        return data;
    } catch (err) {
        out(
            `INCONCLUSIVE: Session unreachable (${err instanceof Error ? err.message : String(err)}). Run "stop" then "start".`,
        );
        process.exit(2);
    }
}

/** Stops the active session; with `onlyPid`, only if the state file still names that pid. */
export async function runStop(quiet = false, onlyPid?: number): Promise<number> {
    const s = readSession();
    if (!s) {
        if (!quiet) out("No active session.");
        return 0;
    }
    if (onlyPid !== undefined && s.pid !== onlyPid) return 0;
    try {
        await fetch(`http://127.0.0.1:${s.port}/stop`, {
            method: "POST",
            signal: AbortSignal.timeout(5000),
        });
    } catch {
        try {
            process.kill(s.pid, "SIGTERM");
        } catch {
            // Process already exited.
        }
    }
    const isAlive = () => {
        try {
            process.kill(s.pid, 0);
            return true;
        } catch {
            return false;
        }
    };
    const deadline = Date.now() + 10_000;
    while (isAlive() && Date.now() < deadline) await Bun.sleep(100);
    if (isAlive()) {
        try {
            process.kill(s.pid, "SIGKILL");
        } catch {
            // Process exited before SIGKILL.
        }
        await Bun.sleep(200);
    }
    if (readSession()?.pid === s.pid) rmSync(STATE_FILE, { force: true });
    if (s.profileDir.includes("ts-verify-") && existsSync(s.profileDir))
        rmSync(s.profileDir, { recursive: true, force: true });
    if (!quiet) out(`Stopped session (pid ${s.pid}).`);
    return 0;
}

const PositiveIntSchema = z.coerce.number().int().positive();
const NonNegativeIntSchema = z.coerce.number().int().nonnegative();
const NonNegativeNumberSchema = z.coerce.number().finite().nonnegative();

export function parsePositiveIntOption(raw: string): number {
    const parsed = PositiveIntSchema.safeParse(raw);
    if (!parsed.success) {
        throw new InvalidArgumentError(`must be a positive integer (got "${raw}").`);
    }
    return parsed.data;
}

export function parseNonNegativeIntOption(raw: string): number {
    const parsed = NonNegativeIntSchema.safeParse(raw);
    if (!parsed.success) {
        throw new InvalidArgumentError(`must be a non-negative integer (got "${raw}").`);
    }
    return parsed.data;
}

export function parseNonNegativeNumberOption(raw: string): number {
    const parsed = NonNegativeNumberSchema.safeParse(raw);
    if (!parsed.success) {
        throw new InvalidArgumentError(`must be a non-negative number (got "${raw}").`);
    }
    return parsed.data;
}

export function parseBrowserTargetOption(raw: string): BrowserTarget {
    const parsed = BrowserTargetSchema.safeParse(raw);
    if (!parsed.success) {
        throw new InvalidArgumentError(`must be "chrome" or "firefox" (got "${raw}").`);
    }
    return parsed.data;
}

export interface LocatorOpts {
    role?: string;
    name?: string;
    label?: string;
    text?: string;
    selector?: string;
    frame?: string;
    exact?: boolean;
    nth?: number;
}

export function addLocatorOptions(cmd: Command): Command {
    return cmd
        .option("--role <role>", "ARIA role locator")
        .option("--name <name>", "Accessible name (paired with --role)")
        .option("--label <label>", "Form label locator")
        .option("--text <text>", "Text content locator")
        .option("--selector <css>", "CSS selector locator")
        .option("--frame <target>", "Target iframe by 0-based index or URL/name substring")
        .option("--exact", "Require exact text/label/name match", false)
        .option("--nth <n>", "0-based match index", parseNonNegativeIntOption);
}

export function toLocatorPayload(opts: LocatorOpts): Record<string, unknown> {
    return {
        role: opts.role,
        name: opts.name,
        label: opts.label,
        text: opts.text,
        selector: opts.selector,
        frame: opts.frame,
        exact: Boolean(opts.exact),
        nth: opts.nth,
    };
}
