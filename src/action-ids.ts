import { createHash } from "node:crypto";

/**
 * Action-id ticket 03: the server's memory of the `action_id`s state-changing calls came with, so a
 * resend of a call whose result never reached the model is answered from that memory instead of
 * being run again. Only in this process: nothing is written to disk, and a restart forgets all.
 *
 * The store knows nothing of tools or rendering: a record is an id, the fingerprint of the call that
 * used it, and either the promise of that call still running or the value it finished with (whatever
 * the caller keeps, `R`). A batch (ticket 04) keeps a whole batch's result under one id the same way.
 */

/** What an `action_id` may be: chosen by the model, so short and plain enough that nothing can hide in it (the log records it). */
export const ACTION_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
/** How long a finished record is kept, from when it finished. */
export const ACTION_ID_TTL_MS = 10 * 60_000;
/** The most records kept; past it the oldest finished ones go first (a record still running is never dropped). */
export const ACTION_ID_MAX_ENTRIES = 200;

/** The store's limits and clock; tests shorten them. */
export interface ActionIdLimits {
  ttlMs?: number;
  maxEntries?: number;
  now?: () => number;
}

/** The batch tool, whose steps each carry their own `action_summary`. */
const BATCH_TOOL = "computer_batch";

/**
 * The fingerprint of a call: its tool and its parameters without `action_id` and `action_summary`
 * (the summary is only for the log, so a resend may word it differently), with the keys of every
 * object sorted, hashed. A batch's steps are without their `action_summary` too. The `action_id`
 * store and the stall hint (`StallTracker`) both judge "the same call" by it.
 */
export function fingerprintOf(tool: string, params: Record<string, unknown>): string {
  return createHash("sha256").update(canonical([tool, withoutLogOnly(tool, params)])).digest("hex");
}

function withoutLogOnly(tool: string, params: Record<string, unknown>): Record<string, unknown> {
  const { action_id: _id, action_summary: _summary, ...rest } = params;
  if (tool !== BATCH_TOOL || !Array.isArray(rest.steps)) return rest;
  const steps = rest.steps.map((step: unknown) => {
    if (typeof step !== "object" || step === null || Array.isArray(step)) return step;
    const { action_summary: _stepSummary, ...stepRest } = step as Record<string, unknown>;
    return stepRest;
  });
  return { ...rest, steps };
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((item) => canonical(item ?? null)).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

type Entry<R> = { fingerprint: string; at: number } & ({ done: false; finished: Promise<R> } | { done: true; result: R });

/**
 * What a call with an `action_id` is to do, as `ActionIdStore.claim` decides it before anything else
 * (approval, the lock, input):
 * - `run`: no record; the call runs, and ends with `settle` (or `fail` if it threw);
 * - `reused`: the id belongs to a different call (another tool or other parameters); the record is unchanged;
 * - `done`: the first call finished; `result` is what it kept;
 * - `running`: the first call is still running; `finished` settles when it ends.
 */
export type Claim<R> =
  | {
      kind: "run";
      /** The first call ended with `result`; `keep` false (nothing was performed) drops the record. A waiter gets `result` either way. */
      settle(result: R, keep: boolean): void;
      /** The first call threw: the record is dropped and a waiter gets the error. */
      fail(error: unknown): void;
    }
  | { kind: "reused" }
  | { kind: "done"; result: R }
  | { kind: "running"; finished: Promise<R> };

export class ActionIdStore<R> {
  private readonly entries = new Map<string, Entry<R>>();
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly now: () => number;

  constructor(limits: ActionIdLimits = {}) {
    this.ttlMs = limits.ttlMs ?? ACTION_ID_TTL_MS;
    this.maxEntries = limits.maxEntries ?? ACTION_ID_MAX_ENTRIES;
    this.now = limits.now ?? Date.now;
  }

  claim(id: string, fingerprint: string): Claim<R> {
    this.prune();
    const entry = this.entries.get(id);
    if (entry !== undefined) {
      if (entry.fingerprint !== fingerprint) return { kind: "reused" };
      return entry.done ? { kind: "done", result: entry.result } : { kind: "running", finished: entry.finished };
    }
    let resolve!: (result: R) => void;
    let reject!: (error: unknown) => void;
    const finished = new Promise<R>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    // A first call that throws with nobody waiting is not an unhandled rejection.
    finished.catch(() => undefined);
    const running: Entry<R> = { fingerprint, at: this.now(), done: false, finished };
    this.entries.set(id, running);
    this.prune();
    // A record evicted while its call ran (or replaced since) is not brought back.
    const current = () => this.entries.get(id) === running;
    return {
      kind: "run",
      settle: (result, keep) => {
        if (current()) {
          // Deleted first, so the finished record is the newest: the age that counts is from when it finished.
          this.entries.delete(id);
          if (keep) this.entries.set(id, { fingerprint, at: this.now(), done: true, result });
        }
        this.prune();
        resolve(result);
      },
      fail: (error) => {
        if (current()) this.entries.delete(id);
        reject(error);
      },
    };
  }

  /**
   * Drops the finished records older than the time limit, then the oldest finished ones past the
   * count limit (insertion order is age order). A record still running is never dropped, so a resend
   * of it never runs the call a second time: with every record running, the store holds more than
   * the limit until they finish. One edge: a record that finishes while `maxEntries` or more others
   * are still running is the newest finished one, so this drops it at once and a resend of it runs
   * again. That takes `maxEntries` calls in flight together, which one model conversation does not make.
   */
  private prune() {
    const now = this.now();
    for (const [id, entry] of this.entries) {
      if (entry.done && now - entry.at >= this.ttlMs) this.entries.delete(id);
    }
    for (const [id, entry] of this.entries) {
      if (this.entries.size <= this.maxEntries) break;
      if (entry.done) this.entries.delete(id);
    }
  }
}

/** How a wait for a running first call ended. */
export type Waited<R> = { kind: "finished"; result: R } | { kind: "timeout" } | { kind: "cancelled" };

/**
 * Waits for a first call's `finished`, at most `limitMs`, or until `signal` (the waiting call's own
 * cancellation) aborts. A first call that threw rejects this too, so a waiter never hangs on it.
 */
export function waitForFirst<R>(finished: Promise<R>, limitMs: number, signal?: AbortSignal): Promise<Waited<R>> {
  if (signal?.aborted) return Promise.resolve({ kind: "cancelled" });
  return new Promise<Waited<R>>((resolve, reject) => {
    const end = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    };
    const onAbort = () => {
      end();
      resolve({ kind: "cancelled" });
    };
    const timer = setTimeout(() => {
      end();
      resolve({ kind: "timeout" });
    }, limitMs);
    signal?.addEventListener("abort", onAbort, { once: true });
    finished.then(
      (result) => {
        end();
        resolve({ kind: "finished", result });
      },
      (error: unknown) => {
        end();
        reject(error);
      },
    );
  });
}
