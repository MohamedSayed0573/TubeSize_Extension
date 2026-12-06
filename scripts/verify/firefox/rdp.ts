import { connect, type Socket } from "node:net";
import { setTimeout as delay } from "node:timers/promises";

import type { RuntimeIssue } from "../browser";

export interface FirefoxAddonDescriptor {
    id: string;
    actor: string;
    manifestURL: string;
    backgroundScriptStatus?: string;
    warnings?: string[];
}

export interface FirefoxTargetDescriptor {
    actor: string;
    url?: string;
    consoleActor?: string;
    isFallbackExtensionDocument?: boolean;
}

export interface RdpMessage {
    from?: string;
    type?: string;
    applicationType?: string;
    addonsActor?: string;
    actor?: string;
    addon?: { id?: string };
    addons?: FirefoxAddonDescriptor[];
    target?: FirefoxTargetDescriptor;
    resultID?: string;
    result?: unknown;
    exceptionMessage?: string;
    error?: string;
    message?: string;
    array?: Array<[string, Array<Record<string, unknown>>]>;
}

export class FirefoxRdpClient {
    private readonly socket: Socket;
    private buf = Buffer.alloc(0);
    private readonly listeners = new Set<(msg: RdpMessage) => void>();
    private closed = false;

    private constructor(socket: Socket) {
        this.socket = socket;
        socket.on("close", () => {
            this.closed = true;
        });
        socket.on("data", (chunk: Buffer) => {
            this.buf = Buffer.concat([this.buf, chunk]);
            while (true) {
                const colon = this.buf.indexOf(0x3a);
                if (colon === -1) break;
                const len = Number(this.buf.subarray(0, colon).toString("ascii"));
                if (!Number.isFinite(len) || len < 0 || this.buf.length < colon + 1 + len) break;
                const raw = this.buf.subarray(colon + 1, colon + 1 + len).toString("utf8");
                this.buf = this.buf.subarray(colon + 1 + len);
                let msg: RdpMessage;
                try {
                    msg = JSON.parse(raw) as RdpMessage;
                } catch {
                    continue;
                }
                for (const fn of this.listeners) fn(msg);
            }
        });
    }

