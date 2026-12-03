import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { connectServer, textContent, type FakeHandler, type Harness, type HarnessOptions } from "./harness.ts";

// Ticket 01 of action-id-idempotency: a failed state-changing call (and the failed step of a batch)
// says in `structuredContent` whether input was sent (`sent`) and what to make of it (`outcome`:
// not_performed, partial, unknown). Seam: the MCP client, the server and the scripted helper.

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

const failing = (method: string, error: FakeHandler["error"]): HarnessOptions => ({
  elicitation: "form",
  script: { handlers: { get_window: windows(4), [method]: [{ error }] } },
});

async function call(options: HarnessOptions, name: string, args: Record<string, unknown>) {
  const harness = await connectServer(options);
  try {
    const result = (await harness.client.callTool({ name, arguments: args })) as Result;
    return { harness, result };
  } catch (error) {
    await harness.close();
    throw error;
  }
}

async function toolCalls(harness: Harness): Promise<Record<string, unknown>[]> {
  await harness.finish();
  const day = new Date();
  const name = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}.jsonl`;
  const raw = await readFile(join(harness.dir, "logs", name), "utf8");
  return raw
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .filter((event) => event.event === "tool_call");
}

const NOT_SENT = { sent: false, outcome: "not_performed" };
const PARTIAL = { sent: true, outcome: "partial" };
const UNKNOWN = { sent: true, outcome: "unknown" };

const TYPE = ["computer_type_text", { window_id: "5", text: "hello" }, "type_text"] as const;
const PRESS = ["computer_press_key", { window_id: "5", key: "Return" }, "press_key"] as const;

// One helper answer per row: what the single tool and the batch step must label it.
const HELPER_FAILURES: [string, typeof TYPE | typeof PRESS, NonNullable<FakeHandler["error"]>, Record<string, unknown>][] = [
  ["dialog_open before any input", TYPE, { code: "dialog_open", message: "The target window has an open dialog, so no input was sent." }, NOT_SENT],
  ["target_obscured before any input", TYPE, { code: "target_obscured", message: "The point is covered, so no input was sent." }, NOT_SENT],
  ["offscreen before any input", PRESS, { code: "offscreen", message: "Off screen, so no input was sent." }, NOT_SENT],
  ["password_field before any input", TYPE, { code: "password_field", message: "A password field, so no input was sent.", data: { input_sent: false } }, NOT_SENT],
  ["input_failed the helper marks as not sent", TYPE, { code: "input_failed", message: "Not in front, so no input was sent.", data: { input_sent: false } }, NOT_SENT],
  ["input_failed after part of the input (foreground taken midway)", TYPE, { code: "input_failed", message: "Lost the foreground after character 3 of 5.", data: { input_sent: true, input_partial: true } }, PARTIAL],
  ["password_field after part of the typing", TYPE, { code: "password_field", message: "Focus moved into a password field after character 4 of 10.", data: { input_sent: true, input_partial: true } }, PARTIAL],
  ["input_failed with the sent mark but no partial mark (a paste the target did not read)", PRESS, { code: "input_failed", message: "Ctrl+V was sent, but the target did not read it.", data: { input_sent: true } }, UNKNOWN],
  ["input_failed without any mark (an app that did not answer UI Automation)", PRESS, { code: "input_failed", message: "The app did not respond; it may still perform the action later." }, UNKNOWN],
  ["interrupted after the input", PRESS, { code: "interrupted", message: "Input stopped before it finished." }, UNKNOWN],
];

for (const [label, [tool, args, method], error, expected] of HELPER_FAILURES) {
  test(`outcome: ${label} is ${expected.outcome} with sent: ${expected.sent}, the helper's text first and the outcome line last`, async () => {
    const { harness, result } = await call(failing(method, error), tool, args);
    try {
      assert.equal(result.isError, true);
      // The text is the helper's message as before (the server words a password_field and an interrupted its own way).
      if (error.code === "input_failed" || error.code === "dialog_open" || error.code === "target_obscured" || error.code === "offscreen") {
        assert.ok(textContent(result).startsWith(`${error.code}\n${error.message}\nsent: ${expected.sent}, outcome: ${expected.outcome} - `), textContent(result));
      } else {
        assert.equal(textContent(result).split(/\r?\n/)[0], error.code);
      }
      assert.deepEqual(result.structuredContent, expected);
    } finally {
      await harness.close();
    }
  });

  test(`outcome: the batch step that fails with ${label} carries the same sent and outcome as its text`, async () => {
    const { harness, result } = await call(failing(method, error), "computer_batch", { steps: [{ action: "wait", seconds: 0.1 }, { action: method, ...args }] });
    try {
      assert.equal(result.isError, true);
      assert.match(textContent(result), new RegExp(`\\[2\\] ${method}: ${error.code} \\(sent: ${expected.sent}, outcome: ${expected.outcome}\\) `));
      assert.deepEqual(result.structuredContent, { steps: [{ step: 2, action: method, code: error.code, ...expected }] });
    } finally {
      await harness.close();
    }
  });
}

