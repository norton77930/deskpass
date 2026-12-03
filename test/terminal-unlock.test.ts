import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFile, rm, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { ASK_USER_DIALOG_MS } from "../src/config.ts";
import { approvalAnswers, connectServer, textContent, unlabelledText, type FakeHandler, type Harness } from "./harness.ts";

// Terminal-unlock ticket 01: a valid unlock record in unlocks.json (beside grants.json, signed
// with the same helper key and generation rules, never read by an older Deskpass) moves the Store
// Windows Terminal from the built-in blocked tier to high: asked through the helper's dialog only,
// Refuse or Allow once. Without one, its blocked_app says the user can unlock it on the settings
// page. Seam: the MCP client, the server and the scripted helper, which signs with a fixed test
// key; the tests write unlocks.json themselves (no settings page in this ticket).

/** The fake helper's key (test/fake-helper.mjs `GRANT_KEY`). Test-only HMAC key, not a real key. */
const FAKE_GRANT_KEY = "0f1e2d3c4b5a69788796a5b4c3d2e1f000112233445566778899aabbccddeeff";

const WT_FAMILY = "Microsoft.WindowsTerminal_8wekyb3d8bbwe";
const WT_KEY = "package:microsoft.windowsterminal_8wekyb3d8bbwe";
// A version no machine has: the server keeps an identity only for a file it can stat (IdentityCache),
// so with a real install at this path a test would pass on that machine alone (ticket 168).
const WT_PATH = "C:\\Program Files\\WindowsApps\\Microsoft.WindowsTerminal_0.0.0.0_x64__8wekyb3d8bbwe\\WindowsTerminal.exe";
const MICROSOFT = "C=US, S=Washington, L=Redmond, O=Microsoft Corporation, CN=Microsoft Corporation";

const windowOf = (app: string, name: string, extra: Record<string, unknown> = {}) => ({
  window_id: "5",
  app,
  app_name: name,
  title: name,
  minimized: false,
  elevated: false,
  x: 0,
  y: 0,
  width: 200,
  height: 100,
  pid: 4242,
  ...extra,
});
const terminal = windowOf(WT_PATH, "Windows Terminal");

const identityOf = (fileName: string, family?: string): FakeHandler => ({
  result: { signed: true, signer: MICROSOFT, file_name: fileName, original_name: fileName, ...(family === undefined ? {} : { package_family_name: family }) },
});
const wtIdentity = identityOf("windowsterminal.exe", WT_FAMILY);
const repeat = <T>(count: number, value: T): T[] => Array.from({ length: count }, () => value);
const allow: FakeHandler = { result: { answer: "allow" } };

type Entry = Record<string, string>;

function hmac(text: string): string {
  return createHmac("sha256", Buffer.from(FAKE_GRANT_KEY, "hex")).update(text, "utf8").digest("hex");
}

function canonical(fields: Record<string, unknown>): string {
  return JSON.stringify(Object.fromEntries(Object.entries(fields).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))));
}

function unlockOf(key: string, created_at = "2026-12-01T00:00:00.000Z"): Entry {
  const fields = { key, created_at };
  // Review fix (protocol 20): unlocks.json's kinds sign their kind's name too.
  return { ...fields, mac: hmac(canonical({ ...fields, kind: "unlock" })) };
}

/** An unlocks.json with its generation and file_mac over `{ version, generation, unlock_macs }`. */
function sealed(generation: number, unlocks: Entry[]) {
  const fields = { version: 1, generation, unlock_macs: unlocks.map((entry) => entry.mac) };
  return { version: 1, generation, unlocks, file_mac: hmac(canonical({ ...fields, kind: "unlock_file" })) };
}

let stamp = Date.parse("2026-12-01T00:00:00Z");

/**
 * Writes the case's unlocks.json (and the fake's key beside it), with a modification time of its
 * own. Review fix (rollback): as the settings server's write does, it raises the helper's floor to
 * the file's generation (the fake keeps it in `unlock-floor.fake`, test/fake-helper.mjs), unless
 * `floor: false` (something that can only write files).
 */
async function writeUnlocks(harness: Harness, content: unknown, { floor = true }: { floor?: boolean } = {}): Promise<void> {
  await writeFile(join(harness.dir, "grants.key"), FAKE_GRANT_KEY);
  const generation = (content as { generation?: unknown } | null)?.generation;
  if (floor && typeof generation === "number") {
    const floorFile = join(harness.dir, "unlock-floor.fake");
    const had = Number(await readFile(floorFile, "utf8").catch(() => "0"));
    await writeFile(floorFile, String(Math.max(had, generation)));
  }
  const file = join(harness.dir, "unlocks.json");
  await writeFile(file, typeof content === "string" ? content : JSON.stringify(content));
  stamp += 60_000;
  await utimes(file, new Date(stamp), new Date(stamp));
}

function typeText(harness: Harness) {
  return harness.client.callTool({ name: "computer_type_text", arguments: { window_id: "5", text: "x" } });
}

function code(result: { content?: unknown }): string {
  return textContent(result).split(/\r?\n/)[0] ?? "";
}

async function asks(harness: Harness): Promise<{ params?: Record<string, unknown> }[]> {
  return ((await harness.requests()) as { method?: string; params?: Record<string, unknown> }[]).filter((entry) => entry.method === "ask_user");
}

