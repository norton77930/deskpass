import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { SYSTEM_KEY_ENTRIES } from "../src/keys.ts";
import { connectServer } from "./harness.ts";

// Ticket 147: the descriptions of the tools with a delivery_mode say how to use background delivery
// (seam A: tools/list). Every tool, reason and result field they mention exists.

interface Listed {
  name: string;
  description?: string;
  inputSchema: { properties?: Record<string, { description?: string; enum?: string[] }> };
}

const BACKGROUND_TOOLS = ["computer_click", "computer_scroll", "computer_element_action", "computer_set_value"];
const FOREGROUND_ONLY_TOOLS = ["computer_type_text", "computer_press_key", "computer_drag", "computer_paste_text"];

/** The reasons a background_unavailable can carry, and the ones each background-capable tool can give. */
const REASONS_OF: Record<string, string[]> = {
  computer_click: ["needs_pointer", "no_click_pattern", "no_element_at_point", "minimized"],
  computer_scroll: ["no_scroll_pattern", "minimized"],
  computer_element_action: ["focus_needs_foreground", "minimized"],
  computer_set_value: ["minimized"],
};

/** The fields a background action's result carries, which the descriptions explain. */
const RESULT_FIELDS = ["foreground_restored", "restore_failed", "waited_for_idle_ms"];

async function listed(): Promise<Listed[]> {
  const harness = await connectServer();
  try {
    return (await harness.client.listTools()).tools as Listed[];
  } finally {
    await harness.close();
  }
}

function describe(tool: Listed | undefined): string {
  assert.ok(tool, "tool is listed");
  return tool.description ?? "";
}

test("action-id follow-up 03: the tools whose success can carry structuredContent say it then has the whole text as its text field", async () => {
  const tools = await listed();
  for (const name of [...BACKGROUND_TOOLS, "computer_wait_for"]) {
    assert.match(describe(tools.find((tool) => tool.name === name)), /structuredContent[^.]*\btext\b[^.]*whole text/, name);
  }
});

