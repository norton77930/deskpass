import { toolError } from "./errors.ts";
import { INTERRUPTED_MESSAGE } from "./helper-client.ts";
import { NO_STALL_HINT_CODES } from "./stall.ts";

/**
 * Ticket 75: what one step (a tool call, later a batch step or a script call) produced, with no
 * MCP types in it. `text` holds the result's text blocks in order: one for most steps, a second
 * for the UI tree a screenshot read with it. `data` holds structured facts for later callers
 * (a batch summary, a script) that the MCP response need not show.
 */
export type StepResult = StepSuccess | StepFailure;

export interface StepSuccess {
  ok: true;
  text: string[];
  images?: StepImage[];
  data?: Record<string, unknown>;
  /** Ticket 138: rendered as the tool result's `structuredContent` (`data` is not rendered). */
  structuredContent?: Record<string, unknown>;
}

export interface StepFailure {
  ok: false;
  code: string;
  message: string;
  /** Whether the step sent input before it failed (`sentInput`). */
  sent: boolean;
  /** The helper says only part of the input was sent (`data.input_partial`); with `sent`, it settles `outcome`. */
  partial?: boolean;
  /**
   * Ticket 138: structured facts the model reads beside the message, returned as the result's
   * `structuredContent` (background_unavailable's `reason` and `recommended`). Absent for most failures.
   */
  data?: Record<string, unknown>;
}

export interface StepImage {
  /** Base64 of the image. */
  data: string;
  mimeType: "image/jpeg";
}

/** Ticket 76: the steps of a computer_batch call that started, in order; a step without a result was not run. */
export interface BatchRun {
  steps: BatchStep[];
}

export interface BatchStep {
  action: string;
  result?: StepResult;
}

/**
 * What a failed state-changing call tells the model about its input: `not_performed` (nothing was
 * sent, so repeating it is safe), `partial` (only part of the input was sent) or `unknown` (all of
 * it was sent, or may have been, and the result is not known). Both of the last two ask the model to
 * look at the screen before it acts again.
 */
export type Outcome = "not_performed" | "partial" | "unknown";

/** The rule for `outcome`: what `sent` and the helper's partial mark (`partial`) make of a failure. */
export function outcomeOf(failure: Pick<StepFailure, "sent" | "partial">): Outcome {
  if (!failure.sent) return "not_performed";
  return failure.partial === true ? "partial" : "unknown";
}

/** The labels a failed state-changing call carries in its `structuredContent` (success carries none). */
function labelsOf(failure: StepFailure) {
  return { sent: failure.sent, outcome: outcomeOf(failure) };
}

/** What the model is told to do after each outcome; the end of the outcome line (`outcomeLine`) of a labelled failure. */
const OUTCOME_ADVICE: Record<Outcome, string> = {
  not_performed: "nothing was sent; the call can be repeated.",
  partial: "only part of the input was sent; look at the window before acting again.",
  unknown: "the input was sent and what it did is not known; look at the window before acting again.",
};

/**
 * Live finding L1: Claude Code shows the model only the text of an `isError` result, so the labels
 * of a failed state-changing call are also a line at the end of its text (the stall hint, when there
 * is one, comes after it), with what to do about them. A code whose own message already says what to
 * do instead (stop, report to the user, resend unchanged, pick the window again) keeps the labels and
 * gets no advice, which would contradict it: `givesNoAdvice`.
 */
function outcomeLine(failure: StepFailure): string {
  const labels = labelsOf(failure);
  const line = `sent: ${labels.sent}, outcome: ${labels.outcome}`;
  return givesNoAdvice(failure) ? `${line}.` : `${line} - ${OUTCOME_ADVICE[labels.outcome]}`;
}

/**
 * Action-id follow-ups ticket 04: the failures whose outcome line has no advice after the labels. Not
 * the codes of `NO_STALL_HINT_CODES` alone: those, and `app_changed` (the message asks to pick the
 * window again), and a `password_field` that sent nothing (the message asks the user to type it).
 * Both of these are still counted by the stall hint. A `password_field` that sent part of the input
 * keeps the advice to look at the window.
 */
const NO_ADVICE_CODES: ReadonlySet<string> = new Set([...NO_STALL_HINT_CODES, "app_changed"]);

function givesNoAdvice(failure: Pick<StepFailure, "code" | "sent">): boolean {
  return NO_ADVICE_CODES.has(failure.code) || (failure.code === "password_field" && !failure.sent);
}