test("an unlocked Store Windows Terminal is asked through the helper's dialog only, without Always allow, even when the client declares elicitation; Allow once lasts the session", async () => {
  const harness = await connectServer({
    elicitation: "form",
    script: { handlers: { get_window: repeat(2, { result: terminal }), app_identity: repeat(2, wtIdentity), ask_user: [allow] } },
  });
  try {
    await writeUnlocks(harness, sealed(1, [unlockOf(WT_KEY)]));
    const first = await typeText(harness);
    assert.notEqual(first.isError, true, textContent(first));
    const second = await typeText(harness);
    assert.notEqual(second.isError, true, textContent(second));
    assert.equal(harness.elicitations.length, 0, "never through the client's elicitation");
    const asked = await asks(harness);
    assert.equal(asked.length, 1, "Allow once is remembered for the session");
    assert.deepEqual(asked[0]?.params, { kind: "approve_app", app_name: "Windows Terminal", app_path: WT_PATH, timeout_ms: ASK_USER_DIALOG_MS, allow_always: false });
    assert.deepEqual(await approvalAnswers(harness), [
      { channel: "dialog", answer: "allow_once" },
      { channel: "session", answer: "allow_once" },
    ]);
  } finally {
    await harness.close();
  }
});

test("an unlocked Store Windows Terminal whose dialog cannot be shown is not asked through the elicitation instead: approval_unavailable", async () => {
  const cannotShow: FakeHandler = { error: { code: "prompt_unavailable", message: "There is no interactive desktop." } };
  const harness = await connectServer({ elicitation: "form", script: { handlers: { get_window: [{ result: terminal }], app_identity: [wtIdentity], ask_user: [cannotShow] } } });
  try {
    await writeUnlocks(harness, sealed(1, [unlockOf(WT_KEY)]));
    assert.equal(code(await typeText(harness)), "approval_unavailable");
    assert.equal(harness.elicitations.length, 0);
    assert.deepEqual(await approvalAnswers(harness), [{ channel: "dialog", answer: "unavailable" }]);
  } finally {
    await harness.close();
  }
});

