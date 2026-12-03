import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import type { GrantMac } from "../src/grants.ts";
import type { UnlockInvalidEvent } from "../src/log.ts";
import { UnlockReader, UnlockStore, UNLOCKS_FILE, type UnlockFloor, type UnlockHelper } from "../src/unlocks.ts";
import { repoRoot } from "./harness.ts";

// Terminal-unlock ticket 01: unlocks.json, read and written by its store (the settings server's
// writes of ticket 03 go through it). Seam: the store with a MAC function that signs as the helper
// does (canonical JSON of the fields, HMAC-SHA256 under the fake helper's test key), and the file.

/** The fake helper's key (test/fake-helper.mjs `GRANT_KEY`). Test-only HMAC key, not a real key. */
const FAKE_GRANT_KEY = "0f1e2d3c4b5a69788796a5b4c3d2e1f000112233445566778899aabbccddeeff";
const WT_KEY = "package:microsoft.windowsterminal_8wekyb3d8bbwe";

function hmac(text: string): string {
  return createHmac("sha256", Buffer.from(FAKE_GRANT_KEY, "hex")).update(text, "utf8").digest("hex");
}

function canonical(fields: Record<string, unknown>): string {
  return JSON.stringify(Object.fromEntries(Object.entries(fields).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))));
}

/** Signs as the helper's `grant_mac` does, recording each request's kinds. */
function signer(kinds: string[][] = []): GrantMac {
  return async ({ entries }) => {
    kinds.push(entries.map((entry) => entry.kind));
    // Review fix (protocol 20): unlocks.json's kinds sign their kind's name too.
    return { macs: entries.map((entry) => hmac(canonical({ ...entry.fields, kind: entry.kind }))), key_state: "ok" };
  };
}

/**
 * Terminal-unlock review fix (rollback): the helper's `unlock_floor` as the real one keeps it (in the
 * registry, one per data folder), here in memory by folder, so every store of one folder shares it.
 */
const floors = new Map<string, number>();
const floorOf = (dir: string): UnlockFloor => async ({ raise_to }) => {
  const floor = Math.max(floors.get(dir) ?? 0, raise_to ?? 0);
  floors.set(dir, floor);
  return { floor };
};

/** The helper a store of `dir` asks: `mac` (signing as the helper does by default) and the folder's floor. */
function helperFor(dir: string, mac: GrantMac = signer()): UnlockHelper {
  return { mac, floor: floorOf(dir) };
}

async function caseDir(): Promise<string> {
  const root = join(repoRoot(), "test-tmp");
  await mkdir(root, { recursive: true });
  return mkdtemp(join(root, "unlocks-"));
}

function storeIn(dir: string, events: UnlockInvalidEvent[] = []): UnlockStore {
  return new UnlockStore({ dir, record: async (event) => void events.push(event) });
}

