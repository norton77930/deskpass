import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { request } from "node:http";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { GrantMac, MacEntry } from "../src/grants.ts";
import { launchSettings, type SettingsServer } from "../src/settings-server.ts";
import { SETTINGS_TEXT, SETTINGS_TEXT_EN } from "../src/settings-strings.ts";
import type { UiLanguage } from "../src/ui-language.ts";
import { UnlockReader, UnlockStore, type UnlockHelper } from "../src/unlocks.ts";
import { repoRoot, retryingSpawn, type FakeHandler } from "./harness.ts";

// Terminal-unlock ticket 03: the settings page unlocks the Store Windows Terminal through the native
// confirm window and locks it again at once. Seam: real HTTP requests to a settings server started in
// this process, its helpers the scripted fake-helper (which signs with its fixed test key), its data
// folder the case's; what lands in unlocks.json is read back with an UnlockReader as the MCP server keeps one.
// The usability statements of ticket 02 (S1-S6) each test covers are named in its title.

const WT_KEY = "package:microsoft.windowsterminal_8wekyb3d8bbwe";
const PREVIEW_KEY = "package:microsoft.windowsterminalpreview_8wekyb3d8bbwe";
const PAINT_KEY = "package:microsoft.paint_8wekyb3d8bbwe";
const CMD = "C:\\Windows\\System32\\cmd.exe";
const CMD_KEY = "signer:C=US, S=Washington, L=Redmond, O=Microsoft Corporation, CN=Microsoft Windows|cmd.exe";
const PAINT = "C:\\Program Files\\WindowsApps\\Microsoft.Paint_11.2410.28.0_x64__8wekyb3d8bbwe\\PaintApp\\mspaint.exe";

/** The helper's `list_start_menu_apps`: the Store Windows Terminal is installed; Paint and cmd too. */
const MENU = {
  apps: [
    { app_id: "uwp:Microsoft.WindowsTerminal_8wekyb3d8bbwe!App", name: "Windows Terminal", key: WT_KEY },
    { app_id: "uwp:Microsoft.Paint_8wekyb3d8bbwe!App", name: "小畫家", key: PAINT_KEY },
    { app_id: `exe:${CMD}`, name: "命令提示字元", key: CMD_KEY, program: CMD },
  ],
};

/** The fake helper's key (test/fake-helper.mjs `GRANT_KEY`). Test-only HMAC key, not a real key. */
const FAKE_GRANT_KEY = "0f1e2d3c4b5a69788796a5b4c3d2e1f000112233445566778899aabbccddeeff";
const hmac = (text: string) => createHmac("sha256", Buffer.from(FAKE_GRANT_KEY, "hex")).update(text, "utf8").digest("hex");
const canonical = (fields: Record<string, unknown>) => JSON.stringify(Object.fromEntries(Object.entries(fields).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))));
/** `grant_mac` as the fake helper answers it, for stores kept in this process. */
const testMac: GrantMac = async ({ entries }: { entries: MacEntry[] }) => ({ macs: entries.map((entry) => hmac(canonical({ ...(entry.fields as unknown as Record<string, unknown>), kind: entry.kind }))), key_state: "ok" });
/**
 * The helper of the case's folder for stores kept in this process: `grant_mac` as the fake helper
 * answers it, and `unlock_floor` over the floor the case's fakes keep (test/fake-helper.mjs
 * `UNLOCK_FLOOR_FILE`), as helpers of one user share the registry.
 */
const testHelper = (dir: string): UnlockHelper => ({
  mac: testMac,
  floor: async ({ raise_to }) => {
    const file = join(dir, "unlock-floor.fake");
    const floor = Math.max(Number(await readFile(file, "utf8").catch(() => "0")), raise_to ?? 0);
    await writeFile(file, String(floor));
    return { floor };
  },
});
/** An UnlockReader as the MCP server keeps one, over the case's folder. */
const mcpUnlocks = (dir: string) => new UnlockReader({ dir, record: async () => undefined });
/** Another writer of the case's unlocks.json (another settings server). */
const otherWriter = (dir: string) => new UnlockStore({ dir, record: async () => undefined });

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

interface Reply {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
  json: any;
}

