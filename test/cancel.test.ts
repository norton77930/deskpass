import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { approvalAnswers, connectServer, textContent, type FakeHandler, type Harness, type HarnessOptions } from "./harness.ts";

/** Live finding L1: a replay is told by its first text line; a success replay has no structuredContent to carry replayed: true. */
const isReplay = (result: { content?: unknown }): boolean => textContent(result).startsWith("Replay: ");

// Ticket 02 of action-id-idempotency: an MCP cancellation (notifications/cancelled, the client's
// AbortSignal) seen before input is dispatched stops the call there: `cancelled_before_dispatch`,
// sent: false, outcome: not_performed, and a tool_call log line. The approval answer is kept.
// Seam: the MCP client's real cancel path, the server and the scripted helper.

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

const TYPE = { name: "computer_type_text", arguments: { window_id: "5", text: "hello" } };

/** An approval question held open until the test answers it. */
function heldApproval() {
  let answer!: (value: { action: "accept" | "decline"; content?: Record<string, string> }) => void;
  const answered = new Promise<{ action: "accept" | "decline"; content?: Record<string, string> }>((resolve) => {
    answer = resolve;
  });
  let asked!: () => void;
  const questionShown = new Promise<void>((resolve) => {
    asked = resolve;
  });
  return {
    onElicit: () => {
      asked();
      return answered;
    },
    questionShown,
    allow: () => answer({ action: "accept", content: { decision: "allow" } }),
    refuse: () => answer({ action: "decline" }),
  };
}

function methodsOf(requests: unknown[]): string[] {
  return requests.map((entry) => (entry as { method?: string }).method ?? "");
}

/** The client's cancel path: aborting the signal sends notifications/cancelled; the call rejects at the client. */
function cancellable(harness: Harness, call: { name: string; arguments: Record<string, unknown> }) {
  const controller = new AbortController();
  const settled = harness.client.callTool(call, undefined, { signal: controller.signal }).then(
    () => "returned" as const,
    () => "rejected" as const,
  );
  return {
    settled,
    /** Cancels, then waits until the server has handled the notification (messages reach it in order). */
    async cancel() {
      controller.abort();
      await harness.client.ping();
    },
  };
}

