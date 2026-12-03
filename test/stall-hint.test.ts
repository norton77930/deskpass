import assert from "node:assert/strict";
import { test } from "node:test";
import { connectServer, logEvents, textContent, type FakeHandler, type Harness, type HarnessOptions } from "./harness.ts";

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

test("cancelled_before_dispatch (the client's own cancel of the same call) neither counts nor resets", async () => {
  const harness = await connectServer(options({ type_text: repeat(3, PARTIAL) }));
  try {
    assert.equal(hintOf(await call(harness, TYPE())), undefined);
    assert.equal(hintOf(await call(harness, TYPE())), undefined);
    // Cancelled as soon as it is sent: the cancel reaches the server before the helper has answered
    // the call's first question about the window, so before any input.
    const controller = new AbortController();
    const cancelled = harness.client.callTool(TYPE(), undefined, { signal: controller.signal }).then(
      () => "returned",
      () => "rejected",
    );
    controller.abort();
    await harness.client.ping();
    assert.equal(await cancelled, "rejected");
    let results: unknown[] = [];
    for (let attempt = 0; attempt < 200 && results.length < 3; attempt += 1) {
      results = (await logEvents(harness, "tool_call")).map((line) => line.result);
      if (results.length < 3) await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.deepEqual(results, ["input_failed", "input_failed", "cancelled_before_dispatch"]);
    const requests = (await harness.requests()).map((entry) => (entry as { method?: string }).method);
    assert.equal(requests.filter((method) => method === "type_text").length, 2, "the cancelled call sent nothing");
    // The cancelled call left the run as it was: the next failure is the third in a row.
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

// Action-id follow-ups ticket 04: app_changed and password_field end their text with the labels only
// (no advice to repeat), and are still counted: the third identical failure in a row gets the hint.
const APP_CHANGED: FakeHandler = { error: { code: "app_changed", message: "The window now belongs to C:\\Apps\\other.exe, not the approved app, so nothing was sent." } };
const PASSWORD_NOT_SENT: FakeHandler = { error: { code: "password_field", message: "A password field, so no input was sent.", data: { input_sent: false } } };

for (const [label, handler, code] of [
  ["app_changed", APP_CHANGED, "app_changed"],
  ["a password_field that sent nothing", PASSWORD_NOT_SENT, "password_field"],
  ["a password_field that sent part of the input", { error: { code: "password_field", message: "Focus moved into a password field after character 4 of 10.", data: { input_sent: true, input_partial: true } } }, "password_field"],
] as const) {
  test(`${label} is counted: the third identical failure in a row is hinted, after the outcome line`, async () => {
    const harness = await connectServer(options({ type_text: repeat(4, handler) }));
    try {
      const results: Result[] = [];
      for (let attempt = 0; attempt < 4; attempt += 1) results.push(await call(harness, TYPE()));
      assert.deepEqual(results.map(hintOf), [undefined, undefined, 3, 4]);
      assert.deepEqual(results.map((result) => textContent(result).split("\n")[0]), [code, code, code, code]);
      // The outcome line is the line before the hint, and the hint is the last line.
      const lines = textContent(results[2]!).split("\n");
      assert.match(lines.at(-2)!, /^sent: (true|false), outcome: \w+/);
      assert.match(lines.at(-1)!, /times in a row/);
    } finally {
      await harness.close();
    }
  });
}

test("a batch whose failed step is app_changed or a password_field that sent nothing is counted too", async () => {
  for (const handler of [APP_CHANGED, PASSWORD_NOT_SENT]) {
    const harness = await connectServer(options({ press_key: repeat(6, { result: {} }), type_text: repeat(3, handler) }));
    try {
      const hints: (number | undefined)[] = [];
      for (let attempt = 0; attempt < 3; attempt += 1) hints.push(hintOf(await call(harness, BATCH([TAB, TYPE_STEP]))));
      assert.deepEqual(hints, [undefined, undefined, 3]);
    } finally {
      await harness.close();
    }
  }
});

// The two stall paths of the server that no test reached: a refusal made by the action_id layer
// itself (`notRun`: here action_id_reused, a wrong-format id takes the same path) and a call to a
// tool name the server does not have. Both are failures that count, and neither runs anything.
test("action_id_reused, refused by the action_id layer, counts as a failure: the third identical refusal is hinted and nothing more is sent", async () => {
  const harness = await connectServer(options({ type_text: repeat(4, { result: {} }) }));
  try {
    assert.equal((await call(harness, TYPE({ text: "a", action_id: "r1" }))).isError, undefined);
    const hints: (number | undefined)[] = [];
    let last: Result | undefined;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      last = await call(harness, TYPE({ text: "b", action_id: "r1" }));
      assert.equal(textContent(last).split("\n")[0], "action_id_reused");
      hints.push(hintOf(last));
    }
    assert.deepEqual(hints, [undefined, undefined, 3, 4]);
    assert.equal(last?.isError, true);
    assert.deepEqual(last?.structuredContent, { sent: false, outcome: "not_performed" });
    const inputs = (await harness.requests()).filter((entry) => (entry as { method?: string }).method === "type_text");
    assert.equal(inputs.length, 1);
  } finally {
    await harness.close();
  }
});

test("a tool name the server does not have counts as a failure: the third identical call is hinted", async () => {
  const harness = await connectServer(options({}));
  try {
    const hints: (number | undefined)[] = [];
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const result = await call(harness, { name: "computer_no_such_tool", arguments: { window_id: "5" } });
      assert.equal(result.isError, true);
      assert.equal(textContent(result).split("\n")[0], "invalid_params");
      hints.push(hintOf(result));
    }
    assert.deepEqual(hints, [undefined, undefined, 3, 4]);
  } finally {
    await harness.close();
  }
});