test("unlock writes unlocks.json with the entry, its MAC and the file's MAC over { version, generation, unlock_macs }; a new store verifies it", async () => {
  const dir = await caseDir();
  try {
    const kinds: string[][] = [];
    assert.equal(await storeIn(dir).unlock(helperFor(dir, signer(kinds)), WT_KEY, Date.parse("2026-12-01T08:00:00Z")), true);
    const file = JSON.parse(await readFile(join(dir, UNLOCKS_FILE), "utf8"));
    const entry = { key: WT_KEY, created_at: "2026-12-01T08:00:00.000Z" };
    assert.deepEqual(file, {
      version: 1,
      generation: 1,
      unlocks: [{ ...entry, mac: hmac(canonical({ ...entry, kind: "unlock" })) }],
      file_mac: hmac(canonical({ version: 1, generation: 1, unlock_macs: [hmac(canonical({ ...entry, kind: "unlock" }))], kind: "unlock_file" })),
    });
    assert.deepEqual(kinds.flat().filter((kind) => !kind.startsWith("unlock")), [], "only the unlock kinds are signed");
    const events: UnlockInvalidEvent[] = [];
    const view = await storeIn(dir, events).current(helperFor(dir));
    assert.equal(view.unlocked(WT_KEY), true);
    assert.deepEqual(view.entries(), [entry]);
    assert.deepEqual(view.verdict(), { state: "valid", ignored: 0 });
    assert.deepEqual(events, []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("unlock of a key already unlocked writes nothing; relock removes it with the next generation, and relock of none writes nothing", async () => {
  const dir = await caseDir();
  try {
    const store = storeIn(dir);
    assert.equal(await store.unlock(helperFor(dir), WT_KEY), true);
    const first = await readFile(join(dir, UNLOCKS_FILE), "utf8");
    assert.equal(await store.unlock(helperFor(dir), WT_KEY), false);
    assert.equal(await readFile(join(dir, UNLOCKS_FILE), "utf8"), first);
    assert.equal(await store.relock(helperFor(dir), WT_KEY), true);
    const relocked = JSON.parse(await readFile(join(dir, UNLOCKS_FILE), "utf8"));
    assert.deepEqual(relocked, { version: 1, generation: 2, unlocks: [], file_mac: hmac(canonical({ version: 1, generation: 2, unlock_macs: [], kind: "unlock_file" })) });
    assert.equal(await store.relock(helperFor(dir), WT_KEY), false);
    assert.equal((await store.current(helperFor(dir))).unlocked(WT_KEY), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("unlock refuses a key that is not on the unlockable list, and writes no file", async () => {
  const dir = await caseDir();
  try {
    for (const key of ["package:microsoft.windowsterminalpreview_8wekyb3d8bbwe", "c:\\windows\\system32\\cmd.exe", ""]) {
      await assert.rejects(storeIn(dir).unlock(helperFor(dir), key), RangeError, key);
    }
    assert.equal(existsSync(join(dir, UNLOCKS_FILE)), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a write over a file that does not verify starts from no unlocks; its generation goes on from what this store accepted, not from the void file's", async () => {
  const dir = await caseDir();
  try {
    const events: UnlockInvalidEvent[] = [];
    const store = storeIn(dir, events);
    const entry = { key: WT_KEY, created_at: "2026-12-01T00:00:00.000Z" };
    await writeFile(join(dir, UNLOCKS_FILE), JSON.stringify({ version: 1, generation: 5, unlocks: [{ ...entry, mac: hmac(canonical({ ...entry, kind: "unlock" })) }], file_mac: "0".repeat(64) }));
    assert.equal((await store.current(helperFor(dir))).unlocked(WT_KEY), false);
    assert.deepEqual(events, [{ event: "unlock_invalid", entry: "file", key: null, reason: "bad_mac" }]);
    assert.equal(await store.relock(helperFor(dir), WT_KEY), false, "nothing is unlocked to relock");
    assert.equal(await store.unlock(helperFor(dir), WT_KEY), true);
    const file = JSON.parse(await readFile(join(dir, UNLOCKS_FILE), "utf8"));
    assert.equal(file.generation, 1);
    assert.equal(file.unlocks.length, 1);
    assert.equal((await store.current(helperFor(dir))).unlocked(WT_KEY), true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("while the helper cannot sign, nothing is unlocked and no write is made", async () => {
  const dir = await caseDir();
  try {
    const store = storeIn(dir);
    assert.equal(await store.unlock(helperFor(dir), WT_KEY), true);
    const failing: GrantMac = async () => {
      throw new Error("helper gone");
    };
    const view = await storeIn(dir).current(helperFor(dir, failing));
    assert.equal(view.unlocked(WT_KEY), false);
    assert.deepEqual(view.verdict(), { state: "unverified" });
    await assert.rejects(storeIn(dir).relock(helperFor(dir, failing), WT_KEY));
    assert.equal((await storeIn(dir).current(helperFor(dir))).unlocked(WT_KEY), true, "the file is left as it was");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("review fix (rollback): a copy of an unlocking unlocks.json put back after a relock unlocks nothing for a new store, which has seen neither write", async () => {
  const dir = await caseDir();
  try {
    const events: UnlockInvalidEvent[] = [];
    const writer = storeIn(dir);
    assert.equal(await writer.unlock(helperFor(dir), WT_KEY), true);
    const copy = await readFile(join(dir, UNLOCKS_FILE));
    assert.equal(await writer.relock(helperFor(dir), WT_KEY), true);
    await writeFile(join(dir, UNLOCKS_FILE), copy);
    const view = await storeIn(dir, events).current(helperFor(dir));
    assert.equal(view.unlocked(WT_KEY), false, "the older copy is a rollback");
    assert.deepEqual(events, [{ event: "unlock_invalid", entry: "file", key: null, reason: "rollback" }]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("review fix (rollback): a write goes on from the helper's floor, so the file deleted (or a store that never read it) still moves forward, and the floor follows every write", async () => {
  const dir = await caseDir();
  try {
    await helperFor(dir).floor({ raise_to: 7 });
    assert.equal(await storeIn(dir).unlock(helperFor(dir), WT_KEY), true);
    // Round 2: the write's reading finds no file while the floor is 7, which raises it to 8 first.
    assert.equal(JSON.parse(await readFile(join(dir, UNLOCKS_FILE), "utf8")).generation, 9);
    assert.deepEqual(await helperFor(dir).floor({}), { floor: 9 }, "raised to the generation written");
    assert.equal((await storeIn(dir).current(helperFor(dir))).unlocked(WT_KEY), true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("review fix (rollback): while the helper cannot read the floor, a valid file unlocks nothing (logged floor_unavailable once) and no write is made", async () => {
  const dir = await caseDir();
  try {
    assert.equal(await storeIn(dir).unlock(helperFor(dir), WT_KEY), true);
    const written = await readFile(join(dir, UNLOCKS_FILE), "utf8");
    const noFloor: UnlockHelper = { mac: signer(), floor: async () => Promise.reject(new Error("registry unavailable")) };
    const events: UnlockInvalidEvent[] = [];
    const store = storeIn(dir, events);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const view = await store.current(noFloor);
      assert.equal(view.unlocked(WT_KEY), false);
      assert.deepEqual(view.verdict(), { state: "unverified" });
    }
    assert.deepEqual(events, [{ event: "unlock_invalid", entry: "file", key: null, reason: "floor_unavailable" }]);
    await assert.rejects(store.relock(noFloor, WT_KEY));
    assert.equal(await readFile(join(dir, UNLOCKS_FILE), "utf8"), written);
    assert.equal((await store.current(helperFor(dir))).unlocked(WT_KEY), true, "counts again once the floor is read");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("review fix (rollback, round 2): a kept reading that unlocks something is checked against the floor at every check, so a copy put back with its original modification time is a rollback; one that unlocks nothing asks no floor", async () => {
  const dir = await caseDir();
  try {
    const events: UnlockInvalidEvent[] = [];
    let floorReads = 0;
    const counted: UnlockHelper = { mac: signer(), floor: async (params) => ((floorReads += 1), floorOf(dir)(params)) };
    const writer = storeIn(dir);
    const reader = new UnlockReader({ dir, record: async (event) => void events.push(event) });
    assert.equal((await reader.current(counted)).unlocked(WT_KEY), false, "no file");
    assert.equal(floorReads, 0, "a missing file asks no floor");
    assert.equal((await reader.current(counted)).unlocked(WT_KEY), false);
    assert.equal(floorReads, 0, "a kept reading that unlocks nothing asks no floor");

    assert.equal(await writer.unlock(helperFor(dir), WT_KEY), true);
    const file = join(dir, UNLOCKS_FILE);
    const copy = await readFile(file);
    const { mtime } = await stat(file);
    assert.equal((await reader.current(counted)).unlocked(WT_KEY), true);
    floorReads = 0;
    assert.equal((await reader.current(counted)).unlocked(WT_KEY), true, "kept, and the floor still at its generation");
    assert.equal(floorReads, 1, "a kept reading that unlocks something asks the floor");

    assert.equal(await writer.relock(helperFor(dir), WT_KEY), true);
    await writeFile(file, copy);
    await utimes(file, mtime, mtime);
    assert.equal((await reader.current(counted)).unlocked(WT_KEY), false, "the copy put back is below the floor");
    assert.deepEqual(events, [{ event: "unlock_invalid", entry: "file", key: null, reason: "rollback" }]);

    // While the floor cannot be read, a kept reading that unlocks something counts for nothing.
    const fresh = storeIn(dir);
    assert.equal(await fresh.unlock(helperFor(dir), WT_KEY), true);
    assert.equal((await reader.current(helperFor(dir))).unlocked(WT_KEY), true);
    const noFloor: UnlockHelper = { mac: signer(), floor: async () => Promise.reject(new Error("registry unavailable")) };
    assert.deepEqual((await reader.current(noFloor)).verdict(), { state: "unverified" });
    assert.equal((await reader.current(helperFor(dir))).unlocked(WT_KEY), true, "counts again once the floor is read");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("review fix (rollback, round 2): unlocks.json hidden after an unlock and put back after the settings page found it missing unlocks nothing, for that page and for a new reader", async () => {
  const dir = await caseDir();
  try {
    assert.equal(await storeIn(dir).unlock(helperFor(dir), WT_KEY), true);
    const file = join(dir, UNLOCKS_FILE);
    const copy = await readFile(file);
    await rm(file);
    // The settings server's store (it logs no readings) finds no file, as a page poll does.
    const page = new UnlockStore({ dir, record: async () => undefined, logReadings: false });
    assert.equal((await page.current(helperFor(dir))).unlocked(WT_KEY), false);
    assert.equal(await page.relock(helperFor(dir), WT_KEY), false, "nothing is unlocked to relock");
    await writeFile(file, copy);
    assert.equal((await page.current(helperFor(dir))).unlocked(WT_KEY), false, "the page's store");
    const events: UnlockInvalidEvent[] = [];
    assert.equal((await new UnlockReader({ dir, record: async (event) => void events.push(event) }).current(helperFor(dir))).unlocked(WT_KEY), false, "a new reader");
    assert.deepEqual(events, [{ event: "unlock_invalid", entry: "file", key: null, reason: "rollback" }]);
    // The next unlock goes on above the raised floor and counts.
    assert.equal(await page.unlock(helperFor(dir), WT_KEY), true);
    assert.equal((await storeIn(dir).current(helperFor(dir))).unlocked(WT_KEY), true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("review fix (rollback, round 2): a write whose raise finds the floor already above its generation writes nothing (the file would be void at once)", async () => {
  const dir = await caseDir();
  try {
    // Another process raised the floor between this write's reading of it and its raise.
    const raced: UnlockHelper = { mac: signer(), floor: async ({ raise_to }) => (raise_to === undefined ? { floor: 0 } : { floor: raise_to + 1 }) };
    await assert.rejects(storeIn(dir).unlock(raced, WT_KEY));
    assert.equal(existsSync(join(dir, UNLOCKS_FILE)), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("review fix: the MCP server's view of unlocks.json reads it only; it has no way to unlock or relock", () => {
  const reader = new UnlockReader({ dir: join(repoRoot(), "test-tmp", "never-written"), record: async () => undefined });
  assert.equal("unlock" in reader, false);
  assert.equal("relock" in reader, false);
});

test("grants.json is not touched: the unlock record is a file of its own", async () => {
  const dir = await caseDir();
  try {
    await storeIn(dir).unlock(helperFor(dir), WT_KEY);
    assert.equal(existsSync(join(dir, "grants.json")), false);
    assert.equal(UNLOCKS_FILE, "unlocks.json");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
