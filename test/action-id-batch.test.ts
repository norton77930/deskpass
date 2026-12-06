import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { connectServer, logEvents, textContent, type FakeHandler, type Harness, type HarnessOptions } from "./harness.ts";

/** Live finding L1: a replay is told by its first text line; a success replay has no structuredContent to carry replayed: true. */
const isReplay = (result: { content?: unknown }): boolean => textContent(result).startsWith("Replay: ");

// Ticket 04 of action-id-idempotency: computer_batch takes one optional `action_id` for the whole
// batch, with ticket 03's rules: a resend gets the batch's original result back (every step's `sent`,
// the failed step's `outcome`) without running a step. A step with its own `action_id` is invalid_params.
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

type Result = { isError?: boolean; content?: unknown; structuredContent?: Record<string, unknown> };

const options = (extra: Partial<HarnessOptions> = {}, handlers: Record<string, FakeHandler[]> = {}): HarnessOptions => ({
  elicitation: "form",
  script: { handlers: { get_window: windows(12), ...handlers } },
  ...extra,
});

const TAB = { action: "press_key", window_id: "5", key: "Tab" };
const TYPE = { action: "type_text", window_id: "5", text: "hi" };
const KEY = { action: "press_key", window_id: "5", key: "Return" };

const batch = (steps: unknown[], action_id?: unknown) => ({ name: "computer_batch", arguments: { steps, ...(action_id === undefined ? {} : { action_id }) } });

async function call(harness: Harness, request: { name: string; arguments: Record<string, unknown> }): Promise<Result> {
  return (await harness.client.callTool(request)) as Result;
}

async function methods(harness: Harness): Promise<string[]> {
  return (await harness.requests()).map((entry) => String((entry as { method?: string }).method)).filter((method) => method !== "ping");
}

/** The helper requests that send input (what a resend must not repeat). */
async function inputs(harness: Harness): Promise<string[]> {
  return (await methods(harness)).filter((method) => ["type_text", "press_key"].includes(method));
}

async function untilHelperGets(harness: Harness, method: string) {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if ((await methods(harness)).includes(method)) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.fail(`the helper never received ${method}`);
}

async function toolCalls(harness: Harness, count: number): Promise<Record<string, unknown>[]> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const calls = await logEvents(harness, "tool_call");
    if (calls.length >= count) return calls;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.fail(`fewer than ${count} tool_call lines`);
}

test("a resent batch with the same action_id is replayed whole: each step reached the helper once, the same result with a replay line first", async () => {
  const harness = await connectServer(options());
  try {
    const first = await call(harness, batch([TAB, TYPE, KEY], "b1"));
    assert.equal(first.isError, undefined, textContent(first));
    // Action-id follow-up 03: a batch success has no structuredContent, so it gains no text field either.
    assert.equal("structuredContent" in first, false);
    const again = await call(harness, batch([TAB, TYPE, KEY], "b1"));
    assert.deepEqual(await inputs(harness), ["press_key", "type_text", "press_key"]);
    const [line, ...rest] = textContent(again).split("\n");
    assert.match(line!, /b1/);
    assert.match(line!, /not run again/);
    assert.equal(rest.join("\n"), textContent(first));
    assert.equal(again.structuredContent, undefined);
    assert.equal(again.isError, undefined);
  } finally {
    await harness.close();
  }
});

test("a resent batch whose step summaries are worded differently is the same batch: replayed, each step sent once", async () => {
  const harness = await connectServer(options());
  try {
    const first = await call(harness, batch([{ ...TAB, action_summary: "Press Tab" }, TYPE], "s9"));
    assert.equal(first.isError, undefined, textContent(first));
    const again = await call(harness, batch([{ ...TAB, action_summary: "Tab to the next field" }, TYPE], "s9"));
    assert.equal(isReplay(again), true, textContent(again));
    assert.deepEqual(await inputs(harness), ["press_key", "type_text"]);
  } finally {
    await harness.close();
  }
});