    static async connect(port: number, timeoutMs = 15_000): Promise<FirefoxRdpClient> {
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
            try {
                const socket = connect({ host: "127.0.0.1", port });
                const client = new FirefoxRdpClient(socket);
                let onError: ((err: Error) => void) | null = null;
                try {
                    await new Promise<void>((res, rej) => {
                        onError = (err: Error) => rej(err);
                        socket.once("error", onError);
                        void client
                            .waitFor((m) => Boolean(m.applicationType), 5_000)
                            .then(() => {
                                res();
                                return undefined;
                            })
                            .catch(rej);
                    });
                    if (onError) socket.off("error", onError);
                    socket.on("error", () => {});
                    return client;
                } catch (err) {
                    if (onError) socket.off("error", onError);
                    socket.destroy();
                    throw err;
                }
            } catch (err) {
                const code = (err as { code?: string } | null)?.code;
                if (code === "ECONNREFUSED" || code === "ECONNRESET") {
                    await delay(150);
                    continue;
                }
                throw err;
            }
        }
        throw new Error(`Timed out connecting to Firefox RDP on 127.0.0.1:${port}`);
    }

    onMessage(fn: (msg: RdpMessage) => void): void {
        this.listeners.add(fn);
    }

    send(packet: Record<string, unknown>): void {
        if (this.closed) throw new Error("Firefox RDP connection is closed.");
        const payload = Buffer.from(JSON.stringify(packet), "utf8");
        const header = Buffer.from(`${payload.length}:`, "ascii");
        this.socket.write(Buffer.concat([header, payload]));
    }

    waitFor(pred: (msg: RdpMessage) => boolean, timeoutMs = 10_000): Promise<RdpMessage> {
        return new Promise((res, rej) => {
            const timer = setTimeout(() => {
                this.listeners.delete(onMsg);
                rej(new Error("Timed out waiting for Firefox RDP response."));
            }, timeoutMs);
            const onMsg = (msg: RdpMessage) => {
                if (!pred(msg)) return;
                clearTimeout(timer);
                this.listeners.delete(onMsg);
                res(msg);
            };
            this.listeners.add(onMsg);
        });
    }

    async request(
        packet: { to: string; type: string } & Record<string, unknown>,
        timeoutMs = 10_000,
    ): Promise<RdpMessage> {
        const reply = this.waitFor((m) => m.from === packet.to, timeoutMs);
        this.send(packet);
        const msg = await reply;
        if (msg.error) {
            throw new Error(
                `Firefox RDP ${packet.type} failed: ${msg.error}${msg.message ? ` (${msg.message})` : ""}`,
            );
        }
        return msg;
    }

    async evalJson<T = unknown>(
        consoleActor: string,
        expression: string,
        timeoutMs = 10_000,
    ): Promise<T> {
        const wrapped = `(async () => JSON.stringify(await (${expression})))()`;
        let expectedResultId: string | undefined;
        const bufferedResults: RdpMessage[] = [];
        let resolveResult: ((msg: RdpMessage) => void) | null = null;
        let rejectResult: ((err: Error) => void) | null = null;

        const onMsg = (m: RdpMessage) => {
            if (m.type !== "evaluationResult" || m.from !== consoleActor) return;
            if (expectedResultId !== undefined) {
                if (m.resultID === expectedResultId && resolveResult) {
                    const done = resolveResult;
                    resolveResult = null;
                    done(m);
                }
            } else {
                bufferedResults.push(m);
            }
        };
        this.listeners.add(onMsg);

        const evPromise = new Promise<RdpMessage>((res, rej) => {
            resolveResult = res;
            rejectResult = rej;
        });
        const timer = setTimeout(() => {
            if (rejectResult) {
                const fail = rejectResult;
                rejectResult = null;
                resolveResult = null;
                fail(
                    new Error(`Timed out waiting for Firefox evaluationResult on ${consoleActor}.`),
                );
            }
        }, timeoutMs);

        try {
            const reply = await this.request(
                {
                    to: consoleActor,
                    type: "evaluateJSAsync",
                    text: wrapped,
                    mapped: { await: true },
                },
                timeoutMs,
            );
            expectedResultId = reply.resultID;
            const buffered = bufferedResults.find(
                (m) => !expectedResultId || m.resultID === expectedResultId,
            );
            const ev = buffered ?? (await evPromise);
            if (ev.exceptionMessage) {
                throw new Error(`Firefox target evaluation threw: ${ev.exceptionMessage}`);
            }
            if (typeof ev.result === "string") {
                return JSON.parse(ev.result) as T;
            }
            if (
                ev.result &&
                typeof ev.result === "object" &&
                (ev.result as { type?: string }).type === "longString" &&
                typeof (ev.result as { actor?: string }).actor === "string" &&
                typeof (ev.result as { length?: number }).length === "number"
            ) {
                const ls = ev.result as { actor: string; length: number };
                const full = await this.request(
                    { to: ls.actor, type: "substring", start: 0, end: ls.length },
                    timeoutMs,
                );
                const str = (full as unknown as { substring?: string }).substring ?? "";
                return JSON.parse(str) as T;
            }
            return ev.result as T;
        } finally {
            clearTimeout(timer);
            this.listeners.delete(onMsg);
        }
    }

    close(): void {
        if (this.closed) return;
        this.closed = true;
        this.socket.end();
    }
}

export function recordRdpResourceIssues(msg: RdpMessage, issues: RuntimeIssue[]): void {
    if (msg.type !== "resources-available-array" || !Array.isArray(msg.array)) return;
    for (const [kind, items] of msg.array) {
        if (!Array.isArray(items)) continue;
        if (kind === "error-message") {
            for (const item of items) {
                const pe = item.pageError as
                    | {
                          error?: boolean;
                          exception?: boolean;
                          category?: string;
                          errorMessage?: string;
                      }
                    | undefined;
                if (!pe || (!pe.error && !pe.exception)) continue;
                const text = pe.errorMessage ?? "";
                // Zod v4 probes eval/new Function once inside try/catch for JIT support;
                // Firefox logs the blocked CSP probe as an error-message even though it is caught.
                if (pe.category === "CSP" || text.startsWith("Content-Security-Policy:")) {
                    continue;
                }
                issues.push({
                    source: "service-worker",
                    level: "exception",
                    message: text || "Uncaught Firefox extension exception",
                });
            }
        } else if (kind === "console-message") {
            for (const item of items) {
                if (item.level !== "error") continue;
                const args = Array.isArray(item.arguments)
                    ? item.arguments.map((a) => (typeof a === "string" ? a : JSON.stringify(a)))
                    : [];
                issues.push({
                    source: "service-worker",
                    level: "error",
                    message: args.join(" ") || "Firefox extension console.error()",
                });
            }
        }
    }
}