test("without an unlock record the Store Windows Terminal is blocked_app without asking, and the message says the user can unlock it on the settings page", async () => {
  const harness = await connectServer({ elicitation: "form", script: { handlers: { get_window: [{ result: terminal }], app_identity: [wtIdentity] } } });
  try {
    const result = await typeText(harness);
    assert.equal(code(result), "blocked_app", textContent(result));
    assert.match(textContent(result), /blocked tier \(it is a command shell or terminal/);
    assert.match(textContent(result), /The user can unlock it on the Deskpass settings page/);
    assert.equal((await asks(harness)).length + harness.elicitations.length, 0);
    assert.deepEqual(await approvalAnswers(harness), [{ channel: null, answer: "blocked" }]);
  } finally {
    await harness.close();
  }
});

test("the refusal of another blocked app does not mention unlocking: cmd.exe keeps its message", async () => {
  const cmd = windowOf("C:\\Windows\\System32\\cmd.exe", "Command Prompt");
  const harness = await connectServer({ elicitation: "form", script: { handlers: { get_window: [{ result: cmd }], app_identity: [identityOf("cmd.exe")] } } });
  try {
    await writeUnlocks(harness, sealed(1, [unlockOf(WT_KEY)]));
    const result = await typeText(harness);
    assert.equal(code(result), "blocked_app");
    assert.equal(
      unlabelledText(result).split(/\r?\n/).slice(1).join("\n"),
      "Command Prompt is in the blocked tier (it is a command shell or terminal, which can run any program), so it can never be operated or approved. Report this to the user instead of retrying.",
    );
  } finally {
    await harness.close();
  }
});

test("review fix: a process with the Store Windows Terminal's package identity whose executable is in another blocked group stays blocked though Windows Terminal is unlocked", async () => {
  const taskManager = windowOf("C:\\Program Files\\WindowsApps\\Microsoft.WindowsTerminal_1.12.10983.0_x64__8wekyb3d8bbwe\\taskmgr.exe", "Task Manager");
  const harness = await connectServer({ elicitation: "form", script: { handlers: { get_window: [{ result: taskManager }], app_identity: [identityOf("taskmgr.exe", WT_FAMILY)], ask_user: [allow] } } });
  try {
    await writeUnlocks(harness, sealed(1, [unlockOf(WT_KEY)]));
    const result = await typeText(harness);
    assert.equal(code(result), "blocked_app", textContent(result));
    assert.equal((await asks(harness)).length, 0);
  } finally {
    await harness.close();
  }
});

/** Today's events of `kinds` in the case's log, without their time and session. */
async function logged(harness: Harness, ...kinds: string[]): Promise<Record<string, unknown>[]> {
  const day = new Date();
  const name = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}.jsonl`;
  let raw = "";
  try {
    raw = await readFile(join(harness.dir, "logs", name), "utf8");
  } catch {
    return [];
  }
  return raw
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .filter((event) => kinds.includes(event.event as string))
    .map(({ time: _time, session: _session, ...rest }) => rest);
}

const PREVIEW_KEY = "package:microsoft.windowsterminalpreview_8wekyb3d8bbwe";

for (const [label, window, identity] of [
  ["a portable WindowsTerminal.exe (signed, no package)", windowOf("C:\\Tools\\terminal\\WindowsTerminal.exe", "Windows Terminal"), identityOf("windowsterminal.exe")],
  ["a renamed copy of WindowsTerminal.exe (known by its path)", windowOf("C:\\Tools\\MyTerm.exe", "MyTerm"), { result: { signed: true, signer: MICROSOFT, file_name: "myterm.exe", original_name: "WindowsTerminal.exe" } }],
  ["cmd.exe", windowOf("C:\\Windows\\System32\\cmd.exe", "Command Prompt"), identityOf("cmd.exe")],
  ["pwsh.exe", windowOf("C:\\Program Files\\PowerShell\\7\\pwsh.exe", "PowerShell"), identityOf("pwsh.exe")],
  ["conhost.exe", windowOf("C:\\Windows\\System32\\conhost.exe", "Console Window Host"), identityOf("conhost.exe")],
  [
    "the Store Windows Terminal Preview, even with an entry for its own key",
    windowOf("C:\\Program Files\\WindowsApps\\Microsoft.WindowsTerminalPreview_1.13.0.0_x64__8wekyb3d8bbwe\\WindowsTerminal.exe", "Windows Terminal Preview"),
    identityOf("windowsterminal.exe", "Microsoft.WindowsTerminalPreview_8wekyb3d8bbwe"),
  ],
] as const) {
  test(`an unlock of the Store Windows Terminal does not reach ${label}: blocked_app without asking`, async () => {
    const harness = await connectServer({ elicitation: "form", script: { handlers: { get_window: [{ result: window }], app_identity: [identity as FakeHandler], ask_user: [allow] } } });
    try {
      await writeUnlocks(harness, sealed(1, [unlockOf(WT_KEY), unlockOf(PREVIEW_KEY)]));
      const result = await typeText(harness);
      assert.equal(code(result), "blocked_app", textContent(result));
      assert.doesNotMatch(textContent(result), /unlock/i, "only the unlockable app is told it can be unlocked");
      assert.equal((await asks(harness)).length + harness.elicitations.length, 0);
    } finally {
      await harness.close();
    }
  });
}

const fileVoid = (reason: string) => ({ event: "unlock_invalid", entry: "file", key: null, reason });
const entryVoid = (reason: string) => ({ event: "unlock_invalid", entry: "unlock", key: WT_KEY, reason });

for (const [label, content, events, keyKept] of [
  ["an entry edited under its old MAC", () => sealed(1, [{ ...unlockOf(WT_KEY), created_at: "2026-12-02T00:00:00.000Z" }]), [entryVoid("bad_mac")], true],
  ["an entry added by hand after the file was signed", () => ({ ...sealed(1, []), unlocks: [unlockOf(WT_KEY)] }), [fileVoid("bad_mac")], true],
  ["a file without file_mac", () => ({ version: 1, generation: 1, unlocks: [unlockOf(WT_KEY)] }), [fileVoid("not_signed")], true],
  ["an entry without a MAC", () => sealed(1, [{ key: WT_KEY, created_at: "2026-12-01T00:00:00.000Z", mac: "" }]), [entryVoid("malformed")], true],
  ["an entry with a field too many", () => sealed(1, [{ ...unlockOf(WT_KEY), tier: "high" }]), [entryVoid("malformed")], true],
  ["a file that is not JSON", () => "{ not json", [fileVoid("unreadable")], true],
  ["a file of another version", () => ({ ...sealed(1, [unlockOf(WT_KEY)]), version: 2 }), [fileVoid("unreadable")], true],
  ["a file signed under a key that is gone", () => sealed(1, [unlockOf(WT_KEY)]), [fileVoid("key_lost")], false],
] as const) {
  test(`${label} unlocks nothing: the Store Windows Terminal is blocked, logged unlock_invalid`, async () => {
    const harness = await connectServer({ elicitation: "form", script: { handlers: { get_window: [{ result: terminal }], app_identity: [wtIdentity], ask_user: [allow] } } });
    try {
      await writeUnlocks(harness, content());
      if (!keyKept) await writeFile(join(harness.dir, "grants.key"), "not a key");
      const result = await typeText(harness);
      assert.equal(code(result), "blocked_app", textContent(result));
      assert.equal((await asks(harness)).length + harness.elicitations.length, 0);
      assert.deepEqual(await logged(harness, "unlock_invalid"), events);
    } finally {
      await harness.close();
    }
  });
}

test("a verified entry for a key not on the unlockable list is ignored and logged once; the Store Windows Terminal's own entry still counts", async () => {
  const harness = await connectServer({ elicitation: "form", script: { handlers: { get_window: repeat(2, { result: terminal }), app_identity: repeat(2, wtIdentity), ask_user: [allow] } } });
  try {
    await writeUnlocks(harness, sealed(1, [unlockOf("c:\\windows\\system32\\cmd.exe"), unlockOf(WT_KEY)]));
    assert.notEqual((await typeText(harness)).isError, true);
    assert.notEqual((await typeText(harness)).isError, true);
    assert.equal((await asks(harness)).length, 1);
    assert.deepEqual(await logged(harness, "unlock_invalid"), [{ event: "unlock_invalid", entry: "unlock", key: "c:\\windows\\system32\\cmd.exe", reason: "not_unlockable" }]);
  } finally {
    await harness.close();
  }
});

test("an unlock added while the server runs counts at its next check, and an older copy put back afterwards is a rollback that unlocks nothing", async () => {
  const harness = await connectServer({ elicitation: "form", script: { handlers: { get_window: repeat(3, { result: terminal }), app_identity: repeat(3, wtIdentity), ask_user: [allow] } } });
  try {
    await writeUnlocks(harness, sealed(1, []));
    assert.equal(code(await typeText(harness)), "blocked_app");
    await writeUnlocks(harness, sealed(2, [unlockOf(WT_KEY)]));
    assert.notEqual((await typeText(harness)).isError, true);
    assert.equal((await asks(harness)).length, 1);
    await writeUnlocks(harness, sealed(1, [unlockOf(WT_KEY)]));
    assert.equal(code(await typeText(harness)), "blocked_app");
    assert.deepEqual(await logged(harness, "unlock_invalid"), [fileVoid("rollback")]);
  } finally {
    await harness.close();
  }
});

test("review fix (rollback): an unlocking copy put back after a relock the running server never read is a rollback: blocked_app, though this session allowed it", async () => {
  const harness = await connectServer({ elicitation: "form", script: { handlers: { get_window: repeat(2, { result: terminal }), app_identity: repeat(2, wtIdentity), ask_user: [allow] } } });
  try {
    await writeUnlocks(harness, sealed(1, [unlockOf(WT_KEY)]));
    assert.notEqual((await typeText(harness)).isError, true);
    // The settings page relocks (generation 2); the server makes no check meanwhile.
    await writeUnlocks(harness, sealed(2, []));
    // Something that can only write files puts the unlocking copy back.
    await writeUnlocks(harness, sealed(1, [unlockOf(WT_KEY)]), { floor: false });
    const result = await typeText(harness);
    assert.equal(code(result), "blocked_app", textContent(result));
    assert.deepEqual(await logged(harness, "unlock_invalid"), [fileVoid("rollback")]);
  } finally {
    await harness.close();
  }
});

test("review fix (rollback, round 2): the unlocking copy put back with its original modification time (as a copy keeps it) is a rollback too, though the running server's reading of it is kept", async () => {
  const harness = await connectServer({ elicitation: "form", script: { handlers: { get_window: repeat(2, { result: terminal }), app_identity: repeat(2, wtIdentity), ask_user: [allow] } } });
  try {
    await writeUnlocks(harness, sealed(1, [unlockOf(WT_KEY)]));
    const written = new Date(stamp);
    assert.notEqual((await typeText(harness)).isError, true);
    await writeUnlocks(harness, sealed(2, []));
    // The same bytes and the same modification time: the server's kept reading matches the file.
    await writeUnlocks(harness, sealed(1, [unlockOf(WT_KEY)]), { floor: false });
    await utimes(join(harness.dir, "unlocks.json"), written, written);
    const result = await typeText(harness);
    assert.equal(code(result), "blocked_app", textContent(result));
    assert.deepEqual(await logged(harness, "unlock_invalid"), [fileVoid("rollback")]);
  } finally {
    await harness.close();
  }
});

test("review fix (rollback): while the helper cannot read the floor, a valid unlock counts for nothing: blocked_app, logged floor_unavailable once; once it can, the unlock counts", async () => {
  const noFloor: FakeHandler = { error: { code: "internal", message: "The unlock floor could not be read." } };
  const harness = await connectServer({
    elicitation: "form",
    script: { handlers: { get_window: repeat(3, { result: terminal }), app_identity: repeat(3, wtIdentity), unlock_floor: [noFloor, noFloor], ask_user: [allow] } },
  });
  try {
    await writeUnlocks(harness, sealed(1, [unlockOf(WT_KEY)]));
    for (let attempt = 0; attempt < 2; attempt += 1) assert.equal(code(await typeText(harness)), "blocked_app", "not unlocked while the floor is unknown");
    assert.notEqual((await typeText(harness)).isError, true, "asked again, and unlocked, once the floor is read");
    assert.deepEqual(await logged(harness, "unlock_invalid"), [fileVoid("floor_unavailable")]);
  } finally {
    await harness.close();
  }
});

test("a relock while the server runs blocks the next operation, even after Allow once in this session; so does a deleted file", async () => {
  const harness = await connectServer({ elicitation: "form", script: { handlers: { get_window: repeat(3, { result: terminal }), app_identity: repeat(3, wtIdentity), ask_user: [allow] } } });
  try {
    await writeUnlocks(harness, sealed(1, [unlockOf(WT_KEY)]));
    assert.notEqual((await typeText(harness)).isError, true);
    await writeUnlocks(harness, sealed(2, []));
    const relocked = await typeText(harness);
    assert.equal(code(relocked), "blocked_app");
    assert.match(textContent(relocked), /can unlock it on the Deskpass settings page/);
    await rm(join(harness.dir, "unlocks.json"));
    assert.equal(code(await typeText(harness)), "blocked_app", "a deleted file unlocks nothing");
    assert.deepEqual(await approvalAnswers(harness), [
      { channel: "dialog", answer: "allow_once" },
      { channel: null, answer: "blocked" },
      { channel: null, answer: "blocked" },
    ]);
  } finally {
    await harness.close();
  }
});

test("an unlocked Store Windows Terminal running as administrator is still refused as elevated_target", async () => {
  const elevated = windowOf(WT_PATH, "Windows Terminal", { elevated: true });
  const harness = await connectServer({ elicitation: "form", script: { handlers: { get_window: [{ result: elevated }], app_identity: [wtIdentity], ask_user: [allow] } } });
  try {
    await writeUnlocks(harness, sealed(1, [unlockOf(WT_KEY)]));
    assert.equal(code(await typeText(harness)), "elevated_target");
    assert.equal((await asks(harness)).length, 0);
  } finally {
    await harness.close();
  }
});

test("the user's raise to blocked still makes an unlocked Store Windows Terminal stricter", async () => {
  const raised = { key: WT_KEY, tier: "blocked", created_at: "2026-12-01T00:00:00.000Z" };
  const raisedMac = hmac(canonical(raised));
  const grantsFile = { version: 1, generation: 1, grants: [], raised: [{ ...raised, mac: raisedMac }], file_mac: hmac(canonical({ version: 1, generation: 1, grant_macs: [], raised_macs: [raisedMac] })) };
  const harness = await connectServer({ elicitation: "form", script: { handlers: { get_window: [{ result: terminal }], app_identity: [wtIdentity], ask_user: [allow] } } });
  try {
    await writeUnlocks(harness, sealed(1, [unlockOf(WT_KEY)]));
    await writeFile(join(harness.dir, "grants.json"), JSON.stringify(grantsFile));
    const result = await typeText(harness);
    assert.equal(code(result), "blocked_app");
    assert.match(textContent(result), /the user raised it to this tier on the settings page/);
    assert.equal((await asks(harness)).length, 0);
  } finally {
    await harness.close();
  }
});

// Terminal-unlock ticket 04: computer_launch_app and computer_list_apps go by the same effective
// tier as the approval check: an unlocked Store Windows Terminal launched by its uwp: app_id or by
// the full path of its executable under WindowsApps is asked like any high-risk app (the helper's
// dialog, Refuse or Allow once); while it is not unlocked both are blocked_app with the unlock hint;
// a name that does not resolve to its package identity (the wt alias) is blocked either way.

const WT_AUMID = `${WT_FAMILY}!App`;
const WT_APP_ID = `uwp:${WT_AUMID}`;
const launchedTerminal = { pid: 77, window: { window_id: "9", app: WT_PATH, app_name: "Windows Terminal", title: "Windows Terminal", minimized: false, elevated: false } };

function launch(harness: Harness, args: Record<string, unknown>) {
  return harness.client.callTool({ name: "computer_launch_app", arguments: args });
}

async function sent(harness: Harness, method: string): Promise<{ params?: Record<string, unknown> }[]> {
  return ((await harness.requests()) as { method?: string; params?: Record<string, unknown> }[]).filter((entry) => entry.method === method);
}

const launchForms = [
  ["its uwp: app_id from computer_list_apps", { app_id: WT_APP_ID }, { app: WT_PATH, aumid: WT_AUMID }],
  ["the full path of its executable under WindowsApps", { app: WT_PATH }, { app: WT_PATH }],
] as const;

for (const [label, args, launchParams] of launchForms) {
  test(`an unlocked Store Windows Terminal launched by ${label} is asked through the helper's dialog, Refuse or Allow once, and the new window is returned`, async () => {
    const harness = await connectServer({
      elicitation: "form",
      resolveApp: async (app) => app,
      script: { handlers: { resolve_app_id: [{ result: { app: WT_PATH, aumid: WT_AUMID } }], app_identity: repeat(4, wtIdentity), ask_user: [allow], launch_app: [{ result: launchedTerminal }] } },
    });
    try {
      await writeUnlocks(harness, sealed(1, [unlockOf(WT_KEY)]));
      const result = await launch(harness, args);
      assert.notEqual(result.isError, true, textContent(result));
      assert.match(textContent(result), /window_id: 9/);
      assert.equal(harness.elicitations.length, 0, "never through the client's elicitation");
      const asked = await asks(harness);
      assert.equal(asked.length, 1);
      assert.deepEqual(asked[0]?.params, { kind: "approve_app", app_name: "WindowsTerminal", app_path: WT_PATH, timeout_ms: ASK_USER_DIALOG_MS, allow_always: false });
      assert.deepEqual((await sent(harness, "launch_app")).map((entry) => entry.params), [launchParams]);
    } finally {
      await harness.close();
    }
  });

  test(`without an unlock record the Store Windows Terminal launched by ${label} is blocked_app, saying the user can unlock it on the settings page`, async () => {
    const harness = await connectServer({
      elicitation: "form",
      resolveApp: async (app) => app,
      script: { handlers: { resolve_app_id: [{ result: { app: WT_PATH, aumid: WT_AUMID } }], app_identity: repeat(4, wtIdentity), ask_user: [allow], launch_app: [{ result: launchedTerminal }] } },
    });
    try {
      await writeUnlocks(harness, sealed(1, []));
      const result = await launch(harness, args);
      assert.equal(code(result), "blocked_app", textContent(result));
      assert.match(textContent(result), /blocked tier \(it is a command shell or terminal/);
      assert.match(textContent(result), /The user can unlock it on the Deskpass settings page/);
      assert.equal((await asks(harness)).length + harness.elicitations.length, 0);
      assert.equal((await sent(harness, "launch_app")).length, 0);
    } finally {
      await harness.close();
    }
  });
}