test("a failed batch is replayed with every step's sent and the failed step's outcome as they were", async () => {
  const partial = { code: "input_failed", message: "Lost the foreground after character 1 of 2.", data: { input_sent: true, input_partial: true } };
  const harness = await connectServer(options({}, { type_text: [{ error: partial }, { result: {} }] }));
  try {
    const first = await call(harness, batch([TAB, TYPE, KEY], "b2"));
    assert.equal(first.isError, true);
    const again = await call(harness, batch([TAB, TYPE, KEY], "b2"));
    assert.deepEqual(await inputs(harness), ["press_key", "type_text"]);
    assert.equal(again.isError, true);
    assert.deepEqual(again.structuredContent, { ...first.structuredContent, replayed: true });
    assert.deepEqual(again.structuredContent?.steps, [{ step: 2, action: "type_text", code: "input_failed", sent: true, outcome: "partial" }]);
    const text = textContent(again).split("\n");
    assert.match(text[0]!, /b2/);
    assert.equal(text.slice(1).join("\n"), textContent(first));
    assert.match(text.join("\n"), /\[1\] press_key: ok/);
    assert.match(text.join("\n"), /\[2\] type_text: input_failed \(sent: true, outcome: partial\)/);
    assert.match(text.join("\n"), /\[3\] press_key: not run/);
  } finally {
    await harness.close();
  }
});

test("the same action_id with other steps, or on another tool, is action_id_reused: nothing is sent and the record is unchanged", async () => {
  const harness = await connectServer(options());
  try {
    await call(harness, batch([TAB, TYPE], "r1"));
    const before = (await methods(harness)).length;
    const other = await call(harness, batch([TAB, KEY], "r1"));
    assert.equal(other.isError, true);
    assert.equal(textContent(other).split("\n")[0], "action_id_reused");
    assert.deepEqual(other.structuredContent, { sent: false, outcome: "not_performed" });
    const single = await call(harness, { name: "computer_type_text", arguments: { window_id: "5", text: "hi", action_id: "r1" } });
    assert.equal(textContent(single).split("\n")[0], "action_id_reused");
    assert.equal((await methods(harness)).length, before);
    const same = await call(harness, batch([TAB, TYPE], "r1"));
    assert.equal(isReplay(same), true);
    assert.deepEqual(await inputs(harness), ["press_key", "type_text"]);
  } finally {
    await harness.close();
  }
});

test("an action_id inside any step is invalid_params for the whole batch: nothing is sent, and the batch's id stays free", async () => {
  const harness = await connectServer(options());
  try {
    for (const steps of [
      [TAB, { ...TYPE, action_id: "s1" }],
      [{ action: "screenshot", window_id: "5", action_id: "s1" }, TAB],
    ]) {
      const result = await call(harness, batch(steps));
      assert.equal(result.isError, true);
      assert.equal(textContent(result).split("\n")[0], "invalid_params");
      assert.match(textContent(result), /step \d of 2.*action_id/);
      assert.match(textContent(result), /No step was run/);
    }
    const both = await call(harness, batch([TAB, { ...TYPE, action_id: "s1" }], "s0"));
    assert.equal(textContent(both).split("\n")[0], "invalid_params");
    assert.deepEqual(await methods(harness), []);
    const real = await call(harness, batch([TAB, TYPE], "s0"));
    assert.equal(real.isError, undefined, textContent(real));
    assert.deepEqual(await inputs(harness), ["press_key", "type_text"]);
  } finally {
    await harness.close();
  }
});

test("a batch action_id of the wrong format is invalid_params and nothing is sent", async () => {
  const harness = await connectServer(options());
  try {
    for (const id of ["", "has space", "x".repeat(65), 7]) {
      const result = await call(harness, batch([TAB], id));
      assert.equal(result.isError, true);
      assert.equal(textContent(result).split("\n")[0], "invalid_params");
    }
    assert.deepEqual(await methods(harness), []);
  } finally {
    await harness.close();
  }
});

test("a batch that sent nothing is not kept: the first step refused (dialog_open), then the same action_id runs again", async () => {
  const refused = { code: "dialog_open", message: "The target window has an open dialog, so no input was sent." };
  const harness = await connectServer(options({}, { press_key: [{ error: refused }, { result: {} }, { result: {} }] }));
  try {
    const first = await call(harness, batch([TAB, TYPE], "n1"));
    assert.equal(first.isError, true);
    assert.equal(textContent(first).split("\n")[0], "dialog_open");
    const again = await call(harness, batch([TAB, TYPE], "n1"));
    assert.equal(again.isError, undefined, textContent(again));
    assert.equal(again.structuredContent, undefined);
    assert.deepEqual(await inputs(harness), ["press_key", "press_key", "type_text"]);
  } finally {
    await harness.close();
  }
});

test("a batch whose first step's approval is refused is not kept: the resend runs again (and meets the session's earlier refusal), not a replay", async () => {
  const harness = await connectServer(options({ onElicit: () => ({ action: "decline" }) }));
  try {
    const first = await call(harness, batch([TAB, TYPE], "n4"));
    assert.equal(textContent(first).split("\n")[0], "approval_declined");
    const again = await call(harness, batch([TAB, TYPE], "n4"));
    assert.equal(textContent(again).split("\n")[0], "approval_refused_earlier");
    assert.equal(again.structuredContent?.replayed, undefined);
    assert.equal(harness.elicitations.length, 1);
    assert.deepEqual(await inputs(harness), []);
  } finally {
    await harness.close();
  }
});