test("ticket 147: a background-capable tool says its default, background_unavailable and its reasons, and the foreground retry", async () => {
  const tools = await listed();
  for (const name of BACKGROUND_TOOLS) {
    const text = describe(tools.find((tool) => tool.name === name));
    assert.match(text, /delivery_mode[^.]*defaults? to "?background/i, `${name}: default`);
    assert.match(text, /background_unavailable/, name);
    for (const reason of REASONS_OF[name] ?? []) assert.match(text, new RegExp(`\\b${reason}\\b`), `${name}: ${reason}`);
    assert.match(text, /nothing was sent/i, `${name}: what a refusal means`);
    assert.match(text, /use background first/i, name);
    assert.match(text, /only the refused action[^.]*delivery_mode: "foreground"/i, `${name}: redo only the refused action`);
    assert.match(text, /then (keep using|use) background/i, `${name}: back to background after the retry`);
  }
});

test("ticket 147: click and element_action say Invoke is not a real click and to confirm with a screenshot; set_value does not", async () => {
  const tools = await listed();
  for (const name of ["computer_click", "computer_element_action"]) {
    const text = describe(tools.find((tool) => tool.name === name));
    assert.match(text, /Invoke is not a real click/, name);
    assert.match(text, /screenshot/i, name);
    assert.match(text, /nothing changed[^.]*foreground/i, `${name}: redo in foreground`);
  }
  assert.doesNotMatch(describe(tools.find((tool) => tool.name === "computer_set_value")), /Invoke is not a real click|nothing changed/);
});

test("ticket 147: a background-capable tool explains foreground_restored, restore_failed and waited_for_idle_ms", async () => {
  const tools = await listed();
  for (const name of BACKGROUND_TOOLS) {
    const text = describe(tools.find((tool) => tool.name === name));
    assert.match(text, /foreground_restored[^.]*needs no handling/i, `${name}: foreground_restored`);
    assert.match(text, /restore_failed[^.]*action was done[^.]*user's window[^.]*do not redo/i, `${name}: restore_failed`);
    assert.match(text, /waited_for_idle_ms[^.]*waiting for the user to stop/i, `${name}: waited_for_idle_ms`);
  }
});

test("ticket 147: a background-capable tool says the user's switch turns background actions into foreground ones", async () => {
  const tools = await listed();
  for (const name of BACKGROUND_TOOLS) {
    assert.match(describe(tools.find((tool) => tool.name === name)), /turned (background operation|it) off[^.]*foreground/i, name);
  }
});

test("ticket 147: a foreground-only tool says its default and that background is refused with tool_needs_foreground", async () => {
  const tools = await listed();
  for (const name of FOREGROUND_ONLY_TOOLS) {
    const tool = tools.find((candidate) => candidate.name === name);
    const text = describe(tool);
    assert.match(text, /delivery_mode[^.]*defaults? to "?foreground/i, `${name}: default`);
    assert.match(text, /"background" is refused with background_unavailable/, name);
    assert.match(text, /\btool_needs_foreground\b/, name);
    assert.match(text, /nothing is sent/i, name);
    assert.match(String(tool?.inputSchema.properties?.delivery_mode?.description), /Defaults to "foreground"/, name);
  }
});

test("set-value-trust ticket 06: computer_set_value and computer_batch describe the brief read-back wait, read_back_matches and the batch stop", async () => {
  const tools = await listed();
  const setValue = describe(tools.find((tool) => tool.name === "computer_set_value"));
  assert.match(setValue, /read again briefly/);
  assert.match(setValue, /read_back_matches \(true or false; absent for a password field/);
  assert.match(setValue, /success with a warning, not an error, when the tool is called alone/);
  assert.match(setValue, /computer_batch the step fails with read_back_mismatch and the batch stops/);
  const batch = describe(tools.find((tool) => tool.name === "computer_batch"));
  assert.match(batch, /set_value step whose field still reads differently after a brief re-read also fails, with read_back_mismatch \(sent: true, outcome: unknown\)/);
  assert.match(batch, /later steps are not run/);
  // Only a batch step has the code; no other tool names it.
  const naming = tools.filter((tool) => /read_back_mismatch/.test(tool.description ?? "")).map((tool) => tool.name);
  assert.deepEqual(naming.sort(), ["computer_batch", "computer_set_value"]);
  // The fields exist in the server's source: the description cannot name what the server no longer returns.
  const server = await readFile(new URL("../src/server.ts", import.meta.url), "utf8");
  assert.match(server, /read_back_matches: matches/);
  assert.match(server, /const READ_BACK_MISMATCH = "read_back_mismatch"/);
});

test("set-value-trust ticket 08: computer_set_value says a File Explorer rename needs no select and changes the user's selection", async () => {
  const tools = await listed();
  const setValue = describe(tools.find((tool) => tool.name === "computer_set_value"));
  assert.match(setValue, /rename a file in File Explorer[^.]*no select is needed first/);
  assert.match(setValue, /only selected one before writing, which changes the user's selection in that window/);
});

test("ticket 147: computer_batch says each step takes its tool's delivery_mode and a refused step stops the batch", async () => {
  const tools = await listed();
  const text = describe(tools.find((tool) => tool.name === "computer_batch"));
  assert.match(text, /delivery_mode/);
  assert.match(text, /background_unavailable/);
  assert.match(text, /stops the batch/i);
});

test("reference-gaps G1: computer_press_key says which combinations need the user's consent and to report a refusal, not retry", async () => {
  const text = describe((await listed()).find((tool) => tool.name === "computer_press_key"));
  assert.match(text, /Win key/);
  for (const entry of SYSTEM_KEY_ENTRIES) assert.ok(text.includes(entry), `the description names ${entry}`);
  assert.match(text, /consent in a Windows dialog/);
  assert.match(text, /for that app and that combination, for this session/);
  assert.match(text, /always allowed/);
  for (const refusal of ["approval_declined", "approval_refused_earlier", "approval_unavailable"]) assert.ok(text.includes(refusal), refusal);
  assert.match(text, /report that to the user instead of retrying/i);
});

test("reference-gaps G1: computer_click and computer_drag say that holding the Win key needs the same consent", async () => {
  for (const name of ["computer_click", "computer_drag"]) {
    const text = describe((await listed()).find((tool) => tool.name === name));
    assert.match(text, /win in modifiers/, name);
    assert.match(text, /consent in a Windows dialog/, name);
    assert.match(text, /computer_press_key/, name);
    for (const refusal of ["approval_declined", "approval_refused_earlier", "approval_unavailable"]) assert.ok(text.includes(refusal), `${name}: ${refusal}`);
    assert.match(text, /report that to the user instead of retrying/i, name);
  }
  assert.match(describe((await listed()).find((tool) => tool.name === "computer_click")), /asked only in the foreground/, "the background refusal comes first, and shows no dialog");
});

test("ticket 147: the descriptions mention only tools, parameters, reasons and result fields that exist", async () => {
  const tools = await listed();
  const delivery = await readFile(new URL("../src/delivery.ts", import.meta.url), "utf8");
  const server = await readFile(new URL("../src/server.ts", import.meta.url), "utf8");

  const union = /export type BackgroundUnavailableReason =([^;]+);/.exec(delivery)?.[1] ?? "";
  const reasons = [...union.matchAll(/"([a-z_]+)"/g)].map((match) => match[1] as string);
  assert.ok(reasons.length >= 6, `reasons read from src/delivery.ts: ${reasons.join(", ")}`);
  for (const name of Object.keys(REASONS_OF)) for (const reason of REASONS_OF[name] ?? []) assert.ok(reasons.includes(reason), `${name}: ${reason} is a reason`);

  for (const field of RESULT_FIELDS) assert.match(server, new RegExp(`structuredContent[^\\n]*\\b${field}\\b`), `${field} is a field of a result`);

  const toolNames = new Set(tools.map((tool) => tool.name));
  const parameters = new Set<string>();
  const values = new Set<string>();
  for (const tool of tools) {
    for (const [name, schema] of Object.entries(tool.inputSchema.properties ?? {})) {
      parameters.add(name);
      for (const value of schema.enum ?? []) values.add(value);
    }
  }
  const known = new Set<string>([...parameters, ...values, ...reasons, ...RESULT_FIELDS, "background_unavailable", ...[...toolNames].map((name) => name.slice("computer_".length))]);

  const texts: [string, string][] = [];
  for (const name of [...BACKGROUND_TOOLS, ...FOREGROUND_ONLY_TOOLS, "computer_batch"]) {
    const tool = tools.find((candidate) => candidate.name === name);
    texts.push([name, describe(tool)]);
    texts.push([`${name} delivery_mode`, tool?.inputSchema.properties?.delivery_mode?.description ?? ""]);
  }
  for (const [where, whole] of texts) {
    // Only the sentences about delivery: the rest of a description is older text other tests pin.
    const text = whole.split(/(?<=\.)\s+/).filter((sentence) => /delivery_mode|background|foreground/i.test(sentence)).join(" ");
    for (const token of text.match(/\b[a-z]+(?:_[a-z]+)+\b/g) ?? []) {
      if (token.startsWith("computer_")) assert.ok(toolNames.has(token), `${where}: tool ${token} exists`);
      else assert.ok(known.has(token), `${where}: unknown identifier ${token}`);
    }
    for (const match of text.matchAll(/delivery_mode: "([^"]*)"/g)) assert.ok(["background", "foreground"].includes(match[1] as string), `${where}: delivery_mode value ${match[1]}`);
    for (const reason of text.match(/\b(?:needs_pointer|no_click_pattern|no_element_at_point|focus_needs_foreground|minimized|tool_needs_foreground)\b/g) ?? []) {
      assert.ok(reasons.includes(reason), `${where}: reason ${reason} exists`);
    }
  }
  assert.deepEqual([...values].filter((value) => value === "background" || value === "foreground").sort(), ["background", "foreground"]);
});