async function readToolCalls(harness: Harness): Promise<Record<string, unknown>[]> {
  const day = new Date();
  const name = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}.jsonl`;
  const raw = await readFile(join(harness.dir, "logs", name), "utf8").catch(() => "");
  return raw
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .filter((event) => event.event === "tool_call");
}

/** Waits (bounded) until the helper has received `method`. */
async function untilHelperGets(harness: Harness, method: string) {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (methodsOf(await harness.requests()).includes(method)) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.fail(`the helper never received ${method}`);
}

/** Waits (bounded) until the log has `count` tool_call lines and returns them. */
async function loggedCalls(harness: Harness, count: number): Promise<Record<string, unknown>[]> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const calls = await readToolCalls(harness);
    if (calls.length >= count) return calls;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return readToolCalls(harness);
}

const options = (extra: Partial<HarnessOptions>, handlers: Record<string, FakeHandler[]> = {}): HarnessOptions => ({
  elicitation: "form",
  script: { handlers: { get_window: windows(6), ...handlers } },
  ...extra,
});

test("cancel while the approval is open, then allow: no input reaches the helper, the log says cancelled_before_dispatch, and the allow is remembered", async () => {
  const held = heldApproval();
  const harness = await connectServer(options({ onElicit: held.onElicit }));
  try {
    const call = cancellable(harness, TYPE);
    await held.questionShown;
    await call.cancel();
    held.allow();
    assert.equal(await call.settled, "rejected");
    const [cancelled] = await loggedCalls(harness, 1);
    assert.equal(cancelled?.tool, "computer_type_text");
    assert.equal(cancelled?.result, "cancelled_before_dispatch");
    assert.equal(cancelled?.outcome, "not_performed");
    const methods = methodsOf(await harness.requests());
    assert.equal(methods.includes("type_text"), false);
    assert.equal(methods.includes("activate_window"), false);
    assert.deepEqual(await approvalAnswers(harness), [{ channel: "elicitation", answer: "allow_once" }]);
  } finally {
    await harness.close();
  }
});

test("after a cancelled call the allow is remembered: the retry is not asked and sends its input", async () => {
  const held = heldApproval();
  const harness = await connectServer(options({ onElicit: held.onElicit }, { type_text: [{ result: {} }] }));
  try {
    const call = cancellable(harness, TYPE);
    await held.questionShown;
    await call.cancel();
    held.allow();
    await call.settled;
    await loggedCalls(harness, 1);
    const retry = await harness.client.callTool(TYPE);
    assert.notEqual(retry.isError, true, textContent(retry));
    assert.equal(harness.elicitations.length, 1, "only the cancelled call asked; the retry must not ask again");
    assert.deepEqual(await approvalAnswers(harness), [
      { channel: "elicitation", answer: "allow_once" },
      { channel: "session", answer: "allow_once" },
    ]);
    assert.equal(methodsOf(await harness.requests()).filter((method) => method === "type_text").length, 1);
  } finally {
    await harness.close();
  }
});

test("cancel while the approval is open, then refuse: the refusal is remembered and the retry is refused without asking", async () => {
  const held = heldApproval();
  const harness = await connectServer(options({ onElicit: held.onElicit }));
  try {
    const call = cancellable(harness, TYPE);
    await held.questionShown;
    await call.cancel();
    held.refuse();
    await call.settled;
    const retry = await harness.client.callTool(TYPE);
    assert.equal(retry.isError, true);
    assert.equal(textContent(retry).split(/\r?\n/)[0], "approval_refused_earlier");
    assert.deepEqual(await approvalAnswers(harness), [
      { channel: "elicitation", answer: "refuse" },
      { channel: "session", answer: "refused_earlier" },
    ]);
    assert.equal(methodsOf(await harness.requests()).includes("type_text"), false);
  } finally {
    await harness.close();
  }
});

test("a cancel that arrives once the input is being sent does not interrupt it: the call completes and logs ok", async () => {
  const harness = await connectServer(options({ elicitation: "form" }, { type_text: [{ delayMs: 400, result: {} }] }));
  try {
    const call = cancellable(harness, TYPE);
    await untilHelperGets(harness, "type_text");
    await call.cancel();
    assert.equal(await call.settled, "rejected");
    const [completed] = await loggedCalls(harness, 1);
    assert.equal(completed?.result, "ok");
    assert.equal(completed?.outcome, undefined);
  } finally {
    await harness.close();
  }
});

test("a batch cancelled while step 1 sends its input finishes step 1, stops at step 2, and sends nothing more", async () => {
  const harness = await connectServer(options({}, { type_text: [{ delayMs: 400, result: {} }, { result: {} }] }));
  try {
    const call = cancellable(harness, {
      name: "computer_batch",
      arguments: {
        steps: [
          { action: "type_text", window_id: "5", text: "one" },
          { action: "type_text", window_id: "5", text: "two" },
          { action: "press_key", window_id: "5", key: "Return" },
        ],
      },
    });
    await untilHelperGets(harness, "type_text");
    await call.cancel();
    await call.settled;
    const calls = await loggedCalls(harness, 3);
    assert.deepEqual(
      calls.map((entry) => [entry.tool, entry.step, entry.result]),
      [
        ["computer_type_text", 1, "ok"],
        ["computer_type_text", 2, "cancelled_before_dispatch"],
        ["computer_batch", null, "cancelled_before_dispatch"],
      ],
    );
    assert.equal(calls[1]?.outcome, "not_performed");
    assert.equal(calls[2]?.outcome, "not_performed");
    const methods = methodsOf(await harness.requests());
    assert.equal(methods.filter((method) => method === "type_text").length, 1);
    assert.equal(methods.includes("press_key"), false);
  } finally {
    await harness.close();
  }
});

test("a batch cancelled after step 1 ran says so in its step line: that step and the later ones were not run, and step 1's result stands", async () => {
  const harness = await connectServer(options({}, { type_text: [{ delayMs: 400, result: {} }, { result: {} }] }));
  try {
    const steps = [
      { action: "type_text", window_id: "5", text: "one" },
      { action: "press_key", window_id: "5", key: "Return" },
    ];
    const call = cancellable(harness, { name: "computer_batch", arguments: { steps, action_id: "c1" } });
    await untilHelperGets(harness, "type_text");
    await call.cancel();
    await call.settled;
    await loggedCalls(harness, 3);
    // The batch sent step 1's input, so it is kept: its resend replays the result the cancel left.
    const again = await harness.client.callTool({ name: "computer_batch", arguments: { steps, action_id: "c1" } });
    assert.equal(isReplay(again), true, textContent(again));
    const line = textContent(again).split("\n").find((entry) => entry.startsWith("[2] press_key:"));
    assert.match(line ?? "", /^\[2\] press_key: cancelled_before_dispatch \(sent: false, outcome: not_performed\) /);
    assert.match(line!, /after 1 of 2 steps/);
    assert.match(line!, /this step and the ones after it were not run/);
    assert.match(line!, /results? of the steps before it stand/);
    assert.doesNotMatch(line!, /nothing was sent or changed/);
    assert.doesNotMatch(line!, /Repeat the call/);
  } finally {
    await harness.close();
  }
});

test("a call that is not cancelled behaves as before", async () => {
  const harness = await connectServer(options({}, { type_text: [{ result: {} }] }));
  try {
    const result = await harness.client.callTool(TYPE, undefined, { signal: new AbortController().signal });
    assert.notEqual(result.isError, true, textContent(result));
    const [call] = await loggedCalls(harness, 1);
    assert.equal(call?.result, "ok");
  } finally {
    await harness.close();
  }
});

test("a batch cancelled while its first step's approval is open stops at that step: nothing is sent and the later step is not run", async () => {
  const held = heldApproval();
  const harness = await connectServer(options({ onElicit: held.onElicit }));
  try {
    const call = cancellable(harness, {
      name: "computer_batch",
      arguments: { steps: [{ action: "type_text", window_id: "5", text: "one" }, { action: "press_key", window_id: "5", key: "Return" }] },
    });
    await held.questionShown;
    await call.cancel();
    held.allow();
    await call.settled;
    const calls = await loggedCalls(harness, 2);
    assert.deepEqual(
      calls.map((entry) => [entry.tool, entry.step, entry.result, entry.outcome]),
      [
        ["computer_type_text", 1, "cancelled_before_dispatch", "not_performed"],
        ["computer_batch", null, "cancelled_before_dispatch", "not_performed"],
      ],
    );
    const methods = methodsOf(await harness.requests());
    assert.equal(methods.includes("type_text") || methods.includes("press_key") || methods.includes("activate_window"), false);
  } finally {
    await harness.close();
  }
});