test("computer_list_apps marks the Store Windows Terminal blocked until it is unlocked and again once it is relocked; the Preview is always blocked", async () => {
  const listed = [
    { app_id: WT_APP_ID, name: "Terminal", kind: "uwp", running: false },
    { app_id: "uwp:Microsoft.WindowsTerminalPreview_8wekyb3d8bbwe!App", name: "Terminal Preview", kind: "uwp", running: false },
  ];
  const harness = await connectServer({ script: { handlers: { list_apps: repeat(3, { result: { apps: listed, total: 2 } }) } } });
  const marks = async () => textContent(await harness.client.callTool({ name: "computer_list_apps", arguments: {} })).split("\n").map((line) => / blocked: true /.test(line));
  try {
    await writeUnlocks(harness, sealed(1, []));
    assert.deepEqual(await marks(), [true, true], "not unlocked");
    await writeUnlocks(harness, sealed(2, [unlockOf(WT_KEY)]));
    assert.deepEqual(await marks(), [false, true], "unlocked");
    await writeUnlocks(harness, sealed(3, []));
    assert.deepEqual(await marks(), [true, true], "relocked");
  } finally {
    await harness.close();
  }
});

const WT_ALIAS = "C:\\Users\\me\\AppData\\Local\\Microsoft\\WindowsApps\\wt.exe";