test("outcome: a helper that dies during the input is unknown, sent: true", async () => {
  const { harness, result } = await call(
    { elicitation: "form", script: { handlers: { get_window: windows(2), type_text: [{ exit: true, stderr: "helper went away" }] } } },
    TYPE[0],
    TYPE[1],
  );
  try {
    assert.equal(textContent(result).split(/\r?\n/)[0], "helper_crashed");
    assert.deepEqual(result.structuredContent, UNKNOWN);
  } finally {
    await harness.close();
  }
});

test("outcome: a helper request that times out after reaching the helper is unknown, sent: true", { timeout: 25_000 }, async () => {
  const { harness, result } = await call(
    { elicitation: "form", script: { handlers: { get_window: windows(2), press_key: [{ delayMs: 11_000, result: {} }] } } },
    PRESS[0],
    PRESS[1],
  );
  try {
    assert.equal(textContent(result).split(/\r?\n/)[0], "helper_timeout");
    assert.deepEqual(result.structuredContent, UNKNOWN);
  } finally {
    await harness.close();
  }
});

test("outcome: a refusal before anything is sent is not_performed: approval declined, invalid_params, background_unavailable", async () => {
  const declined = await call({ elicitation: "form", onElicit: () => ({ action: "decline" }), script: { handlers: { get_window: windows(1) } } }, TYPE[0], TYPE[1]);
  try {
    assert.equal(textContent(declined.result).split(/\r?\n/)[0], "approval_declined");
    assert.deepEqual(declined.result.structuredContent, NOT_SENT);
    // The message says to report to the user instead of retrying, so the outcome line gives no advice that contradicts it.
    assert.doesNotMatch(textContent(declined.result), /can be repeated/);
    assert.equal(textContent(declined.result).split(/\r?\n/).at(-1), "sent: false, outcome: not_performed.");
    assert.deepEqual((await declined.harness.requests()).filter((entry) => (entry as { method?: string }).method === "type_text"), []);
  } finally {
    await declined.harness.close();
  }
  const invalid = await call({ elicitation: "form" }, "computer_press_key", { window_id: "5", key: "nosuchkey" });
  try {
    assert.equal(textContent(invalid.result).split(/\r?\n/)[0], "invalid_params");
    assert.deepEqual(invalid.result.structuredContent, NOT_SENT);
  } finally {
    await invalid.harness.close();
  }
  // background_unavailable keeps its own reason and recommended beside the labels.
  const background = await call({ elicitation: "form", script: { handlers: { get_window: windows(1) } } }, "computer_press_key", { window_id: "5", key: "Return", delivery_mode: "background" });
  try {
    assert.equal(textContent(background.result).split(/\r?\n/)[0], "background_unavailable");
    assert.deepEqual(background.result.structuredContent, { reason: "tool_needs_foreground", recommended: "foreground", ...NOT_SENT });
  } finally {
    await background.harness.close();
  }
});

