import assert from "node:assert/strict";
import { test } from "node:test";
import { connectServer, textContent, type FakeHandler, type Harness, type HarnessOptions } from "./harness.ts";

// Ticket 05 of action-id-idempotency: the same call failing with the same error three times in a row
// gets a closing sentence in its error text (and every failure after), asking the model to change
// approach. Hint only: the call runs, and its code, `sent`, `outcome` and `structuredContent` stand.
// Seam: the MCP client, the server and the scripted helper.

const demo = {
  window_id: "5",
  app: "C:\\Apps\\demo.exe",
  app_name: "Demo",
  title: "Demo",
  minimized: false,
  elevated: false,
  x: 10,
  y: 20,
  width: 400,
  height: 300,
  pid: 4242,
};

const windows = (count: number): FakeHandler[] => Array.from({ length: count }, () => ({ result: demo }));
const repeat = (count: number, handler: FakeHandler): FakeHandler[] => Array.from({ length: count }, () => handler);

type Result = { isError?: boolean; content?: unknown; structuredContent?: Record<string, unknown> };

const PARTIAL: FakeHandler = { error: { code: "input_failed", message: "Lost the foreground after character 3 of 5.", data: { input_sent: true, input_partial: true } } };
const DIALOG: FakeHandler = { error: { code: "dialog_open", message: "A dialog is open, so no input was sent." } };

const TYPE = (extra: Record<string, unknown> = {}) => ({ name: "computer_type_text", arguments: { window_id: "5", text: "hello", ...extra } });

const options = (handlers: Record<string, FakeHandler[]>): HarnessOptions => ({
  elicitation: "form",
  script: { handlers: { get_window: windows(60), ...handlers } },
});

async function call(harness: Harness, request: { name: string; arguments: Record<string, unknown> }): Promise<Result> {
  return (await harness.client.callTool(request)) as Result;
}

/** The hint is the sentence about the same call failing N times in a row; N is what it says. */
function hintOf(result: Result): number | undefined {
  const match = /(\d+) times in a row/.exec(textContent(result));
  return match === null ? undefined : Number(match[1]);
}

test("the same call failing with the same error: no hint the first two times, from the third every time, with the count", async () => {
  const harness = await connectServer(options({ type_text: repeat(5, PARTIAL) }));
  try {
    const hints: (number | undefined)[] = [];
    const results: Result[] = [];
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const result = await call(harness, TYPE());
      results.push(result);
      hints.push(hintOf(result));
    }
    assert.deepEqual(hints, [undefined, undefined, 3, 4, 5]);
    const hinted = textContent(results[2]!);
    assert.match(hinted, /screenshot/i);
    assert.match(hinted, /UI tree/i);
    assert.match(hinted, /approach/i);
    // The hint closes the error text, after the error itself.
    assert.ok(hinted.startsWith(textContent(results[0]!)));
    assert.match(hinted.slice(textContent(results[0]!).length), /^\s*\S[\s\S]*times in a row[\s\S]*$/);
  } finally {
    await harness.close();
  }
});

test("a hinted call still ran, and its error code, sent, outcome and structuredContent are those of the first failure", async () => {
  const harness = await connectServer(options({ type_text: repeat(3, PARTIAL) }));
  try {
    const first = await call(harness, TYPE());
    await call(harness, TYPE());
    const third = await call(harness, TYPE());
    const requests = (await harness.requests()).map((entry) => (entry as { method?: string }).method);
    assert.equal(requests.filter((method) => method === "type_text").length, 3);
    assert.equal(third.isError, true);
    assert.equal(textContent(third).split("\n")[0], "input_failed");
    assert.deepEqual(third.structuredContent, first.structuredContent);
    assert.deepEqual(third.structuredContent, { sent: true, outcome: "partial" });
  } finally {
    await harness.close();
  }
});

test("a success in between resets the count", async () => {
  const harness = await connectServer(options({ type_text: [PARTIAL, PARTIAL, { result: {} }, PARTIAL, PARTIAL, PARTIAL] }));
  try {
    const hints: (number | undefined)[] = [];
    for (let attempt = 0; attempt < 6; attempt += 1) hints.push(hintOf(await call(harness, TYPE())));
    assert.deepEqual(hints, [undefined, undefined, undefined, undefined, undefined, 3]);
  } finally {
    await harness.close();
  }
});