for (const unlocked of [true, false]) {
  for (const [label, args] of [
    ["wt", { app: "wt" }],
    ["wt.exe", { app: "wt.exe" }],
    ["the full path of the wt alias", { app: WT_ALIAS }],
    ["a portable WindowsTerminal.exe outside WindowsApps", { app: "C:\\Tools\\terminal\\WindowsTerminal.exe" }],
  ] as const) {
    test(`a launch by ${label}, which does not resolve to the Store Windows Terminal's package, is blocked_app ${unlocked ? "though it is unlocked" : "while it is not unlocked"}`, async () => {
      // The worst case: the alias resolves to the package's own executable, and the helper says the alias is the package.
      const harness = await connectServer({
        elicitation: "form",
        resolveApp: async (app) => (app.startsWith("wt") ? WT_ALIAS : app),
        script: { handlers: { app_identity: repeat(4, wtIdentity), ask_user: [allow], launch_app: [{ result: launchedTerminal }] } },
      });
      try {
        await writeUnlocks(harness, sealed(1, unlocked ? [unlockOf(WT_KEY)] : []));
        const result = await launch(harness, args);
        assert.equal(code(result), "blocked_app", textContent(result));
        assert.doesNotMatch(textContent(result), /unlock/i, "unlocking would not let this name through");
        assert.equal((await asks(harness)).length + harness.elicitations.length, 0);
        assert.equal((await sent(harness, "launch_app")).length, 0);
      } finally {
        await harness.close();
      }
    });
  }
}