test("steps that only read before a not_performed failure do not keep the record: nothing was sent", async () => {
  const refused = { code: "dialog_open", message: "The target window has an open dialog, so no input was sent." };
  const harness = await connectServer(options({}, { type_text: [{ error: refused }, { result: {} }] }));
  try {
    const steps = [{ action: "wait", seconds: 0.1 }, TYPE];
    const first = await call(harness, batch(steps, "n2"));
    assert.equal(textContent(first).split("\n")[0], "dialog_open");
    const again = await call(harness, batch(steps, "n2"));
    assert.equal(again.isError, undefined, textContent(again));
    assert.equal(again.structuredContent, undefined);
    assert.deepEqual(await inputs(harness), ["type_text", "type_text"]);
  } finally {
    await harness.close();
  }
});

test("a batch refused as a whole (invalid steps) is not kept either", async () => {
  const harness = await connectServer(options());
  try {
    const bad = await call(harness, batch([TAB, { action: "type_text", window_id: "5" }], "n3"));
    assert.equal(textContent(bad).split("\n")[0], "invalid_params");
    const good = await call(harness, batch([TAB, TYPE], "n3"));
    assert.equal(good.isError, undefined, textContent(good));
    assert.equal(good.structuredContent, undefined);
  } finally {
    await harness.close();
  }
});

test("a batch whose earlier step sent input is kept when a later step fails not_performed: the resend is replayed", async () => {
  const refused = { code: "dialog_open", message: "The target window has an open dialog, so no input was sent." };
  const harness = await connectServer(options({}, { type_text: [{ error: refused }, { result: {} }] }));
  try {
    const first = await call(harness, batch([TAB, TYPE, KEY], "k1"));
    assert.equal(first.isError, true);
    assert.equal((first.structuredContent?.steps as Record<string, unknown>[])[0]?.outcome, "not_performed");
    const again = await call(harness, batch([TAB, TYPE, KEY], "k1"));
    assert.equal(isReplay(again), true);
    assert.deepEqual(await inputs(harness), ["press_key", "type_text"]);
    assert.match(textContent(again), /\[1\] press_key: ok/);
  } finally {
    await harness.close();
  }
});

test("a failing step that is unknown keeps the record even as the first step", async () => {
  const unknown = { code: "input_failed", message: "The app did not respond; it may still perform the action later." };
  const harness = await connectServer(options({}, { press_key: [{ error: unknown }, { result: {} }] }));
  try {
    const first = await call(harness, batch([TAB, TYPE], "k2"));
    assert.equal(first.isError, true);
    const again = await call(harness, batch([TAB, TYPE], "k2"));
    assert.deepEqual(again.structuredContent, { ...first.structuredContent, replayed: true });
    assert.deepEqual(await inputs(harness), ["press_key"]);
  } finally {
    await harness.close();
  }
});

test("a resend while the first batch still runs waits for it and gets its result as a replay; each step is sent once", async () => {
  const harness = await connectServer(options({}, { type_text: [{ result: {}, delayMs: 400 }, { result: {} }] }));
  try {
    const firstCall = call(harness, batch([TAB, TYPE, KEY], "w1"));
    await untilHelperGets(harness, "type_text");
    const again = await call(harness, batch([TAB, TYPE, KEY], "w1"));
    const first = await firstCall;
    assert.deepEqual(await inputs(harness), ["press_key", "type_text", "press_key"]);
    assert.equal(isReplay(again), true);
    assert.equal(textContent(again).split("\n").slice(1).join("\n"), textContent(first));
  } finally {
    await harness.close();
  }
});

test("a resend that waits past the limit is action_in_progress (not_performed); the first batch's record stays", async () => {
  const harness = await connectServer({ ...options({}, { type_text: [{ result: {}, delayMs: 800 }, { result: {} }] }), actionIds: { waitMs: 100 } });
  try {
    const firstCall = call(harness, batch([TAB, TYPE], "w2"));
    await untilHelperGets(harness, "type_text");
    const waited = await call(harness, batch([TAB, TYPE], "w2"));
    assert.equal(textContent(waited).split("\n")[0], "action_in_progress");
    assert.match(textContent(waited), /may still be in progress/);
    assert.deepEqual(waited.structuredContent, { sent: false, outcome: "not_performed" });
    await firstCall;
    const later = await call(harness, batch([TAB, TYPE], "w2"));
    assert.equal(isReplay(later), true);
    assert.deepEqual(await inputs(harness), ["press_key", "type_text"]);
  } finally {
    await harness.close();
  }
});