test("outcome: the batch step refused with background_unavailable keeps reason and recommended and adds the labels", async () => {
  const { harness, result } = await call({ elicitation: "form", script: { handlers: { get_window: windows(2) } } }, "computer_batch", {
    steps: [
      { action: "type_text", window_id: "5", text: "hi" },
      { action: "press_key", window_id: "5", key: "Return", delivery_mode: "background" },
    ],
  });
  try {
    assert.deepEqual(result.structuredContent, {
      steps: [{ step: 2, action: "press_key", code: "background_unavailable", reason: "tool_needs_foreground", recommended: "foreground", ...NOT_SENT }],
    });
  } finally {
    await harness.close();
  }
});

test("outcome: a batch refused as a whole (a bad step) is not_performed", async () => {
  const { harness, result } = await call({ elicitation: "form" }, "computer_batch", { steps: [{ action: "type_text", window_id: "5" }] });
  try {
    assert.equal(textContent(result).split(/\r?\n/)[0], "invalid_params");
    assert.deepEqual(result.structuredContent, NOT_SENT);
  } finally {
    await harness.close();
  }
});

test("outcome: a success carries neither sent nor outcome, alone or in a batch", async () => {
  const single = await call({ elicitation: "form", script: { handlers: { get_window: windows(1) } } }, TYPE[0], TYPE[1]);
  try {
    assert.notEqual(single.result.isError, true);
    assert.equal(single.result.structuredContent?.sent, undefined);
    assert.equal(single.result.structuredContent?.outcome, undefined);
  } finally {
    await single.harness.close();
  }
  const batch = await call({ elicitation: "form", script: { handlers: { get_window: windows(1) } } }, "computer_batch", { steps: [{ action: "type_text", window_id: "5", text: "hi" }] });
  try {
    assert.notEqual(batch.result.isError, true);
    assert.equal(batch.result.structuredContent, undefined);
  } finally {
    await batch.harness.close();
  }
});

test("outcome: a failed read tool has neither sent nor outcome", async () => {
  const { harness, result } = await call(failing("list_windows", { code: "input_failed", message: "no luck", data: { input_sent: true } }), "computer_list_windows", {});
  try {
    assert.equal(result.isError, true);
    assert.equal(result.structuredContent, undefined);
  } finally {
    await harness.close();
  }
});

test("outcome: the state-changing tools and the batch say in their description what outcome means; the read tools do not mention it", async () => {
  const harness = await connectServer();
  try {
    const { tools } = await harness.client.listTools();
    const acting = ["activate_window", "click", "set_value", "element_action", "type_text", "paste_text", "press_key", "scroll", "drag", "move_mouse", "launch_app", "batch"];
    for (const tool of tools) {
      const text = tool.description ?? "";
      if (acting.includes(tool.name.slice("computer_".length))) {
        assert.match(text, /\boutcome\b/, tool.name);
        for (const word of ["not_performed", "partial", "unknown", "sent"]) assert.match(text, new RegExp(`\\b${word}\\b`), `${tool.name}: ${word}`);
      } else {
        assert.doesNotMatch(text, /\boutcome\b/, tool.name);
      }
    }
    assert.equal(tools.filter((tool) => /\boutcome\b/.test(tool.description ?? "")).length, acting.length);
  } finally {
    await harness.close();
  }
});