// Terminal-unlock ticket 05: the Windows Terminal process this AI client runs in is never
// operated, unlocked or not, so the AI cannot answer its own client's permission prompts. The
// server asks the helper once for its own ancestor processes (`process_ancestors`) and remembers
// every one whose identity is the Store Windows Terminal package, by pid and start time; a window
// of such a process is blocked_app (a pid that was reused by another process is not). When the
// chain cannot be read, no Windows Terminal unlock counts in this server session; other apps are
// not affected. With no Windows Terminal among the ancestors, ticket 01's behaviour stands.

const SERVER_STARTED = Date.parse("2026-12-01T09:00:00Z");
const HOST_STARTED = Date.parse("2026-12-01T08:00:00Z");
const HOST_PID = 4242;
const OTHER_PID = 5151;
const PWSH_PATH = "C:\\Program Files\\PowerShell\\7\\pwsh.exe";
const processOf = (pid: number, path: string, started: number | null, family: string | null = null) => ({ pid, path, started_ms: started, package_family_name: family });
const node = (pid: number, started: number) => processOf(pid, "C:\\Program Files\\nodejs\\node.exe", started);
const chainOf = (...chain: ReturnType<typeof processOf>[]): FakeHandler => ({ result: { chain, complete: true } });
/** The server (node), its AI client (node), a shell, the Store Windows Terminal hosting them, and Explorer. */
const hostedIn = (host: ReturnType<typeof processOf>): FakeHandler =>
  chainOf(node(process.pid, SERVER_STARTED), node(900, SERVER_STARTED - 60_000), processOf(800, PWSH_PATH, HOST_STARTED + 1_000), host, processOf(700, "C:\\Windows\\explorer.exe", HOST_STARTED - 60_000));
const startedAt = (started: number): FakeHandler => ({ result: { alive: true, started_ms: started } });
const otherTerminal = windowOf(WT_PATH, "Windows Terminal", { pid: OTHER_PID });
/** The `process_info` requests about a window's process (the lock asks about the server's own). */
async function windowProcessInfo(harness: Harness): Promise<unknown[]> {
  return (await sent(harness, "process_info")).map((entry) => entry.params).filter((params) => params?.pid !== process.pid);
}
const notepad = windowOf("C:\\Windows\\System32\\notepad.exe", "Notepad", { pid: 6161 });

