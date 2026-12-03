import { fingerprintOf } from "./action-ids.ts";

/**
 * Action-id ticket 05: the stall hint. When the model fails the same call with the same error again
 * and again, the third failure and every one after it end with a sentence asking it to change
 * approach. A hint only: the call still runs, and nothing else in its result changes.
 *
 * One tracker per server session (so per model conversation): it remembers the fingerprint of the
 * last call that failed and how many failures in a row that fingerprint has. A success, or a call
 * with another fingerprint (a read tool's too), starts the count over. A replay (a result answered
 * from an `action_id` record) is not a call that ran: it is not shown to the tracker at all. A failure
 * with a code of `NO_STALL_HINT_CODES` never counts and never gets the hint; it leaves the count alone
 * when it is the same call (tool and parameters) as the last failure, and starts it over when it is
 * another call, as any other call does.
 */

/** The failure that first gets the hint. */
export const STALL_HINT_FROM = 3;

/**
 * The failures whose own text already says what to do instead of changing approach: stop and end the
 * turn (`stopped_by_user`, `interrupted`), report to the user instead of retrying (the approval
 * refusals, `elevated_target`, `in_use`, and most `blocked_app` messages; a few of those say to launch
 * the app by its own name instead), or resend the same call unchanged (`action_in_progress`: the same
 * action_id later; `cancelled_before_dispatch`: the client's own cancel, repeated only if still
 * wanted). The hint would contradict them, so they get none, and they never count. Failing the same
 * call again leaves the run of failures as it was; any other call resets it.
 */
export const NO_STALL_HINT_CODES: ReadonlySet<string> = new Set([
  "stopped_by_user",
  "interrupted",
  "approval_declined",
  "approval_refused_earlier",
  "approval_unavailable",
  "blocked_app",
  "elevated_target",
  "in_use",
  "action_in_progress",
  "cancelled_before_dispatch",
]);

export class StallTracker {
  /** The tool and parameters of the last call that ran and failed, and the same with its error code. */
  private lastCall: string | undefined;
  private last: string | undefined;
  private count = 0;

  /**
   * A call ended. `code` is the error code it failed with, or undefined when it succeeded.
   * Returns the number of failures in a row for the same call and error, 1 for a first failure,
   * and 0 for a success or a failure in `NO_STALL_HINT_CODES`. Such a failure never counts and never
   * gets a hint; it leaves the count as it was when it is the same call as the last failure (same tool
   * and parameters), and starts the count over when it is any other call.
   */
  note(tool: string, params: Record<string, unknown>, code: string | undefined): number {
    if (code === undefined) {
      this.reset();
      return 0;
    }
    // Tool and parameters (without action_id and action_summary, a batch's steps without their
    // action_summary too: `fingerprintOf`), then the error code. A batch is the tool
    // `computer_batch` with the whole batch's parameters, and `code` is its failed step's.
    const call = fingerprintOf(tool, params);
    if (NO_STALL_HINT_CODES.has(code)) {
      if (call !== this.lastCall) this.reset();
      return 0;
    }
    const fingerprint = `${call}:${code}`;
    this.count = fingerprint === this.last ? this.count + 1 : 1;
    this.lastCall = call;
    this.last = fingerprint;
    return this.count;
  }

  private reset(): void {
    this.lastCall = undefined;
    this.last = undefined;
    this.count = 0;
  }
}

/** The closing sentence for a failure that is the `count`th in a row; undefined while there is none to add. */
export function stallHint(count: number): string | undefined {
  if (count < STALL_HINT_FROM) return undefined;
  return `This same call has now failed with the same error ${count} times in a row. Change your approach, or first take a screenshot or read the UI tree to check the current state.`;
}

/**
 * `result` with the hint after the text of its error: the first text block, which is the whole error
 * for a single tool and the batch report for a batch. Everything else is the same object's.
 */
export function withStallHint<T extends { isError?: true; content: ({ type: string; text?: string } | { type: string })[] }>(result: T, count: number): T {
  const hint = stallHint(count);
  if (hint === undefined || result.isError !== true) return result;
  const at = result.content.findIndex((block) => block.type === "text");
  if (at < 0) return result;
  const content = result.content.map((block, index) => (index === at ? { ...block, text: `${(block as { text: string }).text}\n${hint}` } : block));
  return { ...result, content };
}