test("a different call in between, a read tool included, resets the count", async () => {
  const harness = await connectServer(options({ type_text: repeat(8, PARTIAL), list_windows: [{ result: { windows: [] } }] }));
  try {
    assert.equal(hintOf(await call(harness, TYPE())), undefined);
    assert.equal(hintOf(await call(harness, TYPE())), undefined);
    const read = await call(harness, { name: "computer_list_windows", arguments: {} });
    assert.equal(read.isError, undefined);
    assert.equal(hintOf(await call(harness, TYPE())), undefined);
    assert.equal(hintOf(await call(harness, TYPE())), undefined);
    // Other parameters are another call, so the count restarts there too.
    assert.equal(hintOf(await call(harness, TYPE({ text: "other" }))), undefined);
    assert.equal(hintOf(await call(harness, TYPE({ text: "other" }))), undefined);
    assert.equal(hintOf(await call(harness, TYPE({ text: "other" }))), 3);
    // The summary is not part of what makes a call the same call.
    assert.equal(hintOf(await call(harness, TYPE({ text: "other", action_summary: "typing again" }))), 4);
  } finally {
    await harness.close();
  }
});

test("a read tool that keeps failing the same way is hinted too", async () => {
  const failure: FakeHandler = { error: { code: "input_failed", message: "no luck" } };
  const harness = await connectServer(options({ list_windows: repeat(3, failure) }));
  try {
    const hints: (number | undefined)[] = [];
    for (let attempt = 0; attempt < 3; attempt += 1) hints.push(hintOf(await call(harness, { name: "computer_list_windows", arguments: {} })));
    assert.deepEqual(hints, [undefined, undefined, 3]);
  } finally {
    await harness.close();
  }
});

test("the same tool and parameters with a different error code is a different call", async () => {
  const harness = await connectServer(options({ type_text: [PARTIAL, PARTIAL, DIALOG, DIALOG, PARTIAL, PARTIAL, PARTIAL] }));
  try {
    const hints: (number | undefined)[] = [];
    for (let attempt = 0; attempt < 7; attempt += 1) hints.push(hintOf(await call(harness, TYPE())));
    assert.deepEqual(hints, [undefined, undefined, undefined, undefined, undefined, undefined, 3]);
  } finally {
    await harness.close();
  }
});

test("a replay neither counts nor resets, and carries no hint of its own", async () => {
  const harness = await connectServer(options({ type_text: repeat(4, PARTIAL) }));
  try {
    const first = await call(harness, TYPE({ action_id: "x1" }));
    assert.equal(hintOf(first), undefined);
    assert.equal(hintOf(await call(harness, TYPE())), undefined);
    // Two replays between the second and the third failure: neither is a third failure, neither resets.
    const replay = await call(harness, TYPE({ action_id: "x1" }));
    await call(harness, TYPE({ action_id: "x1" }));
    assert.equal(replay.structuredContent?.replayed, true);
    assert.equal(hintOf(replay), undefined);
    assert.equal(hintOf(await call(harness, TYPE())), 3);
    // A replay after the hint began is still the first result as it was.
    const late = await call(harness, TYPE({ action_id: "x1" }));
    assert.equal(late.structuredContent?.replayed, true);
    assert.equal(hintOf(late), undefined);
    assert.equal(hintOf(await call(harness, TYPE())), 4);
    const inputs = (await harness.requests()).filter((entry) => (entry as { method?: string }).method === "type_text");
    assert.equal(inputs.length, 4);
  } finally {
    await harness.close();
  }
});

test("a refusal that says to report to the user is never hinted: approval_refused_earlier the third time in a row", async () => {
  const harness = await connectServer({ ...options({}), onElicit: () => ({ action: "decline" }) });
  try {
    const results: Result[] = [];
    for (let attempt = 0; attempt < 4; attempt += 1) results.push(await call(harness, TYPE()));
    assert.deepEqual(
      results.map((result) => textContent(result).split("\n")[0]),
      ["approval_declined", "approval_refused_earlier", "approval_refused_earlier", "approval_refused_earlier"],
    );
    assert.deepEqual(results.map(hintOf), [undefined, undefined, undefined, undefined]);
  } finally {
    await harness.close();
  }
});