interface Case {
  dir: string;
  server: SettingsServer;
  get(route: string): Promise<Reply>;
  post(route: string, body: unknown, headers?: Record<string, string>): Promise<Reply>;
  close(): Promise<void>;
}

function send(port: number, path: string, { method = "GET", headers = {}, body }: { method?: string; headers?: Record<string, string>; body?: string } = {}): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path, method, headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => {
        text += chunk;
      });
      res.on("end", () => {
        let json: unknown = null;
        try {
          json = JSON.parse(text);
        } catch {
          json = null;
        }
        resolve({ status: res.statusCode ?? 0, headers: res.headers, body: text, json });
      });
    });
    req.on("error", reject);
    req.end(body);
  });
}

/**
 * A settings server over a new data folder: the fake helper's key, the Start Menu `menu` (the Store
 * WT installed by default), `confirm` the scripted answers of the confirm windows, and the case's
 * session cookie (its one-time URL exchanged once). `before` prepares the folder before the server starts.
 */
async function unlockCase({ confirm = [], menu = MENU, lang = "zh-TW", before }: { confirm?: FakeHandler[]; menu?: unknown; lang?: UiLanguage; before?: (dir: string) => Promise<void> } = {}): Promise<Case> {
  const root = join(repoRoot(), "test-tmp");
  await mkdir(root, { recursive: true });
  const dir = await mkdtemp(join(root, "unlock-"));
  const scriptPath = join(dir, "script.json");
  await writeFile(scriptPath, JSON.stringify({ handlers: { confirm_change: confirm, list_start_menu_apps: [{ result: menu }] }, logPath: join(dir, "requests.log") }));
  await writeFile(join(dir, "grants.key"), FAKE_GRANT_KEY);
  if (before) await before(dir);
  const opened: string[] = [];
  const result = await launchSettings({
    dataDir: dir,
    helperPath: process.execPath,
    helperArgs: [fileURLToPath(new URL("./fake-helper.mjs", import.meta.url)), "--script", scriptPath],
    spawn: retryingSpawn(),
    openBrowser: async (url) => {
      opened.push(url);
    },
    idleMs: 60_000,
    lang,
  });
  assert.ok(result.started);
  const server = result.server;
  const url = new URL(opened[0] ?? "");
  const port = Number(url.port);
  const exchanged = await send(port, `${url.pathname}${url.search}`);
  const setCookie = exchanged.headers["set-cookie"];
  const cookie = ((Array.isArray(setCookie) ? setCookie[0] : setCookie) ?? "").split(";")[0] ?? "";
  const origin = `http://127.0.0.1:${port}`;
  return {
    dir,
    server,
    get: (route) => send(port, route, { headers: { cookie } }),
    post: (route, body, headers = {}) => {
      const all: Record<string, string> = { cookie, origin, "content-type": "application/json", "sec-fetch-site": "same-origin", ...headers };
      return send(port, route, { method: "POST", headers: Object.fromEntries(Object.entries(all).filter(([, value]) => value !== "")), body: typeof body === "string" ? body : JSON.stringify(body) });
    },
    async close() {
      await server.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

/** `/api/apps` once the Start Menu listing is in (it is read in the background). */
async function listed(c: Case): Promise<{ apps: Record<string, any>[]; confirm: Record<string, unknown> | null; menu: string }> {
  for (let attempt = 0; ; attempt += 1) {
    const reply = await c.get("/api/apps");
    assert.equal(reply.status, 200, reply.body);
    if (reply.json.menu === "ready" || attempt >= 100) return reply.json;
    await delay(50);
  }
}

const rowOf = async (c: Case, key: string) => (await listed(c)).apps.find((app) => app.key === key);

test("S1, S3: the installed Store Windows Terminal is listed though the AI never used it: blocked, built-in, and it can be unlocked", async () => {
  const c = await unlockCase();
  try {
    const row = await rowOf(c, WT_KEY);
    assert.ok(row, "the Store WT is a row of the App list");
    assert.deepEqual([row.name, row.tier, row.source, row.alwaysAllow, row.unlock, row.unlockedAt], ["Windows Terminal", "blocked", "builtIn", "na", "available", null]);
    assert.match(String(row.why), /唯一可以由你解除封鎖/);
    // Other Start Menu apps the AI never used are still not rows (ticket 133).
    const keys = (await listed(c)).apps.map((app) => app.key);
    assert.equal(keys.includes(PAINT_KEY), false);
    assert.equal(keys.includes(CMD_KEY), false);
  } finally {
    await c.close();
  }
});

const answer = (value: string, delayMs?: number): FakeHandler => ({ ...(delayMs === undefined ? {} : { delayMs }), result: { answer: value } });

/** Asks GET /api/unlock?id= until the confirm is no longer pending. */
async function settled(c: Case, id: string, limitMs = 10_000): Promise<Record<string, unknown>> {
  const until = Date.now() + limitMs;
  for (;;) {
    const reply = await c.get(`/api/unlock?id=${encodeURIComponent(id)}`);
    assert.equal(reply.status, 200, reply.body);
    if (reply.json?.state !== "pending") return reply.json ?? {};
    if (Date.now() > until) assert.fail("the confirm stayed pending");
    await delay(50);
  }
}

/** The params of every `confirm_change` the fake helpers were sent. */
async function confirmRequests(dir: string): Promise<Record<string, unknown>[]> {
  let text = "";
  try {
    text = await readFile(join(dir, "requests.log"), "utf8");
  } catch {
    return [];
  }
  return text
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { method: string; params: Record<string, unknown> })
    .filter((entry) => entry.method === "confirm_change")
    .map((entry) => entry.params);
}

/** The log events of the settings server (session `settings`), in order, without their times. */
async function settingsEvents(dir: string): Promise<Record<string, unknown>[]> {
  let names: string[] = [];
  try {
    names = (await readdir(join(dir, "logs"))).filter((name) => name.endsWith(".jsonl")).sort();
  } catch {
    return [];
  }
  const events: Record<string, unknown>[] = [];
  for (const name of names) {
    for (const line of (await readFile(join(dir, "logs", name), "utf8")).split("\n")) {
      if (!line) continue;
      const { time, ...event } = JSON.parse(line) as Record<string, unknown>;
      assert.ok(typeof time === "string" && !Number.isNaN(Date.parse(time)), "an ISO time");
      if (event.session === "settings") events.push(event);
    }
  }
  return events;
}

const unlocksFile = async (dir: string): Promise<string | null> => {
  try {
    return await readFile(join(dir, "unlocks.json"), "utf8");
  } catch {
    return null;
  }
};

test("S4: Unlock opens the confirm window with window X's text and writes nothing until it answers allow; the unlock verifies in the MCP server's store and is logged", async () => {
  const c = await unlockCase({ confirm: [answer("allow", 800)] });
  try {
    await rowOf(c, WT_KEY);
    const mcp = mcpUnlocks(c.dir);
    assert.equal((await mcp.current(testHelper(c.dir))).unlocked(WT_KEY), false);

    const reply = await c.post("/api/unlock", { key: WT_KEY });
    assert.equal(reply.status, 202, reply.body);
    assert.deepEqual([reply.json?.ok, reply.json?.pending], [true, true]);
    assert.equal(reply.json?.message, SETTINGS_TEXT.change.unlock.pending);
    const id = String(reply.json?.id);
    assert.match(id, /^[A-Za-z0-9_-]{8,}$/);

    // Nothing is written while the window is open, and a second loosening of either kind is refused.
    assert.equal((await c.get(`/api/unlock?id=${encodeURIComponent(id)}`)).json?.state, "pending");
    assert.equal(await unlocksFile(c.dir), null, "nothing written before the answer");
    assert.deepEqual(await settingsEvents(c.dir), []);
    for (const route of ["/api/unlock", "/api/restore"]) {
      const second = await c.post(route, { key: WT_KEY });
      assert.equal(second.status, 409, `${route}: ${second.body}`);
      assert.equal(second.json?.reason, "confirm_busy", route);
    }

    const result = await settled(c, id);
    assert.deepEqual([result.state, result.message], ["allowed", "已解除 Windows Terminal 的封鎖：它現在是高風險，AI 每次操作前都會問你。"]);
    assert.equal((await mcp.current(testHelper(c.dir))).unlocked(WT_KEY), true, "the MCP server's store sees the unlock at its next check");
    assert.deepEqual(await settingsEvents(c.dir), [{ session: "settings", event: "tier_unlocked", key: WT_KEY }]);

    // One confirm request: the unlock kind, window X's whole text (the four risks, the reminder) and the timeout.
    const [params, ...more] = await confirmRequests(c.dir);
    assert.deepEqual(more, []);
    assert.deepEqual(Object.keys(params ?? {}).sort(), ["kind", "message", "timeout_ms"]);
    assert.deepEqual([params?.kind, params?.timeout_ms], ["unlock", 60_000]);
    const message = String(params?.message);
    assert.ok(message.startsWith("設定網頁要求解除封鎖「Windows Terminal」\r\n\r\n解除後它從「封鎖」變成「高風險」。"), message);
    for (const risk of ["AI 能在終端機裡執行任何程式。", "AI 能替終端機裡的 Claude Code 等程式按下權限詢問。", "沒有 shell 工具的 AI client 也會因此能執行指令。", "終端機輸出裡的文字可能誘導 AI 做你沒要求的事。"]) {
      assert.ok(message.includes(`\r\n• ${risk}`), `the window lists the risk ${risk}`);
    }
    assert.ok(message.endsWith("如果你沒有在設定網頁按「解除封鎖」，請按「取消」。60 秒內沒有回答算取消。"), message);

    const row = await rowOf(c, WT_KEY);
    assert.deepEqual([row?.tier, row?.source, row?.unlock, row?.alwaysAllow], ["high", "unlocked", "in_force", "na"]);
    assert.ok(Math.abs(Date.parse(String(row?.unlockedAt)) - Date.now()) < 60_000, String(row?.unlockedAt));
    assert.match(String(row?.why), /於設定網頁解除了內建封鎖/);
    // Unlocked now: a second Unlock is refused without a window.
    const again = await c.post("/api/unlock", { key: WT_KEY });
    assert.equal(again.status, 409, again.body);
    assert.equal(again.json?.reason, "already_unlocked");
    assert.equal((await confirmRequests(c.dir)).length, 1);
  } finally {
    await c.close();
  }
});

test("cancel, timeout, a stop (interrupted), a window that cannot be shown or any other answer unlocks nothing, says so, and each is logged", async () => {
  const c = await unlockCase({
    confirm: [
      answer("cancel"),
      answer("timeout"),
      { error: { code: "interrupted", message: "The user pressed Esc and stopped Deskpass." } },
      { error: { code: "prompt_unavailable", message: "The screen is locked, so the user cannot see a dialog." } },
      answer("allow_always"),
    ],
  });
  try {
    await rowOf(c, WT_KEY);
    const outcomes: [unknown, unknown][] = [];
    for (let index = 0; index < 5; index += 1) {
      const reply = await c.post("/api/unlock", { key: WT_KEY });
      assert.equal(reply.status, 202, reply.body);
      const result = await settled(c, String(reply.json?.id));
      outcomes.push([result.state, result.message]);
    }
    assert.deepEqual(outcomes.map(([state]) => state), ["cancelled", "timeout", "cancelled", "failed", "failed"]);
    assert.equal(outcomes[0]![1], "已取消，沒有任何改變：Windows Terminal 仍然是封鎖。");
    assert.match(String(outcomes[1]![1]), /^逾時，沒有任何改變：Windows Terminal 仍然是封鎖。/);
    assert.match(String(outcomes[3]![1]), /沒有任何改變/);
    assert.equal(await unlocksFile(c.dir), null, "unlocks.json is not written");
    assert.deepEqual(
      (await settingsEvents(c.dir)).map((event) => [event.event, event.key, event.result]),
      ["cancelled", "timeout", "cancelled", "failed", "failed"].map((result) => ["unlock_confirm", WT_KEY, result]),
    );
    assert.equal((await rowOf(c, WT_KEY))?.tier, "blocked");
  } finally {
    await c.close();
  }
});

test("only an installed app of the unlockable list that is still blocked can be unlocked: any other key, or a malformed request, is refused without a confirm window", async () => {
  const c = await unlockCase({ confirm: [answer("allow")] });
  try {
    await rowOf(c, WT_KEY);
    for (const key of [CMD_KEY, PREVIEW_KEY, PAINT_KEY, "package:microsoft.windowsterminal_8wekyb3d8bbwf", "c:\\portable\\windowsterminal.exe"]) {
      const reply = await c.post("/api/unlock", { key });
      assert.equal(reply.status, 409, `${key}: ${reply.body}`);
      assert.equal(reply.json?.reason, "not_unlockable", key);
      assert.ok(String(reply.json?.message).length > 0, "said why");
    }
    for (const body of [{ key: WT_KEY, tier: "high" }, {}, { key: 7 }, { key: "" }, "not json"]) {
      assert.equal((await c.post("/api/unlock", body)).status, 400, JSON.stringify(body));
    }
    assert.equal((await c.post("/api/unlock", { key: WT_KEY }, { origin: "http://evil.example" })).status, 403);
    assert.equal((await c.post("/api/unlock", { key: WT_KEY }, { "sec-fetch-site": "cross-site" })).status, 403);
    assert.equal((await c.get("/api/unlock?id=made-up-id-0000")).status, 404);
    assert.deepEqual(await confirmRequests(c.dir), [], "no window was asked for");
    assert.equal(await unlocksFile(c.dir), null);
  } finally {
    await c.close();
  }
  // Not installed and never used: not on the App list, so there is nothing to unlock.
  const missing = await unlockCase({ confirm: [answer("allow")], menu: { apps: MENU.apps.filter((app) => app.key !== WT_KEY) } });
  try {
    assert.equal(await rowOf(missing, WT_KEY), undefined);
    const reply = await missing.post("/api/unlock", { key: WT_KEY });
    assert.equal(reply.status, 409, reply.body);
    assert.equal(reply.json?.reason, "unknown_app");
    assert.deepEqual(await confirmRequests(missing.dir), []);
  } finally {
    await missing.close();
  }
});

test("an app unlocked by another write while the window was open is not written again on allow (changed), and the page is told", async () => {
  const c = await unlockCase({ confirm: [answer("allow", 800)] });
  try {
    await rowOf(c, WT_KEY);
    const reply = await c.post("/api/unlock", { key: WT_KEY });
    assert.equal(reply.status, 202, reply.body);
    // Another writer (another settings server) unlocks it meanwhile.
    assert.equal(await otherWriter(c.dir).unlock(testHelper(c.dir), WT_KEY, Date.parse("2026-12-01T06:05:00Z")), true);
    const written = await unlocksFile(c.dir);
    const result = await settled(c, String(reply.json?.id));
    assert.equal(result.state, "changed");
    assert.match(String(result.message), /Windows Terminal 的狀態在確認視窗開著時變了，沒有任何改變/);
    assert.equal(await unlocksFile(c.dir), written, "unlocks.json is as the other writer left it");
    assert.deepEqual((await settingsEvents(c.dir)).map((event) => [event.event, event.result]), [["unlock_confirm", "changed"]]);
  } finally {
    await c.close();
  }
});

test("review fix: an unlock written over a void unlocks.json logs that reading (unlock_invalid) before the unlock, since nothing else would", async () => {
  const c = await unlockCase({
    confirm: [answer("allow", 300)],
    before: (dir) => writeFile(join(dir, "unlocks.json"), JSON.stringify({ version: 1, generation: 4, unlocks: [], file_mac: "0".repeat(64) })),
  });
  try {
    await rowOf(c, WT_KEY);
    assert.deepEqual(await settingsEvents(c.dir), [], "a reading is shown on the page, not logged");
    const reply = await c.post("/api/unlock", { key: WT_KEY });
    assert.equal(reply.status, 202, reply.body);
    assert.equal((await settled(c, String(reply.json?.id))).state, "allowed");
    assert.deepEqual(await settingsEvents(c.dir), [
      { session: "settings", event: "unlock_invalid", entry: "file", key: null, reason: "bad_mac" },
      { session: "settings", event: "tier_unlocked", key: WT_KEY },
    ]);
  } finally {
    await c.close();
  }
});

test("S6: a page reloaded while the unlock's window is open finds it in /api/apps as an unlock confirm; a newer confirm supersedes a settled one", async () => {
  const c = await unlockCase({ confirm: [answer("cancel", 1_500), answer("cancel", 1_500)] });
  try {
    await rowOf(c, WT_KEY);
    const first = await c.post("/api/unlock", { key: WT_KEY });
    assert.equal(first.status, 202, first.body);
    const id = String(first.json?.id);
    assert.deepEqual((await listed(c)).confirm, { id, key: WT_KEY, kind: "unlock", state: "pending", message: SETTINGS_TEXT.change.unlock.pending });
    assert.equal((await settled(c, id)).state, "cancelled");
    assert.equal((await listed(c)).confirm, null);
    const second = await c.post("/api/unlock", { key: WT_KEY });
    assert.equal(second.status, 202, second.body);
    const stale = await c.get(`/api/unlock?id=${encodeURIComponent(id)}`);
    // Review fix: answered with the unlock's own text, not Restore default's.
    assert.deepEqual([stale.status, stale.json?.state, stale.json?.message], [200, "superseded", SETTINGS_TEXT.change.unlock.superseded]);
    assert.equal((await settled(c, String(second.json?.id))).state, "cancelled");
  } finally {
    await c.close();
  }
});

/** A folder whose unlocks.json unlocks the Store WT as of 2026-12-01T06:05:00Z, signed with the fake helper's key. */
const unlockedBefore = async (dir: string) => {
  assert.equal(await otherWriter(dir).unlock(testHelper(dir), WT_KEY, Date.parse("2026-12-01T06:05:00Z")), true);
};

test("S2, S5: Lock again removes the unlock at once with no confirm window; a running MCP server's store sees it at its next check, and it is logged", async () => {
  const c = await unlockCase({ before: unlockedBefore });
  try {
    const row = await rowOf(c, WT_KEY);
    assert.deepEqual([row?.tier, row?.source, row?.unlock, row?.unlockedAt], ["high", "unlocked", "in_force", "2026-12-01T06:05:00.000Z"]);
    // The MCP server's store, read before the relock, as a running server holds it.
    const mcp = mcpUnlocks(c.dir);
    assert.equal((await mcp.current(testHelper(c.dir))).unlocked(WT_KEY), true);

    const reply = await c.post("/api/relock", { key: WT_KEY });
    assert.equal(reply.status, 200, reply.body);
    assert.deepEqual([reply.json?.ok, reply.json?.message], [true, "已重新封鎖 Windows Terminal：AI 的下一個操作起就會被擋下。"]);
    assert.equal((await mcp.current(testHelper(c.dir))).unlocked(WT_KEY), false, "the next check finds no unlock");
    assert.deepEqual(await confirmRequests(c.dir), [], "no confirm window");
    assert.deepEqual(await settingsEvents(c.dir), [{ session: "settings", event: "tier_relocked", key: WT_KEY }]);
    const after = await rowOf(c, WT_KEY);
    assert.deepEqual([after?.tier, after?.source, after?.unlock, after?.unlockedAt], ["blocked", "builtIn", "available", null]);

    // Nothing left to lock again; other keys are not on the list; a malformed or foreign request is refused.
    const again = await c.post("/api/relock", { key: WT_KEY });
    assert.deepEqual([again.status, again.json?.reason], [409, "not_unlocked"]);
    const other = await c.post("/api/relock", { key: CMD_KEY });
    assert.deepEqual([other.status, other.json?.reason], [409, "not_unlockable"]);
    assert.equal((await c.post("/api/relock", { key: WT_KEY, tier: "blocked" })).status, 400);
    assert.equal((await c.post("/api/relock", { key: WT_KEY }, { origin: "http://evil.example" })).status, 403);
    assert.equal((await settingsEvents(c.dir)).length, 1);
  } finally {
    await c.close();
  }
});

test("review fix (rollback, round 2): unlocks.json hidden after an unlock shows blocked, and put back after the page showed it so, it unlocks nothing for the page or a running MCP server", async () => {
  const c = await unlockCase({ before: unlockedBefore });
  try {
    assert.equal((await rowOf(c, WT_KEY))?.unlock, "in_force");
    const mcp = mcpUnlocks(c.dir);
    assert.equal((await mcp.current(testHelper(c.dir))).unlocked(WT_KEY), true);
    const file = join(c.dir, "unlocks.json");
    const copy = await readFile(file);
    // Something that can only write files hides the file; the page shows Windows Terminal blocked.
    await rm(file);
    const hidden = await rowOf(c, WT_KEY);
    assert.equal(hidden?.tier, "blocked");
    assert.notEqual(hidden?.unlock, "in_force");
    const relock = await c.post("/api/relock", { key: WT_KEY });
    assert.deepEqual([relock.status, relock.json?.reason], [409, "not_unlocked"]);
    // And puts it back.
    await writeFile(file, copy);
    const back = await rowOf(c, WT_KEY);
    assert.equal(back?.tier, "blocked");
    assert.notEqual(back?.unlock, "in_force");
    assert.equal((await mcp.current(testHelper(c.dir))).unlocked(WT_KEY), false, "the running MCP server's store");
  } finally {
    await c.close();
  }
});

/** The page's text block (the JSON its script reads). */
function pageText(body: string): Record<string, any> {
  const block = /<script type="application\/json" id="deskpass-text">([\s\S]*?)<\/script>/.exec(body);
  assert.ok(block, "the page has its text block");
  return JSON.parse(block[1] ?? "{}");
}

test("S1, S2, S3, S6: the page carries version B: the Can be unlocked / Unlocked tag, the risk card in its three states, the banner with Lock again, and the routes it asks", async () => {
  const c = await unlockCase();
  try {
    const page = await c.get("/");
    assert.equal(page.status, 200);
    const text = pageText(page.body);
    const U = SETTINGS_TEXT.page.unlock;
    assert.equal(text.sources.unlocked, "你解除封鎖");
    assert.deepEqual([text.unlock.tagAvailable, text.unlock.tagUnlocked, text.unlock.relock], ["可解除", "已解除", "重新封鎖"]);
    assert.deepEqual(text.unlock.risks, U.risks);
    // S6: the confirming card says how long the window waits.
    assert.equal(text.unlock.confirmingText, "Deskpass 跳出了確認視窗。按允許之前，什麼都不會改變；60 秒沒有回答就算取消。");
    assert.match(page.body, /id="unlock-banner"[^>]*hidden/, "the banner is in the page, hidden until an app is unlocked");
    const script = (await c.get("/app.js")).body;
    for (const piece of ["/api/unlock", "/api/relock", '"/api/unlock?id="', "unlock-card", "unlock-tag", "in_force", "available", "confirm.kind"]) {
      assert.ok(script.includes(piece), `the script has ${piece}`);
    }
    const css = (await c.get("/app.css")).body;
    for (const piece of [".unlock-banner", ".unlock-card", ".unlock-tag"]) assert.ok(css.includes(piece), `the style has ${piece}`);
  } finally {
    await c.close();
  }
});

test("English: the row, the page's unlock words, window X's text and the answers are in English", async () => {
  const c = await unlockCase({ confirm: [answer("allow", 300)], lang: "en" });
  try {
    const row = await rowOf(c, WT_KEY);
    assert.equal(row?.why, SETTINGS_TEXT_EN.why.unlockable);
    const text = pageText((await c.get("/")).body);
    assert.deepEqual([text.unlock.tagAvailable, text.unlock.unlock, text.sources.unlocked], ["Can be unlocked", "Unlock...", "Unlocked by you"]);
    assert.match(text.unlock.confirmingText, /\b60\b/);
    const reply = await c.post("/api/unlock", { key: WT_KEY });
    assert.equal(reply.status, 202, reply.body);
    assert.equal(reply.json?.message, SETTINGS_TEXT_EN.change.unlock.pending);
    const result = await settled(c, String(reply.json?.id));
    assert.deepEqual([result.state, result.message], ["allowed", "Windows Terminal is unlocked: it is now high risk, and the AI asks you before each operation."]);
    const message = String((await confirmRequests(c.dir))[0]?.message);
    assert.ok(message.startsWith('The settings page asks to unlock "Windows Terminal"\r\n\r\nIt goes from "Blocked" to "High risk".'), message);
    assert.ok(message.endsWith("No answer within 60 seconds counts as cancelling."), message);
    const unlocked = await rowOf(c, WT_KEY);
    assert.match(String(unlocked?.why), /^You unlocked the built-in block on the settings page on \d{4}-\d{2}-\d{2} \d{2}:\d{2}\./);
    const relocked = await c.post("/api/relock", { key: WT_KEY });
    assert.equal(relocked.json?.message, "Windows Terminal is locked again: the AI is blocked from its next operation on.");
  } finally {
    await c.close();
  }
});