for (const [label, host] of [
  ["by its package identity", processOf(HOST_PID, WT_PATH, HOST_STARTED, WT_FAMILY)],
  ["by its install folder under WindowsApps", processOf(HOST_PID, WT_PATH, HOST_STARTED)],
] as const) {
  test(`the Store Windows Terminal process hosting this AI client (known ${label}) is blocked_app though unlocked, saying why and where to run the client instead; another Windows Terminal process is asked as before`, async () => {
    const harness = await connectServer({
      elicitation: "form",
      script: {
        handlers: {
          get_window: [{ result: terminal }, { result: otherTerminal }, { result: terminal }],
          app_identity: repeat(3, wtIdentity),
          process_ancestors: [hostedIn(host)],
          process_info: repeat(3, startedAt(HOST_STARTED)),
          ask_user: [allow],
        },
      },
    });
    try {
      await writeUnlocks(harness, sealed(1, [unlockOf(WT_KEY)]));
      const refused = await typeText(harness);
      assert.equal(code(refused), "blocked_app", textContent(refused));
      assert.match(textContent(refused), /Windows Terminal this AI client runs in/);
      assert.match(textContent(refused), /VS Code's terminal/);
      assert.doesNotMatch(textContent(refused), /can unlock it/, "unlocking does not help this one");
      const other = await typeText(harness);
      assert.notEqual(other.isError, true, textContent(other));
      const again = await typeText(harness);
      assert.equal(code(again), "blocked_app", "the session's Allow once for Windows Terminal does not reach the hosting process");
      assert.equal((await asks(harness)).length, 1);
      assert.deepEqual(await approvalAnswers(harness), [
        { channel: null, answer: "blocked" },
        { channel: "dialog", answer: "allow_once" },
        { channel: null, answer: "blocked" },
      ]);
      assert.deepEqual((await sent(harness, "process_ancestors")).map((entry) => entry.params), [{ pid: process.pid }], "asked once, about the server itself");
    } finally {
      await harness.close();
    }
  });
}

test("the Windows Terminal process hosting this AI client is blocked_app with its own reason while Windows Terminal is not unlocked either", async () => {
  const harness = await connectServer({
    elicitation: "form",
    script: { handlers: { get_window: [{ result: terminal }], app_identity: [wtIdentity], process_ancestors: [hostedIn(processOf(HOST_PID, WT_PATH, HOST_STARTED, WT_FAMILY))], process_info: repeat(2, startedAt(HOST_STARTED)) } },
  });
  try {
    await writeUnlocks(harness, sealed(1, []));
    const refused = await typeText(harness);
    assert.equal(code(refused), "blocked_app");
    assert.match(textContent(refused), /Windows Terminal this AI client runs in/);
    assert.doesNotMatch(textContent(refused), /can unlock it/);
  } finally {
    await harness.close();
  }
});

test("a process with the hosting Windows Terminal's pid but another start time (the pid reused) is not taken for it: it is asked as an unlocked Windows Terminal", async () => {
  const harness = await connectServer({
    elicitation: "form",
    script: {
      handlers: {
        get_window: [{ result: terminal }],
        app_identity: [wtIdentity],
        process_ancestors: [hostedIn(processOf(HOST_PID, WT_PATH, HOST_STARTED, WT_FAMILY))],
        process_info: repeat(2, startedAt(HOST_STARTED + 5_000)),
        ask_user: [allow],
      },
    },
  });
  try {
    await writeUnlocks(harness, sealed(1, [unlockOf(WT_KEY)]));
    const result = await typeText(harness);
    assert.notEqual(result.isError, true, textContent(result));
    assert.equal((await asks(harness)).length, 1);
    assert.deepEqual(await windowProcessInfo(harness), [{ pid: HOST_PID }], "the window's start time is asked");
  } finally {
    await harness.close();
  }
});

test("with no Windows Terminal among this AI client's processes (it runs in VS Code's terminal) an unlocked Windows Terminal is asked as in ticket 01", async () => {
  const inVsCode = chainOf(node(process.pid, SERVER_STARTED), processOf(800, PWSH_PATH, HOST_STARTED), processOf(600, "C:\\Users\\me\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe", HOST_STARTED - 1_000));
  const harness = await connectServer({ elicitation: "form", script: { handlers: { get_window: [{ result: terminal }], app_identity: [wtIdentity], process_ancestors: [inVsCode], ask_user: [allow] } } });
  try {
    await writeUnlocks(harness, sealed(1, [unlockOf(WT_KEY)]));
    const result = await typeText(harness);
    assert.notEqual(result.isError, true, textContent(result));
    assert.equal((await asks(harness)).length, 1);
    assert.equal((await sent(harness, "process_ancestors")).length, 1);
    assert.deepEqual(await windowProcessInfo(harness), [], "no host pid to compare with");
  } finally {
    await harness.close();
  }
});

for (const [label, answer, event] of [
  ["the helper cannot take a process snapshot", { error: { code: "snapshot_failed", message: "The process snapshot could not be taken." } }, { reason: "helper_error", error: "snapshot_failed" }],
  ["the helper does not find the server's process", { error: { code: "process_not_found", message: "No process has that pid." } }, { reason: "helper_error", error: "process_not_found" }],
  ["the chain stops before its end", { result: { chain: [node(process.pid, SERVER_STARTED)], complete: false } }, { reason: "incomplete" }],
  ["the answer is not a chain", { result: { chain: "?" } }, { reason: "malformed" }],
] as const) {
  test(`when ${label}, no Windows Terminal unlock counts in this server session: every Windows Terminal window is blocked_app saying why, logged once as client_host_unknown; other apps are asked as usual`, async () => {
    const harness = await connectServer({
      elicitation: "form",
      script: {
        handlers: {
          get_window: [{ result: otherTerminal }, { result: otherTerminal }, { result: notepad }],
          // Ticket 168: WT_PATH cannot be stat'ed, so its identity is asked at each of the two checks.
          app_identity: [wtIdentity, wtIdentity, identityOf("notepad.exe")],
          // Review fix: a helper error is asked again at each check; an answer is kept.
          process_ancestors: repeat(2, answer as FakeHandler),
          ask_user: [allow],
        },
      },
    });
    const failed = event.reason === "helper_error";
    try {
      await writeUnlocks(harness, sealed(1, [unlockOf(WT_KEY)]));
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const refused = await typeText(harness);
        assert.equal(code(refused), "blocked_app", textContent(refused));
        assert.match(textContent(refused), /could not tell whether this AI client runs in a Windows Terminal/);
        assert.match(textContent(refused), /does not count in this server session/);
      }
      const other = await typeText(harness);
      assert.notEqual(other.isError, true, textContent(other));
      assert.equal(harness.elicitations.length + (await asks(harness)).length, 1, "only Notepad is asked");
      assert.deepEqual(await logged(harness, "client_host_unknown"), [{ event: "client_host_unknown", ...event }]);
      assert.equal((await sent(harness, "process_ancestors")).length, failed ? 2 : 1, failed ? "asked again at each check, logged once" : "an answer is kept for the server session");
    } finally {
      await harness.close();
    }
  });
}