test("action_in_progress (resend the same call later) is never hinted, and neither counts nor resets", async () => {
  const harness = await connectServer({ ...options({ type_text: [PARTIAL, { ...PARTIAL, delayMs: 800 }, PARTIAL] }), actionIds: { waitMs: 50 } });
  try {
    assert.equal(hintOf(await call(harness, TYPE())), undefined);
    const firstCall = call(harness, TYPE({ action_id: "p1" }));
    const waits: Result[] = [];
    for (let attempt = 0; attempt < 3; attempt += 1) waits.push(await call(harness, TYPE({ action_id: "p1" })));
    assert.deepEqual(
      waits.map((result) => textContent(result).split("\n")[0]),
      ["action_in_progress", "action_in_progress", "action_in_progress"],
    );
    assert.deepEqual(waits.map(hintOf), [undefined, undefined, undefined]);
    // The first call's failure is the second in a row: the waits in between did not reset the count.
    assert.equal(hintOf(await firstCall), undefined);
    assert.equal(hintOf(await call(harness, TYPE())), 3);
  } finally {
    await harness.close();
  }
});

test("a different call failing with a no-hint code resets the count", async () => {
  const elevated: FakeHandler = { result: { ...demo, elevated: true, helper_elevated: false } };
  const harness = await connectServer(options({ type_text: repeat(6, PARTIAL), get_window: [{ result: demo }, { result: demo }, elevated, ...windows(10)] }));
  try {
    assert.equal(hintOf(await call(harness, TYPE())), undefined);
    assert.equal(hintOf(await call(harness, TYPE())), undefined);
    // Another call (a different tool) is refused with elevated_target: no hint of its own, and it starts the count over.
    const other = await call(harness, { name: "computer_press_key", arguments: { window_id: "5", key: "Tab" } });
    assert.equal(textContent(other).split(/\r?\n/)[0], "elevated_target");
    assert.equal(hintOf(other), undefined);
    // So the earlier call's next failure is the first in a row again, not the third.
    assert.equal(hintOf(await call(harness, TYPE())), undefined);
    assert.equal(hintOf(await call(harness, TYPE())), undefined);
    assert.equal(hintOf(await call(harness, TYPE())), 3);
  } finally {
    await harness.close();
  }
});

const BATCH = (steps: unknown[]) => ({ name: "computer_batch", arguments: { steps } });
const TAB = { action: "press_key", window_id: "5", key: "Tab" };
const TYPE_STEP = { action: "type_text", window_id: "5", text: "hi" };

test("a batch is judged by its whole parameters and its failed step's error code", async () => {
  const harness = await connectServer(options({ press_key: repeat(20, { result: {} }), type_text: [PARTIAL, PARTIAL, PARTIAL, DIALOG, PARTIAL, PARTIAL] }));
  try {
    const first = await call(harness, BATCH([TAB, TYPE_STEP]));
    assert.equal(hintOf(first), undefined);
    assert.equal(hintOf(await call(harness, BATCH([TAB, TYPE_STEP]))), undefined);
    const third = await call(harness, BATCH([TAB, TYPE_STEP]));
    assert.equal(hintOf(third), 3);
    assert.equal(third.isError, true);
    assert.match(textContent(third), /stopped at step 2 of 2: input_failed/);
    assert.deepEqual(third.structuredContent, first.structuredContent);
    // The failed step's code differs: another call; its count starts at one.
    assert.equal(hintOf(await call(harness, BATCH([TAB, TYPE_STEP]))), undefined);
    // Other steps in the batch (even with the same failing step) are another call too.
    assert.equal(hintOf(await call(harness, BATCH([TAB, TAB, TYPE_STEP]))), undefined);
    assert.equal(hintOf(await call(harness, BATCH([TAB, TAB, TYPE_STEP]))), undefined);
  } finally {
    await harness.close();
  }
});

test("a batch resent with its step summaries worded differently is the same call: its count goes on", async () => {
  const harness = await connectServer(options({ press_key: repeat(20, { result: {} }), type_text: repeat(3, PARTIAL) }));
  try {
    const hints: (number | undefined)[] = [];
    for (const summary of ["Press Tab", "Tab to the field", "Move to the next field"]) {
      hints.push(hintOf(await call(harness, BATCH([{ ...TAB, action_summary: summary }, TYPE_STEP]))));
    }
    assert.deepEqual(hints, [undefined, undefined, 3]);
  } finally {
    await harness.close();
  }
});

test("a succeeding batch resets the count", async () => {
  const harness = await connectServer(options({ press_key: repeat(20, { result: {} }), type_text: [PARTIAL, PARTIAL, { result: {} }, PARTIAL] }));
  try {
    await call(harness, BATCH([TAB, TYPE_STEP]));
    await call(harness, BATCH([TAB, TYPE_STEP]));
    const ok = await call(harness, BATCH([TAB, TYPE_STEP]));
    assert.equal(ok.isError, undefined);
    assert.equal(hintOf(await call(harness, BATCH([TAB, TYPE_STEP]))), undefined);
  } finally {
    await harness.close();
  }
});