test("a replay takes no approval: the user is not asked again", async () => {
  const harness = await connectServer(options());
  try {
    await call(harness, batch([TAB, TYPE], "p1"));
    const asked = harness.elicitations.length;
    assert.ok(asked > 0);
    await call(harness, batch([TAB, TYPE], "p1"));
    assert.equal(harness.elicitations.length, asked);
  } finally {
    await harness.close();
  }
});

test("tool_call log: the batch line has action_id and replayed: false, its replay its own line with replayed: true; the steps' lines have neither", async () => {
  const harness = await connectServer(options());
  try {
    await call(harness, batch([TAB, TYPE], "g1"));
    await call(harness, batch([TAB, TYPE], "g1"));
    await call(harness, batch([TAB]));
    const calls = await toolCalls(harness, 6);
    const batches = calls.filter((entry) => entry.tool === "computer_batch");
    assert.equal(batches.length, 3);
    assert.deepEqual([batches[0]?.action_id, batches[0]?.replayed], ["g1", false]);
    assert.deepEqual([batches[1]?.action_id, batches[1]?.replayed], ["g1", true]);
    assert.equal(batches[1]?.result, "ok");
    assert.equal("action_id" in batches[2]!, false);
    assert.equal("replayed" in batches[2]!, false);
    for (const entry of calls.filter((line) => line.tool !== "computer_batch")) {
      assert.equal("action_id" in entry, false);
      assert.equal("replayed" in entry, false);
    }
    assert.equal(calls.filter((entry) => entry.tool === "computer_press_key").length, 2);
  } finally {
    await harness.close();
  }
});

test("computer_batch lists action_id for the whole batch, and its steps do not; its description says how to resend", async () => {
  const harness = await connectServer(options());
  try {
    const tool = (await harness.client.listTools()).tools.find((entry) => entry.name === "computer_batch");
    const properties = tool?.inputSchema.properties as Record<string, Record<string, unknown>>;
    assert.equal(properties.action_id?.type, "string");
    assert.equal(properties.action_id?.pattern, "^[A-Za-z0-9_-]{1,64}$");
    assert.match(String(properties.action_id?.description), /whole batch/);
    assert.match(String(properties.action_id?.description), /new action_id/);
    // What is forgotten at once is what `batchSent` drops: a batch whose steps all succeeded is kept, a read-only one too.
    assert.doesNotMatch(String(properties.action_id?.description), /every step read only/);
    assert.match(String(properties.action_id?.description), /every step succeeded, even one that only read, is kept/);
    assert.equal(JSON.stringify(properties.steps).includes("action_id"), false);
    assert.deepEqual(tool?.inputSchema.required, ["steps"]);
    assert.match(tool?.description ?? "", /action_id/);
  } finally {
    await harness.close();
  }
});

test("set-value-trust 03: a batch stopped by a set_value read-back mismatch is kept: a resend gets the same result and nothing is sent again", async () => {
  const set = { action: "set_value", window_id: "5", element_index: 1, value: "S3cret-7781" };
  const tree = { result: { tree_id: "t1", window_title: "Demo", elements: [{ depth: 0, index: 1, role: "edit", name: "Name", states: [], actions: ["click", "set_value"] }] } };
  const harness = await connectServer(options({}, { get_ui_tree: [tree], set_value: [{ result: { read_back: "Hello", read_back_matches: false } }, { result: { read_back: "x", read_back_matches: true } }] }));
  try {
    await call(harness, { name: "computer_get_ui_tree", arguments: { window_id: "5" } });
    const first = await call(harness, batch([set, TYPE], "m1"));
    assert.equal(first.isError, true);
    assert.equal(textContent(first).split("\n")[0], "read_back_mismatch");
    const again = await call(harness, batch([set, TYPE], "m1"));
    assert.equal(isReplay(again), true, textContent(again));
    assert.equal(again.isError, true);
    assert.deepEqual(again.structuredContent, { ...first.structuredContent, replayed: true });
    assert.deepEqual(again.structuredContent?.steps, [{ step: 1, action: "set_value", code: "read_back_mismatch", sent: true, outcome: "unknown" }]);
    assert.equal(textContent(again).split("\n").slice(1).join("\n"), textContent(first));
    const all = await methods(harness);
    assert.equal(all.filter((method) => method === "set_value").length, 1);
    assert.equal(all.includes("type_text"), false);
  } finally {
    await harness.close();
  }
});