/** A failure the step's own code produced; the step runner settles `sent` (`sentInput`). */
export type Refusal = Omit<StepFailure, "sent">;

export function refuse(code: string, message: string): Refusal {
  return { ok: false, code, message };
}

export function done(text: string, more: Omit<StepSuccess, "ok" | "text"> = {}): StepSuccess {
  return { ok: true, text: [text], ...more };
}

/**
 * Codes the helper only answers before it sends any input: a refusal of the target (covered, off
 * screen, a dialog open, gone, not operable, unidentified or now another app's), of the element (an
 * action it does not have, a tree the helper does not keep), or of the request itself.
 */
const REFUSED_BEFORE_INPUT: ReadonlySet<string> = new Set([
  "invalid_params",
  "target_obscured",
  "offscreen",
  "dialog_open",
  "window_not_found",
  "window_not_operable",
  "app_unresolved",
  "not_supported",
  "no_ui_tree",
  // Ticket 138: a background action the helper could not deliver sends nothing.
  "background_unavailable",
  // Action-id follow-ups ticket 04: the helper checks the window's app before any input.
  "app_changed",
]);

/**
 * The rule for `sent`. Until the step's input request reaches the helper nothing was sent, so
 * every failure before it (invalid params, an early rejection, approval denied or unanswered, a
 * stop the gate saw first) is `false`. Once it has reached the helper, only the helper's refusals
 * above are known to precede any input; any other failure (input_failed, interrupted, a timeout or
 * crash, a result that cannot be read) may follow input already sent, so it is `true`, except a
 * stop the helper says came before the input of a method in `STOP_SAYS_IF_SENT`. Ticket 87: a
 * helper error that says whether its input was sent (`inputSent`: the error's `data.input_sent`)
 * decides it instead; an older helper's error without it takes the rule above, which never
 * answers `false` for input that may have been sent. A caller that sees `sent: false` may repeat
 * the step without acting twice.
 */
export function sentInput(code: string, reachedHelper: boolean, inputMethod?: string, message?: string, inputSent?: boolean): boolean {
  if (!reachedHelper) return false;
  if (inputSent !== undefined) return inputSent;
  if (REFUSED_BEFORE_INPUT.has(code)) return false;
  return !(code === "interrupted" && inputMethod !== undefined && STOP_SAYS_IF_SENT.has(inputMethod) && message === INTERRUPTED_MESSAGE);
}

/**
 * Ticket 77: input methods whose one input is marked as an action (`esc::act` in the helper), so a
 * stop after it is answered with the action-taken text and the general stop text
 * (`INTERRUPTED_MESSAGE`, which the client also gives the helper's shorter stop texts) means the
 * input was not sent. paste_text's input is its Ctrl+V; a stop before it leaves the user's
 * clipboard put back and nothing pasted.
 */
const STOP_SAYS_IF_SENT: ReadonlySet<string> = new Set(["paste_text"]);

/**
 * Ticket 76: McpRenderer for a batch. The first text block is the summary (`completed N of M
 * steps`, or `stopped at step K of M: <code>`), then one entry per step: `[i] action: ok <its text>`,
 * `[i] action: <code> (sent: true|false, outcome: <outcome>) <its message>`, or `[i] action: not run`. A step's text
 * may run over several lines (a screenshot's metadata, a tree); every entry starts a line with
 * `[i]`. The images of screenshot and zoom steps follow in step order, each after a text block
 * `image of step i (action)`. A batch that stopped is an error whose text begins with the code on
 * its own line, as `toolError` words every tool failure (`code\nmessage`), the summary being the
 * message's first line. Ticket 153: when the failed step carries structured facts (`data`), the
 * result's `structuredContent` is `{ steps: [{ step, action, code, ...data }] }`.
 */
