import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { approvalEvents, connectServer, logEvents, repoRoot, textContent, type FakeHandler, type Harness, type HarnessOptions } from "./harness.ts";

/** Live finding L1: a replay is told by its first text line; a success replay has no structuredContent to carry replayed: true. */
const isReplay = (result: { content?: unknown }): boolean => textContent(result).startsWith("Replay: ");

// Ticket 03 of action-id-idempotency: a state-changing tool takes an optional `action_id`. A resend
// with the same id gets the first call's result back (a replay) instead of running again; a resend
// while the first call still runs waits for it. Records live in the server's memory only.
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

const TYPE = (extra: Record<string, unknown> = {}) => ({ name: "computer_type_text", arguments: { window_id: "5", text: "hello", ...extra } });

const options = (extra: Partial<HarnessOptions> = {}, handlers: Record<string, FakeHandler[]> = {}): HarnessOptions => ({
  elicitation: "form",
  script: { handlers: { get_window: windows(12), ...handlers } },
  ...extra,
});

function methodsOf(requests: unknown[]): string[] {
  return requests.map((entry) => (entry as { method?: string }).method ?? "");
}

async function inputRequests(harness: Harness, method: string): Promise<number> {
  return methodsOf(await harness.requests()).filter((name) => name === method).length;
}

async function call(harness: Harness, request: { name: string; arguments: Record<string, unknown> }): Promise<Result> {
  return (await harness.client.callTool(request)) as Result;
}