test("outcome: the tool_call log has the outcome of a failure, none for a success or a failed read, and never the typed text", async () => {
  const secret = "Hunter2-TYPED-SECRET-91";
  const harness = await connectServer({
    elicitation: "form",
    script: {
      handlers: {
        get_window: windows(5),
        type_text: [{ result: {} }, { error: { code: "input_failed", message: "Lost the foreground after character 3 of 5.", data: { input_sent: true, input_partial: true } } }],
        press_key: [{ error: { code: "dialog_open", message: "A dialog is open, so no input was sent." } }],
        list_windows: [{ error: { code: "input_failed", message: "no luck" } }],
      },
    },
  });
  try {
    await harness.client.callTool({ name: "computer_type_text", arguments: { window_id: "5", text: secret } });
    await harness.client.callTool({ name: "computer_type_text", arguments: { window_id: "5", text: secret } });
    await harness.client.callTool({ name: "computer_list_windows", arguments: {} });
    await harness.client.callTool({ name: "computer_batch", arguments: { steps: [{ action: "press_key", window_id: "5", key: "Return" }] } });
    const events = await toolCalls(harness);
    assert.deepEqual(
      events.map((event) => [event.tool, event.step, event.result, event.outcome]),
      [
        ["computer_type_text", null, "ok", undefined],
        ["computer_type_text", null, "input_failed", "partial"],
        ["computer_list_windows", null, "input_failed", undefined],
        ["computer_press_key", 1, "dialog_open", "not_performed"],
        ["computer_batch", null, "dialog_open", "not_performed"],
      ],
    );
    const files = await readdir(join(harness.dir, "logs"));
    const raw = (await Promise.all(files.map((file) => readFile(join(harness.dir, "logs", file), "utf8")))).join("\n");
    assert.equal(raw.includes(secret), false);
  } finally {
    await harness.close();
  }
});

// Live finding L1 (Claude Code 2.1.334): for an isError result the model sees only the text, so the
// labels of a failure are also in the text: the last line of a single tool's failure, and the step's
// own line in a batch. The structuredContent stays as it was for other clients.
const OUTCOME_LINES: [string, typeof TYPE | typeof PRESS, NonNullable<FakeHandler["error"]>, RegExp][] = [
  ["not_performed", TYPE, { code: "dialog_open", message: "The target window has an open dialog, so no input was sent." }, /^sent: false, outcome: not_performed\b.*nothing was sent; the call can be repeated\.$/],
  [
    "partial",
    TYPE,
    { code: "input_failed", message: "Lost the foreground after character 3 of 5.", data: { input_sent: true, input_partial: true } },
    /^sent: true, outcome: partial\b.*only part of the input was sent; look at the window before acting again\.$/,
  ],
  ["unknown", PRESS, { code: "input_failed", message: "The app did not respond; it may still perform the action later." }, /^sent: true, outcome: unknown\b.*what it did is not known; look at the window before acting again\.$/],
];

for (const [outcome, [tool, args, method], error, line] of OUTCOME_LINES) {
  test(`outcome: a ${outcome} failure's text ends with the sent and outcome line, and structuredContent is as before`, async () => {
    const { harness, result } = await call(failing(method, error), tool, args);
    try {
      const lines = textContent(result).split(/\r?\n/);
      assert.equal(lines.slice(0, 2).join("\n"), `${error.code}\n${error.message}`);
      assert.equal(lines.length, 3);
      assert.match(lines[2]!, line);
      assert.equal((result.structuredContent as { outcome: string }).outcome, outcome);
    } finally {
      await harness.close();
    }
  });

  test(`outcome: the batch line of a step that fails ${outcome} shows sent and outcome`, async () => {
    const { harness, result } = await call(failing(method, error), "computer_batch", { steps: [{ action: method, ...args }] });
    try {
      const sent = outcome !== "not_performed";
      assert.match(textContent(result), new RegExp(`\\[1\\] ${method}: ${error.code} \\(sent: ${sent}, outcome: ${outcome}\\) `));
    } finally {
      await harness.close();
    }
  });
}

test("outcome: a read tool's failure is not labelled in its text", async () => {
  const { harness, result } = await call({ elicitation: "form", script: { handlers: { get_window: [{ error: { code: "window_not_found", message: "The window is no longer open." } }] } } }, "computer_screenshot", { window_id: "9" });
  try {
    assert.equal(result.isError, true);
    assert.doesNotMatch(textContent(result), /outcome/);
  } finally {
    await harness.close();
  }
});