export function renderBatch(run: BatchRun) {
  const total = run.steps.length;
  const failedAt = run.steps.findIndex((step) => step.result?.ok === false);
  const failure = failedAt < 0 ? undefined : (run.steps[failedAt]?.result as StepFailure);
  const completed = run.steps.filter((step) => step.result?.ok === true).length;
  const summary = failure ? `stopped at step ${failedAt + 1} of ${total}: ${failure.code}` : `completed ${completed} of ${total} steps`;
  const entries = run.steps.map((step, index) => `[${index + 1}] ${step.action}: ${batchEntry(step.result)}`);
  const text = [summary, ...entries].join("\n");
  const images = run.steps.flatMap((step, index) =>
    step.result?.ok
      ? (step.result.images ?? []).flatMap((image) => [
          { type: "text" as const, text: `image of step ${index + 1} (${step.action})` },
          { type: "image" as const, data: image.data, mimeType: image.mimeType },
        ])
      : [],
  );
  // Ticket 153: a failed step's structured facts (background_unavailable's `reason` and `recommended`)
  // are the batch's `structuredContent` too, as the same tool alone returns them. Action-id ticket 01:
  // with the step's `sent` and `outcome`, the very `sent` its text line shows.
  if (failure) {
    const failed = { step: failedAt + 1, action: run.steps[failedAt].action, code: failure.code, ...failure.data, ...labelsOf(failure) };
    return {
      isError: true as const,
      content: [{ type: "text" as const, text: `${failure.code}\n${text}` }, ...images],
      structuredContent: { steps: [failed] },
    };
  }
  return { content: [{ type: "text" as const, text }, ...images] };
}

function batchEntry(result: StepResult | undefined): string {
  if (!result) return "not run";
  if (result.ok) return `ok ${result.text.join("\n")}`;
  return `${result.code} (sent: ${result.sent}, outcome: ${outcomeOf(result)}) ${result.message}`;
}

/**
 * McpRenderer for one tool: the content a tool call returns. A success is its images, then its
 * text blocks; a failure is the code and message, as `toolError` words every tool failure. Action-id
 * ticket 01: the failure of a state-changing tool (`labelled`) also carries `sent` and `outcome` in
 * its `structuredContent`, beside any facts the failure has (`data`); a read tool's failure does not.
 * Live finding L1: it also ends its text with the same labels (`outcomeLine`), as that text is all
 * of an error Claude Code shows the model.
 */
export function renderStep(result: StepResult, labelled = false) {
  if (!result.ok) {
    const data = labelled ? { ...result.data, ...labelsOf(result) } : result.data;
    const error = toolError(result.code, labelled ? `${result.message}\n${outcomeLine(result)}` : result.message);
    return data === undefined ? error : { ...error, structuredContent: data };
  }
  return {
    content: [
      ...(result.images ?? []).map((image) => ({ type: "image" as const, data: image.data, mimeType: image.mimeType })),
      ...result.text.map((text) => ({ type: "text" as const, text })),
    ],
    ...(result.structuredContent === undefined ? {} : { structuredContent: result.structuredContent }),
  };
}

/**
 * Action-id ticket 03: a result answered from the record of an earlier call with `actionId`: that
 * call's result as it was (its `sent` and `outcome` too), with a first text line saying it is a
 * replay. Live finding L1: `replayed: true` goes into its `structuredContent` only when the result
 * has one (a failure's labels, a success's facts). A success without one stays without: Claude Code
 * shows the model a success's `structuredContent` instead of its text, which would lose the replay
 * line and the original text.
 */
export function renderReplay<T extends { content: readonly unknown[]; structuredContent?: Record<string, unknown> }>(result: T, actionId: string) {
  return {
    ...result,
    content: [{ type: "text" as const, text: `Replay: this is the earlier result of the call with action_id ${actionId}. It was not run again, and nothing was sent now.` }, ...result.content],
    ...(result.structuredContent === undefined ? {} : { structuredContent: { ...result.structuredContent, replayed: true } }),
  };
}

/**
 * Action-id follow-up 03: a success (not `isError`) that carries `structuredContent` also carries
 * all of its text blocks there, in order and joined with a newline, as `text`: Claude Code shows the
 * model only a success's `structuredContent`. The text blocks and the other fields stay as they are;
 * an error and a success without `structuredContent` are returned unchanged. Applied once, to every
 * result the CallTool handler returns, after the result was logged and its `action_id` record kept:
 * neither holds `text`, and a replay's `text` is made afresh from the replayed blocks, replay line first.
 */
export function withSuccessText<T extends { isError?: true; content: readonly { type: string; text?: string }[]; structuredContent?: Record<string, unknown> }>(result: T): T {
  if (result.isError === true || result.structuredContent === undefined) return result;
  const text = result.content.flatMap((block) => (block.type === "text" && typeof block.text === "string" ? [block.text] : [])).join("\n");
  return { ...result, structuredContent: { ...result.structuredContent, text } };
}