async function readToolCalls(harness: Harness): Promise<Record<string, unknown>[]> {
  return logEvents(harness, "tool_call");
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

/** A helper step that stays unanswered until `release()`: the call it belongs to is still running for as long as the test needs, whatever the load. */
function held(): { step: FakeHandler; release: () => Promise<void> } {
  const file = join(tmpdir(), `deskpass-held-${randomUUID()}.json`);
  return { step: { waitFor: file }, release: () => writeFile(file, JSON.stringify({ result: {} })) };
}

/** Waits (bounded) until the helper has received `method`. */
async function untilHelperGets(harness: Harness, method: string) {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (methodsOf(await harness.requests()).includes(method)) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.fail(`the helper never received ${method}`);
}

test("a resend with the same action_id is replayed: one input request, the first result with a replay line first", async () => {
  const harness = await connectServer(options({}, { type_text: [{ result: {} }, { result: {} }] }));
  try {
    const first = await call(harness, TYPE({ action_id: "a1" }));
    const again = await call(harness, TYPE({ action_id: "a1" }));
    assert.equal(await inputRequests(harness, "type_text"), 1);
    assert.equal(first.isError, undefined);
    const [line, ...rest] = textContent(again).split("\n");
    assert.match(line!, /a1/);
    assert.match(line!, /not (run|performed|sent) again/i);
    assert.equal(rest.join("\n"), textContent(first));
    assert.equal(again.structuredContent, undefined);
    assert.equal(again.isError, first.isError);
  } finally {
    await harness.close();
  }
});

test("a replay keeps a failure's sent and outcome as they were (partial), and its error text after the replay line", async () => {
  const partial = { code: "input_failed", message: "Lost the foreground after character 3 of 5.", data: { input_sent: true, input_partial: true } };
  const harness = await connectServer(options({}, { type_text: [{ error: partial }, { result: {} }] }));
  try {
    const first = await call(harness, TYPE({ action_id: "p1" }));
    const again = await call(harness, TYPE({ action_id: "p1" }));
    assert.equal(await inputRequests(harness, "type_text"), 1);
    assert.equal(first.isError, true);
    assert.equal(again.isError, true);
    assert.deepEqual(again.structuredContent, { sent: true, outcome: "partial", replayed: true });
    assert.equal(textContent(again).split("\n").slice(1).join("\n"), textContent(first));
  } finally {
    await harness.close();
  }
});

test("an unknown outcome is kept too: the resend is replayed, not sent again", async () => {
  const unknown = { code: "input_failed", message: "The app did not respond; it may still perform the action later." };
  const harness = await connectServer(options({}, { press_key: [{ error: unknown }, { result: {} }] }));
  try {
    const press = { name: "computer_press_key", arguments: { window_id: "5", key: "Return", action_id: "u1" } };
    await call(harness, press);
    const again = await call(harness, press);
    assert.equal(await inputRequests(harness, "press_key"), 1);
    assert.deepEqual(again.structuredContent, { sent: true, outcome: "unknown", replayed: true });
  } finally {
    await harness.close();
  }
});

// Live finding L1 (Claude Code 2.1.334): the model sees only the structuredContent of a success that has
// one, and only the text of an error. So a replay of a success without facts has no structuredContent
// (its text, the replay line and the original text, is what the model gets), and a replay of a result
// that has one adds `replayed: true` to it.
test("a replay of a success without facts has no structuredContent: its text is the replay line, then the original text", async () => {
  const harness = await connectServer(options({}, { type_text: [{ result: {} }, { result: {} }] }));
  try {
    const first = await call(harness, TYPE({ action_id: "t1" }));
    const again = await call(harness, TYPE({ action_id: "t1" }));
    assert.equal(first.structuredContent, undefined);
    assert.equal(again.structuredContent, undefined);
    assert.equal("structuredContent" in again, false);
    const [line, ...rest] = textContent(again).split("\n");
    assert.match(line!, /^Replay: .*t1/);
    assert.equal(rest.join("\n"), textContent(first));
  } finally {
    await harness.close();
  }
});

test("a replay of a failure keeps its structuredContent and adds replayed: true, its text still ends with the sent and outcome line", async () => {
  const unknown = { code: "input_failed", message: "The app did not respond; it may still perform the action later." };
  const harness = await connectServer(options({}, { type_text: [{ error: unknown }, { result: {} }] }));
  try {
    const first = await call(harness, TYPE({ action_id: "f1" }));
    const again = await call(harness, TYPE({ action_id: "f1" }));
    assert.equal(again.isError, true);
    assert.deepEqual(again.structuredContent, { sent: true, outcome: "unknown", replayed: true });
    const lines = textContent(again).split("\n");
    assert.match(lines[0]!, /^Replay: /);
    assert.match(lines.at(-1)!, /^sent: true, outcome: unknown\b/);
    assert.equal(lines.slice(1).join("\n"), textContent(first));
  } finally {
    await harness.close();
  }
});

// Action-id follow-up 03: a success's structuredContent carries its whole text as `text`. A replay of
// one gets a `text` made from the replayed text (replay line first), not the stored one again.
test("a replay of a success with structuredContent has text starting with the replay line, then the first text once, and replayed: true", async () => {
  const tree = { result: { tree_id: "t1-aaaaa", window_title: "Demo", elements: [{ depth: 0, index: 1, role: "button", name: "OK", bounds: { x: 10, y: 40, width: 60, height: 20 }, states: [], actions: ["click", "invoke"] }] } };
  const harness = await connectServer(options({}, { get_ui_tree: [tree], click: [{ result: { action: "invoke", waited_for_idle_ms: 500 } }, { result: {} }] }));
  try {
    await call(harness, { name: "computer_get_ui_tree", arguments: { window_id: "5" } });
    const click = { name: "computer_click", arguments: { window_id: "5", element_index: 1, action_id: "s1" } };
    const first = await call(harness, click);
    const again = await call(harness, click);
    assert.equal(await inputRequests(harness, "click"), 1);
    assert.notEqual(first.isError, true, textContent(first));
    assert.deepEqual(first.structuredContent, { waited_for_idle_ms: 500, text: textContent(first) });
    assert.deepEqual(again.structuredContent, { waited_for_idle_ms: 500, replayed: true, text: textContent(again) });
    const [line, ...rest] = String(again.structuredContent?.text).split("\n");
    assert.match(line!, /^Replay: .*s1/);
    assert.equal(rest.join("\n"), textContent(first));
    const calls = await loggedCalls(harness, 3);
    for (const logged of calls) assert.equal("text" in logged, false, "the log never records the text");
  } finally {
    await harness.close();
  }
});

test("errors and successes without structuredContent are as they were: no text field is added", async () => {
  const unknown = { code: "input_failed", message: "The app did not respond; it may still perform the action later." };
  const harness = await connectServer(options({}, { type_text: [{ result: {} }, { error: unknown }] }));
  try {
    const plain = await call(harness, TYPE());
    assert.equal("structuredContent" in plain, false);
    const failed = await call(harness, TYPE());
    assert.equal(failed.isError, true);
    assert.deepEqual(failed.structuredContent, { sent: true, outcome: "unknown" });
  } finally {
    await harness.close();
  }
});

/** Ticket 135's two sessions on one lock folder: `idle` releases the lock when idle and `other` then takes it. */
async function lockedOut() {
  const lockDir = join(repoRoot(), "test-tmp", `action-id-lock-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  await mkdir(lockDir, { recursive: true });
  const first = { pid: 70011, startedAt: "2026-09-24T01:00:00.000Z" };
  const second = { pid: 70012, startedAt: "2026-09-24T02:00:00.000Z" };
  const idle = await connectServer({
    ...options({}, { type_text: [{ result: {} }, { result: {} }], process_info: [{ result: { alive: true, started_ms: Date.parse(second.startedAt) } }] }),
    lockDir,
    owner: first,
    lockIdleMs: 150,
  });
  const other = await connectServer({ ...options(), lockDir, owner: second });
  return { idle, other, lockDir };
}

test("a replay takes no lock, asks no approval and sends the helper nothing: another session holding the lock does not stop it", async () => {
  const { idle, other, lockDir } = await lockedOut();
  try {
    const first = await call(idle, TYPE({ action_id: "lk" }));
    assert.equal(first.isError, undefined, textContent(first));
    for (let attempt = 0; attempt < 250; attempt += 1) {
      if ((await readFile(join(lockDir, "session.lock"), "utf8").catch(() => null)) === null) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    const taken = await call(other, TYPE());
    assert.equal(taken.isError, undefined, textContent(taken));
    const requestsBefore = (await idle.requests()).length;
    const approvalsBefore = (await approvalEvents(idle)).length;
    const elicitationsBefore = idle.elicitations.length;
    const again = await call(idle, TYPE({ action_id: "lk" }));
    assert.equal(again.isError, undefined, textContent(again));
    assert.equal(isReplay(again), true, textContent(again));
    assert.equal((await idle.requests()).length, requestsBefore);
    assert.equal((await approvalEvents(idle)).length, approvalsBefore);
    assert.equal(idle.elicitations.length, elicitationsBefore);
    // Without the record, the same call is in_use: the lock really is the other session's.
    const blocked = await call(idle, TYPE({ action_id: "lk2" }));
    assert.equal(textContent(blocked).split("\n")[0], "in_use");
  } finally {
    await idle.close();
    await other.close();
  }
});

test("the same action_id with other parameters or another tool is action_id_reused: nothing is sent and the record is unchanged", async () => {
  const harness = await connectServer(options({}, { type_text: [{ result: {} }, { result: {} }], press_key: [{ result: {} }] }));
  try {
    const first = await call(harness, TYPE({ action_id: "r1" }));
    const requestsBefore = (await harness.requests()).length;
    const otherText = await call(harness, TYPE({ action_id: "r1", text: "bye" }));
    const otherTool = await call(harness, { name: "computer_press_key", arguments: { window_id: "5", key: "Return", action_id: "r1" } });
    for (const refused of [otherText, otherTool]) {
      assert.equal(refused.isError, true);
      assert.equal(textContent(refused).split("\n")[0], "action_id_reused");
      assert.deepEqual(refused.structuredContent, { sent: false, outcome: "not_performed" });
    }
    assert.equal((await harness.requests()).length, requestsBefore);
    // A different action_summary is the same call: it is replayed, and the record still holds the first result.
    const again = await call(harness, TYPE({ action_id: "r1", action_summary: "Type hello again" }));
    assert.equal(isReplay(again), true, textContent(again));
    assert.equal(textContent(again).split("\n").slice(1).join("\n"), textContent(first));
    assert.equal(await inputRequests(harness, "type_text"), 1);
  } finally {
    await harness.close();
  }
});

test("an action_id of the wrong format is invalid_params, nothing is sent, and the log does not record it", async () => {
  const harness = await connectServer(options({}, { type_text: [{ result: {} }] }));
  try {
    for (const bad of ["", "has space", "x".repeat(65), "dot.ted", "中文", 12]) {
      const refused = await call(harness, TYPE({ action_id: bad }));
      assert.equal(refused.isError, true, String(bad));
      assert.equal(textContent(refused).split("\n")[0], "invalid_params");
      assert.match(textContent(refused), /1 to 64/);
      assert.deepEqual(refused.structuredContent, { sent: false, outcome: "not_performed" });
    }
    assert.deepEqual(await harness.requests(), []);
    const ok = await call(harness, TYPE({ action_id: `${"x".repeat(62)}_-` }));
    assert.equal(ok.isError, undefined, textContent(ok));
    const calls = await readToolCalls(harness);
    assert.equal(calls.length, 7);
    for (const line of calls.slice(0, 6)) assert.equal("action_id" in line, false);
  } finally {
    await harness.close();
  }
});

test("a read tool takes no action_id: one it is given is ignored and the call runs each time", async () => {
  const captured = { image_base64: "QQ==", original_width: 80, original_height: 40, window_x: 0, window_y: 0, window_width: 80, window_height: 40 };
  const harness = await connectServer(options({}, { capture_window: [{ result: captured }, { result: captured }] }));
  try {
    const shot = { name: "computer_screenshot", arguments: { window_id: "5", action_id: "s1" } };
    const first = await call(harness, shot);
    const again = await call(harness, shot);
    assert.notEqual(first.isError, true, textContent(first));
    assert.notEqual(again.isError, true, textContent(again));
    assert.equal(again.structuredContent?.replayed, undefined);
    assert.equal(await inputRequests(harness, "capture_window"), 2);
    const tools = (await harness.client.listTools()).tools;
    for (const name of ["computer_screenshot", "computer_zoom", "computer_get_ui_tree", "computer_read_text", "computer_read_clipboard", "computer_list_windows", "computer_list_apps", "computer_wait", "computer_wait_for"]) {
      const tool = tools.find((entry) => entry.name === name);
      assert.equal("action_id" in (tool?.inputSchema.properties ?? {}), false, name);
    }
  } finally {
    await harness.close();
  }
});

test("a resend while the first call still runs waits for it and gets its result as a replay; the input is sent once", async () => {
  const harness = await connectServer(options({}, { type_text: [{ result: {}, delayMs: 400 }, { result: {} }] }));
  try {
    const firstCall = call(harness, TYPE({ action_id: "w1" }));
    await untilHelperGets(harness, "type_text");
    const again = await call(harness, TYPE({ action_id: "w1" }));
    const first = await firstCall;
    assert.equal(await inputRequests(harness, "type_text"), 1);
    assert.equal(isReplay(again), true, textContent(again));
    assert.equal(textContent(again).split("\n").slice(1).join("\n"), textContent(first));
  } finally {
    await harness.close();
  }
});

test("a resend that waits past the limit is action_in_progress (not_performed) and says not to redo it under a new id; the record stays", async () => {
  const harness = await connectServer({ ...options({}, { type_text: [{ result: {}, delayMs: 800 }, { result: {} }] }), actionIds: { waitMs: 100 } });
  try {
    const firstCall = call(harness, TYPE({ action_id: "t1" }));
    await untilHelperGets(harness, "type_text");
    const waited = await call(harness, TYPE({ action_id: "t1" }));
    assert.equal(waited.isError, true);
    const text = textContent(waited);
    assert.equal(text.split("\n")[0], "action_in_progress");
    assert.match(text, /may still be in progress/);
    assert.match(text, /new action_id/);
    assert.deepEqual(waited.structuredContent, { sent: false, outcome: "not_performed" });
    await firstCall;
    const later = await call(harness, TYPE({ action_id: "t1" }));
    assert.equal(isReplay(later), true);
    assert.equal(await inputRequests(harness, "type_text"), 1);
  } finally {
    await harness.close();
  }
});

test("a first call that performed nothing (not_performed) is not kept: the same action_id runs again", async () => {
  const refused = { code: "dialog_open", message: "The target window has an open dialog, so no input was sent." };
  const harness = await connectServer(options({}, { type_text: [{ error: refused }, { result: {} }] }));
  try {
    const first = await call(harness, TYPE({ action_id: "n1" }));
    assert.deepEqual(first.structuredContent, { sent: false, outcome: "not_performed" });
    const again = await call(harness, TYPE({ action_id: "n1" }));
    assert.equal(again.isError, undefined, textContent(again));
    assert.equal(again.structuredContent?.replayed, undefined);
    assert.equal(await inputRequests(harness, "type_text"), 2);
  } finally {
    await harness.close();
  }
});

test("app_changed is not_performed, so it is not kept either: the same action_id runs again", async () => {
  const changed = { code: "app_changed", message: "The window now belongs to C:\\Apps\\other.exe, not the approved app, so nothing was sent." };
  const harness = await connectServer(options({}, { type_text: [{ error: changed }, { result: {} }] }));
  try {
    const first = await call(harness, TYPE({ action_id: "c1" }));
    assert.equal(textContent(first).split("\n")[0], "app_changed");
    assert.deepEqual(first.structuredContent, { sent: false, outcome: "not_performed" });
    const again = await call(harness, TYPE({ action_id: "c1" }));
    assert.equal(again.isError, undefined, textContent(again));
    assert.equal(isReplay(again), false);
    assert.equal(await inputRequests(harness, "type_text"), 2);
  } finally {
    await harness.close();
  }
});

/** An approval question held open until the test answers it. */
function heldApproval() {
  let answer!: (value: { action: "accept"; content: Record<string, string> }) => void;
  const answered = new Promise<{ action: "accept"; content: Record<string, string> }>((resolve) => {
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
  };
}

test("a first call cancelled during its approval: the waiting resend gets its not_performed result, and a later resend runs without a new question", async () => {
  const held = heldApproval();
  const harness = await connectServer(options({ onElicit: held.onElicit }, { type_text: [{ result: {} }] }));
  try {
    const controller = new AbortController();
    const firstCall = harness.client.callTool(TYPE({ action_id: "c1" }), undefined, { signal: controller.signal }).then(
      () => "returned",
      () => "rejected",
    );
    await held.questionShown;
    const waiting = call(harness, TYPE({ action_id: "c1" }));
    // Messages reach the server in order: once the ping is answered the resend is waiting.
    await harness.client.ping();
    controller.abort();
    await harness.client.ping();
    held.allow();
    assert.equal(await firstCall, "rejected");
    const waited = await waiting;
    assert.equal(waited.isError, true);
    assert.match(textContent(waited), /^Replay: .*c1/);
    assert.equal(textContent(waited).split("\n")[1], "cancelled_before_dispatch");
    assert.deepEqual(waited.structuredContent, { sent: false, outcome: "not_performed", replayed: true });
    assert.equal(await inputRequests(harness, "type_text"), 0);
    const later = await call(harness, TYPE({ action_id: "c1" }));
    assert.equal(later.isError, undefined, textContent(later));
    assert.equal(later.structuredContent?.replayed, undefined);
    assert.equal(await inputRequests(harness, "type_text"), 1);
    assert.equal(harness.elicitations.length, 1);
  } finally {
    await harness.close();
  }
});

test("a resend cancelled by its client while it waits stops waiting, sends nothing and logs cancelled_before_dispatch; the first call is unaffected", async () => {
  const harness = await connectServer(options({}, { type_text: [{ result: {}, delayMs: 500 }] }));
  try {
    const firstCall = call(harness, TYPE({ action_id: "cw" }));
    await untilHelperGets(harness, "type_text");
    const controller = new AbortController();
    const waiting = harness.client.callTool(TYPE({ action_id: "cw" }), undefined, { signal: controller.signal }).then(
      () => "returned",
      () => "rejected",
    );
    await harness.client.ping();
    controller.abort();
    assert.equal(await waiting, "rejected");
    const first = await firstCall;
    assert.equal(first.isError, undefined, textContent(first));
    const calls = await loggedCalls(harness, 2);
    const cancelled = calls.find((line) => line.result === "cancelled_before_dispatch");
    assert.equal(cancelled?.action_id, "cw");
    assert.equal(cancelled?.outcome, "not_performed");
    assert.equal(await inputRequests(harness, "type_text"), 1);
  } finally {
    await harness.close();
  }
});

test("records are kept 10 minutes: past that the same action_id runs again (an injected clock)", async () => {
  let clock = 1_000_000;
  const harness = await connectServer({ ...options({}, { type_text: [{ result: {} }, { result: {} }, { result: {} }] }), actionIds: { now: () => clock } });
  try {
    await call(harness, TYPE({ action_id: "k1" }));
    clock += 10 * 60_000 - 1;
    assert.equal(isReplay(await call(harness, TYPE({ action_id: "k1" }))), true);
    clock += 1;
    const expired = await call(harness, TYPE({ action_id: "k1" }));
    assert.equal(expired.structuredContent?.replayed, undefined);
    assert.equal(await inputRequests(harness, "type_text"), 2);
  } finally {
    await harness.close();
  }
});

test("past the most records the oldest goes first (a shortened limit); a new server remembers none", async () => {
  const handlers = { type_text: Array.from({ length: 5 }, () => ({ result: {} })) };
  const harness = await connectServer({ ...options({}, handlers), actionIds: { maxEntries: 2 } });
  try {
    for (const id of ["o1", "o2", "o3"]) await call(harness, TYPE({ action_id: id }));
    assert.equal(isReplay(await call(harness, TYPE({ action_id: "o3" }))), true);
    assert.equal(isReplay(await call(harness, TYPE({ action_id: "o2" }))), true);
    assert.equal((await call(harness, TYPE({ action_id: "o1" }))).structuredContent?.replayed, undefined);
    assert.equal(await inputRequests(harness, "type_text"), 4);
  } finally {
    await harness.close();
  }
  const restarted = await connectServer(options({}, { type_text: [{ result: {} }] }));
  try {
    assert.equal((await call(restarted, TYPE({ action_id: "o3" }))).structuredContent?.replayed, undefined);
    assert.equal(await inputRequests(restarted, "type_text"), 1);
  } finally {
    await restarted.close();
  }
});

test("the most-records limit never drops a call still running: its resend is replayed once it ends, and its input is sent once", async () => {
  const first = held();
  const handlers = { type_text: [first.step, { result: {} }], press_key: [{ result: {} }] };
  const harness = await connectServer({ ...options({}, handlers), actionIds: { maxEntries: 1 } });
  try {
    const firstCall = call(harness, TYPE({ action_id: "e1" }));
    await untilHelperGets(harness, "type_text");
    await call(harness, { name: "computer_press_key", arguments: { window_id: "5", key: "Return", action_id: "e2" } });
    await first.release();
    await firstCall;
    const again = await call(harness, TYPE({ action_id: "e1" }));
    assert.equal(isReplay(again), true, textContent(again));
    assert.equal(await inputRequests(harness, "type_text"), 1);
  } finally {
    await harness.close();
  }
});

test("past the most records with every record still running, none is dropped: a resend of the first waits for it", async () => {
  const first = held();
  const second = held();
  const handlers = { type_text: [first.step, { result: {} }], press_key: [second.step] };
  const harness = await connectServer({ ...options({}, handlers), actionIds: { maxEntries: 1 } });
  try {
    const firstCall = call(harness, TYPE({ action_id: "f1" }));
    await untilHelperGets(harness, "type_text");
    const secondCall = call(harness, { name: "computer_press_key", arguments: { window_id: "5", key: "Return", action_id: "f2" } });
    await untilHelperGets(harness, "press_key");
    const resend = call(harness, TYPE({ action_id: "f1" }));
    await first.release();
    await second.release();
    const again = await resend;
    await Promise.all([firstCall, secondCall]);
    assert.equal(isReplay(again), true, textContent(again));
    assert.equal(await inputRequests(harness, "type_text"), 1);
  } finally {
    await harness.close();
  }
});

test("tool_call log: a call with action_id has it and replayed: false; its replay writes its own line with replayed: true; a call without one has neither", async () => {
  const harness = await connectServer(options({}, { type_text: [{ result: {} }, { result: {} }] }));
  try {
    await call(harness, TYPE({ action_id: "g1", action_summary: "Type hello" }));
    await call(harness, TYPE({ action_id: "g1" }));
    await call(harness, TYPE());
    const calls = await loggedCalls(harness, 3);
    assert.equal(calls.length, 3);
    const [first, replay, plain] = calls;
    assert.equal(first?.action_id, "g1");
    assert.equal(first?.replayed, false);
    assert.equal(first?.result, "ok");
    assert.equal(replay?.action_id, "g1");
    assert.equal(replay?.replayed, true);
    assert.equal(replay?.result, "ok");
    assert.equal(replay?.tool, "computer_type_text");
    assert.equal(typeof replay?.duration_ms, "number");
    assert.ok((replay?.duration_ms as number) <= (first?.duration_ms as number) + 50);
    assert.equal("action_id" in plain!, false);
    assert.equal("replayed" in plain!, false);
  } finally {
    await harness.close();
  }
});

const ACTION_ID_TOOLS = [
  "computer_click",
  "computer_set_value",
  "computer_element_action",
  "computer_type_text",
  "computer_paste_text",
  "computer_press_key",
  "computer_scroll",
  "computer_drag",
  "computer_move_mouse",
  "computer_activate_window",
  "computer_launch_app",
];

test("each state-changing tool lists action_id with its format and says what it is for; batch steps do not take it", async () => {
  const harness = await connectServer(options());
  try {
    const tools = (await harness.client.listTools()).tools;
    for (const name of ACTION_ID_TOOLS) {
      const tool = tools.find((entry) => entry.name === name);
      const schema = (tool?.inputSchema.properties as Record<string, Record<string, unknown>> | undefined)?.action_id;
      assert.ok(schema, name);
      assert.equal(schema.type, "string");
      assert.equal(schema.pattern, "^[A-Za-z0-9_-]{1,64}$");
      assert.match(String(schema.description), /new action_id/);
      assert.match(String(schema.description), /resend/);
      assert.match(tool!.description ?? "", /action_id/, name);
    }
    const batch = tools.find((entry) => entry.name === "computer_batch");
    // Ticket 04: the batch has one action_id of its own (see action-id-batch.test.ts); its steps still take none.
    assert.equal(JSON.stringify((batch?.inputSchema.properties as Record<string, unknown>).steps).includes("action_id"), false);
  } finally {
    await harness.close();
  }
});