// Review fix: a process_ancestors request that failed (a helper error, a timeout) is not kept: the
// next check asks again, and a conclusive answer is kept from then on. `interrupted` (a stop) is the
// call's answer, not a host that could not be read.
const noHostChain = (): FakeHandler => chainOf(node(process.pid, SERVER_STARTED), processOf(800, PWSH_PATH, HOST_STARTED), processOf(600, "C:\\Users\\me\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe", HOST_STARTED - 1_000));

test("review fix: a process_ancestors that failed is asked again at the next check (blocked_app until then, logged once); the answer it then gives is kept", async () => {
  const snapshotFailed: FakeHandler = { error: { code: "snapshot_failed", message: "The process snapshot could not be taken." } };
  const harness = await connectServer({
    elicitation: "form",
    script: { handlers: { get_window: repeat(4, { result: otherTerminal }), app_identity: repeat(4, wtIdentity), process_ancestors: [snapshotFailed, snapshotFailed, noHostChain()], ask_user: [allow] } },
  });
  try {
    await writeUnlocks(harness, sealed(1, [unlockOf(WT_KEY)]));
    for (let attempt = 0; attempt < 2; attempt += 1) assert.equal(code(await typeText(harness)), "blocked_app");
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const allowed = await typeText(harness);
      assert.notEqual(allowed.isError, true, textContent(allowed));
    }
    assert.equal((await sent(harness, "process_ancestors")).length, 3, "asked until it answered, then kept");
    assert.deepEqual(await logged(harness, "client_host_unknown"), [{ event: "client_host_unknown", reason: "helper_error", error: "snapshot_failed" }]);
  } finally {
    await harness.close();
  }
});

test("review fix: a process_ancestors answered interrupted ends the call interrupted, not blocked_app, and is asked again at the next check", async () => {
  const harness = await connectServer({
    elicitation: "form",
    script: { handlers: { get_window: repeat(2, { result: otherTerminal }), app_identity: repeat(2, wtIdentity), process_ancestors: [{ error: { code: "interrupted", message: "Input stopped before it finished." } }, noHostChain()], ask_user: [allow] } },
  });
  try {
    await writeUnlocks(harness, sealed(1, [unlockOf(WT_KEY)]));
    assert.equal(code(await typeText(harness)), "interrupted");
    const allowed = await typeText(harness);
    assert.notEqual(allowed.isError, true, textContent(allowed));
    assert.equal((await sent(harness, "process_ancestors")).length, 2);
    assert.deepEqual(await logged(harness, "client_host_unknown"), []);
  } finally {
    await harness.close();
  }
});

test("a launch of the unlocked Store Windows Terminal is asked while this AI client runs in one (a launch starts a new process), and blocked_app when the client's processes could not be read; computer_list_apps marks it the same way", async () => {
  const listed = [{ app_id: WT_APP_ID, name: "Terminal", kind: "uwp", running: false }];
  for (const [ancestors, launchable] of [
    [hostedIn(processOf(HOST_PID, WT_PATH, HOST_STARTED, WT_FAMILY)), true],
    [{ error: { code: "snapshot_failed", message: "The process snapshot could not be taken." } }, false],
  ] as const) {
    const harness = await connectServer({
      elicitation: "form",
      resolveApp: async (app) => app,
      script: {
        handlers: {
          resolve_app_id: [{ result: { app: WT_PATH, aumid: WT_AUMID } }],
          app_identity: repeat(4, wtIdentity),
          // Review fix: a failed request is asked again by computer_list_apps; an answer is kept.
          process_ancestors: repeat(2, ancestors as FakeHandler),
          ask_user: [allow],
          launch_app: [{ result: launchedTerminal }],
          list_apps: [{ result: { apps: listed, total: 1 } }],
        },
      },
    });
    try {
      await writeUnlocks(harness, sealed(1, [unlockOf(WT_KEY)]));
      const result = await launch(harness, { app_id: WT_APP_ID });
      if (launchable) {
        assert.notEqual(result.isError, true, textContent(result));
        assert.equal((await asks(harness)).length, 1);
      } else {
        assert.equal(code(result), "blocked_app", textContent(result));
        assert.match(textContent(result), /could not tell whether this AI client runs in a Windows Terminal/);
        assert.equal((await sent(harness, "launch_app")).length, 0);
      }
      const marked = / blocked: true /.test(textContent(await harness.client.callTool({ name: "computer_list_apps", arguments: {} })));
      assert.equal(marked, !launchable);
    } finally {
      await harness.close();
    }
  }
});
