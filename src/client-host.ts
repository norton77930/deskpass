import type { ClientHostUnknownEvent } from "./log.ts";
import { isUnlockableKey, packageFamilyFromPath } from "./policy.ts";

/**
 * Terminal-unlock ticket 05 (spec: 承載 AI client 的終端機, 甲方案): the Windows Terminal process this
 * AI client runs in, which is never operated, so the AI cannot answer its own client's permission
 * prompts there. Found once per server process from the helper's `process_ancestors` of the
 * server's own pid: every process of the chain whose identity is an unlockable package (the Store
 * Windows Terminal) by its package family, or by its install folder under `WindowsApps`, is a host.
 * Each is kept by pid and start time, so a later process that reuses the pid is not taken for it.
 *
 * `unknown` when the chain could not be read (the helper failed, its answer is not a chain, or the
 * chain stops short of its end): then no unlock of such an app counts in this server session.
 * Review fix: a request that failed is asked again at the next check (src/server.ts), so a passing
 * failure blocks only until the helper answers; an answer, whatever it came to, is kept. A
 * process the helper could open neither the path nor the package of is not a host: a Windows
 * Terminal this server cannot open is one it could not operate either.
 */
export type ClientHost =
  | { kind: "found"; processes: readonly HostProcess[] }
  | { kind: "none" }
  | { kind: "unknown"; event: Omit<ClientHostUnknownEvent, "event"> };

export interface HostProcess {
  pid: number;
  /** Unix milliseconds, as `process_info`'s `started_ms`; null when the helper could not read it (then the pid alone decides). */
  startedMs: number | null;
}

/** What the helper's `process_ancestors` answered (its result), as a `ClientHost`. */
export function clientHostOf(result: unknown): ClientHost {
  const answer = typeof result === "object" && result !== null ? (result as Record<string, unknown>) : {};
  if (!Array.isArray(answer.chain) || typeof answer.complete !== "boolean") return { kind: "unknown", event: { reason: "malformed" } };
  const processes: HostProcess[] = [];
  for (const entry of answer.chain as unknown[]) {
    const fields = typeof entry === "object" && entry !== null ? (entry as Record<string, unknown>) : null;
    const started = fields?.started_ms ?? null;
    if (!fields || !isPid(fields.pid) || !optionalString(fields.path) || !optionalString(fields.package_family_name) || !(started === null || Number.isFinite(started))) {
      return { kind: "unknown", event: { reason: "malformed" } };
    }
    if (isHostIdentity((fields.path as string | null | undefined) ?? null, (fields.package_family_name as string | null | undefined) ?? null)) {
      processes.push({ pid: fields.pid, startedMs: started as number | null });
    }
  }
  if (!answer.complete) return { kind: "unknown", event: { reason: "incomplete" } };
  return processes.length > 0 ? { kind: "found", processes } : { kind: "none" };
}

/** The `ClientHost` when `process_ancestors` failed with the helper's error `code` (or none it could name). */
export function clientHostFailed(code: string | undefined): ClientHost {
  return { kind: "unknown", event: { reason: "helper_error", ...(code ? { error: code } : {}) } };
}

/**
 * Whether the process `pid` (a window's) is one of the hosts, given its start time now (`started`:
 * null when it could not be read, or the process is gone). Only a process known to have started at
 * another time than every host of its pid is not one.
 */
export function isHostProcess(processes: readonly HostProcess[], pid: number, started: number | null): boolean {
  const same = processes.filter((host) => host.pid === pid);
  if (same.length === 0) return false;
  return started === null || same.some((host) => host.startedMs === null || host.startedMs === started);
}

function isHostIdentity(path: string | null, family: string | null): boolean {
  const families = [family, path === null ? null : packageFamilyFromPath(path)];
  return families.some((one) => one !== null && isUnlockableKey(`package:${one.toLowerCase()}`));
}

function isPid(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) > 0;
}

function optionalString(value: unknown): boolean {
  return value === undefined || value === null || typeof value === "string";
}
