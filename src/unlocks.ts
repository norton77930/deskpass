import { randomUUID } from "node:crypto";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { askMacs, fileVersion, LOGGED_KEY_MAX, MAC_PATTERN, macOf, readEntry, renameOver, sameMac, type GrantMac, type MacEntry, type Signed } from "./grants.ts";
import type { UnlockInvalidEvent, UnlockInvalidReason } from "./log.ts";
import { isUnlockableKey } from "./policy.ts";

/**
 * Terminal-unlock ticket 01: the apps the user unlocked from the built-in blocked tier (to `high`)
 * on the settings page, in `unlocks.json` beside grants.json (spec: 解除紀錄的存放):
 *
 *     { "version": 1, "generation": 3,
 *       "unlocks": [{ "key", "created_at", "mac" }],
 *       "file_mac": "..." }
 *
 * A file of its own, so an older Deskpass, which reads grants.json only, never sees an unlock and
 * keeps the app blocked, and grants.json keeps its format. It follows grants.json's rules
 * (src/grants.ts): each `mac` is the helper's `grant_mac` over the entry's other fields as
 * canonical JSON (kind `unlock`), under the same DPAPI-protected key in grants.key; `file_mac` is
 * the same over `{ version, generation, unlock_macs }` (kind `unlock_file`, the entries' MACs in
 * file order); `generation` goes up by one with every write. Terminal-unlock review fix: the
 * helper signs these two kinds with the kind's name in the signed text as well, so no MAC of
 * grants.json stands for one here or the other way round.
 *
 * Terminal-unlock review fix (rollback): a lower generation than this process accepted, or than the
 * helper's floor (`unlock_floor`, kept per data folder in the user's registry, where a writer of
 * files cannot lower it), is a rollback. Every file that verifies raises the floor to its
 * generation, and every write raises it to the new one before the file lands, so an older copy put
 * back unlocks nothing for any process, a restarted one too. grants.json has no such floor yet:
 * it still recognizes a rollback only within one process. Round 2: a reading kept by a process
 * (its file unchanged in modification time and size) that unlocks something is checked against the
 * floor at every check, since a copy put back can keep both; and when the settings server's store
 * finds the file missing or void while the floor is above 0, it raises the floor by one, so the
 * file that was there, hidden and put back, unlocks nothing; a write whose raise finds the floor
 * already above its generation writes nothing.
 *
 * The opposite of grants.json on failure, since an unlock loosens: a file that does not verify
 * (unreadable, no `file_mac` or a wrong one, any entry malformed or with a wrong MAC, a rollback,
 * the key lost) unlocks nothing, logged `unlock_invalid`; while the helper cannot make the MACs or
 * read the floor (`floor_unavailable`), nothing is unlocked either. A verified entry for a key not
 * on the unlockable list (`UNLOCKABLE`, src/policy.ts) is ignored and logged. The file is read again
 * whenever its modification time or size changes, checked at every approval check of an
 * unlockable app, so an unlock or relock made on the settings page counts at a running server's
 * next check. No MCP tool writes it: the MCP server holds an `UnlockReader`, which cannot.
 */

export const UNLOCKS_FILE = "unlocks.json";
export const UNLOCKS_VERSION = 1;
/** An unlocks.json larger than this is not read (`unreadable`); a few entries are a few hundred bytes. */
export const UNLOCKS_MAX_BYTES = 64 * 1024;

export interface Unlock {
  key: string;
  created_at: string;
}

const UNLOCK_FIELDS = ["key", "created_at"] as const;

/**
 * Terminal-unlock review fix (rollback): the helper's `unlock_floor`, the lowest generation of
 * unlocks.json to accept, kept in the user's registry for this data folder where a writer of files
 * cannot lower it. `{}` reads it, `{ raise_to }` raises it to at least that; both answer `{ floor }`.
 */
export type UnlockFloor = (params: { raise_to?: number }) => Promise<unknown>;

/** What reading and writing unlocks.json asks of the helper: its MACs (`grant_mac`) and its floor (`unlock_floor`). */
export interface UnlockHelper {
  mac: GrantMac;
  floor: UnlockFloor;
}

/**
 * What one reading of unlocks.json came to: `valid` (a missing file too; `ignored` entries are
 * verified but not unlockable), `void` as a whole (`reason`), or `unverified` (the helper could not
 * make the MACs, or read the floor, this time). Only a `valid` reading unlocks anything.
 */
export type UnlockVerdict = { state: "valid"; ignored: number } | { state: "void"; reason: UnlockInvalidReason } | { state: "unverified" };

interface Loaded {
  /** The file's modification time and size when read; `missing` when there was none. */
  version: string;
  generation: number;
  /** The verified entries of unlockable keys, which count; none unless the reading is `valid`. */
  unlocks: Signed<Unlock>[];
  verdict: UnlockVerdict;
  /** The event of a `void` reading, which a write over it logs where readings are not logged. */
  voided?: UnlockInvalidEvent;
}

export interface UnlockStoreOptions {
  /** The folder of unlocks.json and grants.key (the grants folder). */
  dir: string;
  /** Writes an `unlock_invalid` event to the log. */
  record: (event: UnlockInvalidEvent) => Promise<void>;
  /**
   * Whether each reading that does not count is logged (`record`), as the MCP server does; true
   * when absent. The settings server, whose page shows the reading, logs only a void reading one
   * of its writes replaces.
   */
  logReadings?: boolean;
}

/**
 * unlocks.json as of the last check, read only: the MCP server's view, which has no way to write
 * the file. One per process; `current` reads the file again when it changed.
 */
export class UnlockReader {
  readonly file: string;
  protected readonly record: UnlockStoreOptions["record"];
  protected readonly logReadings: boolean;
  protected loaded: Loaded | undefined;
  /** The highest generation this store has accepted or written; a lower one is a rollback. */
  protected highWater = 0;
  /** Whether the last floor asked of the helper could not be had (`floor_unavailable` is logged once until one is). */
  private floorFailing = false;

  constructor(options: UnlockStoreOptions) {
    this.file = path.join(options.dir, UNLOCKS_FILE);
    this.record = options.record;
    this.logReadings = options.logReadings ?? true;
  }

  /** The unlocks that count, the file read again when it changed; none when it could not be verified now. */
  async current(helper: UnlockHelper): Promise<UnlockView> {
    const loaded = await this.load(helper);
    return new UnlockView(loaded ?? { version: "", generation: this.highWater, unlocks: [], verdict: { state: "unverified" } });
  }

  /**
   * The helper's floor, raised first to `raiseTo` when given; undefined when it could not be had,
   * logged `floor_unavailable` (once, until a floor is had again).
   */
  protected async floorOf(helper: UnlockHelper, raiseTo?: number): Promise<number | undefined> {
    let answer: unknown;
    try {
      answer = await helper.floor(raiseTo === undefined ? {} : { raise_to: raiseTo });
    } catch {
      answer = undefined;
    }
    const floor = typeof answer === "object" && answer !== null ? (answer as { floor?: unknown }).floor : undefined;
    if (Number.isSafeInteger(floor) && (floor as number) >= 0) {
      this.floorFailing = false;
      return floor as number;
    }
    if (!this.floorFailing) {
      this.floorFailing = true;
      if (this.logReadings) await this.record(invalid("file", null, "floor_unavailable"));
    }
    return undefined;
  }

  /**
   * Terminal-unlock review fix (rollback, round 2): what a reading in which no file counts (none
   * there, or a void one) leaves behind; true when done, false when the floor could not be had.
   * Nothing for a reader: only the settings server's store remembers it (`UnlockStore.remember`).
   * `serialized` is true when the reading is part of one of that store's writes.
   */
  protected async remember(_helper: UnlockHelper, _version: string | null, _serialized: boolean): Promise<boolean> {
    return true;
  }

  /**
   * The file as last read, or read again (and verified) when it changed; undefined when it could not
   * be verified now. `serialized`: the reading is part of one of the store's writes.
   */
  protected async load(helper: UnlockHelper, serialized = false): Promise<Loaded | undefined> {
    const before = await fileVersion(this.file);
    if (this.loaded && before.version !== null && this.loaded.version === before.version) {
      const kept = this.loaded;
      // Terminal-unlock review fix (rollback, round 2): a copy put back keeps its modification time
      // (and its size), so it can match the reading kept here though a newer file came in between,
      // unread; a kept reading that unlocks something is checked against the floor every time, and
      // read again when it is below it. One that unlocks nothing asks no floor.
      if (kept.unlocks.length === 0) return kept;
      const floor = await this.floorOf(helper);
      if (floor === undefined) return undefined;
      if (kept.generation >= floor) return kept;
      this.loaded = undefined;
    }
    const version = before.version ?? "";
    const settle = async (result: Loaded, events: UnlockInvalidEvent[]): Promise<Loaded | undefined> => {
      if ((before.version === "missing" || result.verdict.state === "void") && !(await this.remember(helper, before.version, serialized))) return undefined;
      if (this.logReadings) for (const event of events) await this.record(event);
      // Kept only when the file did not change while it was read; otherwise it is read again next time.
      this.loaded = before.version !== null && (await fileVersion(this.file)).version === before.version ? result : undefined;
      return result;
    };
    // A reading that does not count keeps the generation this store accepted.
    const voided = (entry: "file" | "unlock", key: string | null, reason: UnlockInvalidReason) => {
      const event = invalid(entry, key, reason);
      return settle({ version, generation: this.highWater, unlocks: [], verdict: { state: "void", reason }, voided: event }, [event]);
    };

    const parsed = await this.read(before);
    if (parsed === null) return voided("file", null, "unreadable");
    // Only a missing file is unsealed: any file there, empty or not, must carry its file_mac.
    if (before.version !== "missing" && parsed.fileMac === undefined) return voided("file", null, "not_signed");
    const storedMacs = parsed.unlocks.map(macOf);
    if (storedMacs.some((stored) => stored === null)) return voided("unlock", keyOf(parsed.unlocks[storedMacs.indexOf(null)]), "malformed");
    const entries: Signed<Unlock>[] = [];
    for (const value of parsed.unlocks) {
      const entry = readEntry<Unlock>(value, UNLOCK_FIELDS);
      if (!entry) return voided("unlock", keyOf(value), "malformed");
      entries.push(entry);
    }
    let floor = 0;
    if (parsed.fileMac !== undefined) {
      const request: MacEntry[] = [
        ...entries.map(({ mac: _mac, ...fields }) => ({ kind: "unlock" as const, fields })),
        { kind: "unlock_file", fields: { version: UNLOCKS_VERSION, generation: parsed.generation, unlock_macs: storedMacs as string[] } },
      ];
      const answer = await askMacs(helper.mac, request);
      if (!answer) return undefined;
      if (answer.keyState !== "ok") return voided("file", null, "key_lost");
      if (!sameMac(parsed.fileMac, answer.macs[entries.length] ?? "")) return voided("file", null, "bad_mac");
      const forged = entries.findIndex((entry, index) => !sameMac(entry.mac, answer.macs[index] ?? ""));
      if (forged >= 0) return voided("unlock", entries[forged]!.key, "bad_mac");
      // A file that verifies raises the floor to its generation (or the highest this store
      // accepted), so an older copy put back later is a rollback for every process, a restarted
      // one too; a file below the floor leaves it as it is, and is the rollback.
      const had = await this.floorOf(helper, Math.max(parsed.generation, this.highWater));
      if (had === undefined) return undefined;
      floor = had;
    }
    // An older copy of the file (or none) after a newer one was accepted: a rollback.
    if (parsed.generation < Math.max(this.highWater, floor)) return voided("file", null, "rollback");
    this.highWater = parsed.generation;
    const events: UnlockInvalidEvent[] = [];
    const unlocks: Signed<Unlock>[] = [];
    for (const entry of entries) {
      if (isUnlockableKey(entry.key)) unlocks.push(entry);
      else events.push(invalid("unlock", entry.key, "not_unlockable"));
    }
    return settle({ version, generation: parsed.generation, unlocks, verdict: { state: "valid", ignored: events.length } }, events);
  }

  /** The file's parts, none when there is no file, or null when it is not a version 1 unlocks file. */
  private async read(before: { version: string | null; size: number }): Promise<ParsedFile | null> {
    if (before.version === "missing") return { generation: 0, unlocks: [] };
    if (before.size > UNLOCKS_MAX_BYTES) return null;
    let bytes: Buffer;
    try {
      bytes = await readFile(this.file);
    } catch (error) {
      return (error as { code?: unknown }).code === "ENOENT" ? { generation: 0, unlocks: [] } : null;
    }
    return bytes.length > UNLOCKS_MAX_BYTES ? null : parseFile(bytes.toString("utf8"));
  }
}

/**
 * unlocks.json, read and written: the settings server's, its only writer (terminal-unlock ticket
 * 03: `unlock` after the user's confirm in the native window, `relock` at once).
 */
export class UnlockStore extends UnlockReader {
  private writes: Promise<unknown> = Promise.resolve();

  /**
   * Terminal-unlock review fix (rollback, round 2): when this store finds unlocks.json missing or
   * void while the floor is above 0, it raises the floor by one, so the file that was there (hidden
   * and put back later) is below the floor and unlocks nothing for any process. It runs in turn
   * with this store's writes, and only while the file is still the one the reading found, so it
   * never voids a file one of its writes is landing (the floor is raised before the rename).
   */
  protected override remember(helper: UnlockHelper, version: string | null, serialized: boolean): Promise<boolean> {
    const raise = async () => {
      if ((await fileVersion(this.file)).version !== version) return true;
      const floor = await this.floorOf(helper);
      if (floor === undefined) return false;
      return floor === 0 || (await this.floorOf(helper, floor + 1)) !== undefined;
    };
    return serialized ? raise() : this.serial(raise);
  }

  /** Runs `task` after this store's writes (and raises) before it, one at a time. */
  private serial<T>(task: () => Promise<T>): Promise<T> {
    const run = this.writes.then(task);
    this.writes = run.catch(() => undefined);
    return run;
  }

  /**
   * Unlocks the app of `key` (on the unlockable list, else a RangeError) as of `now`; false, and
   * nothing written, when the reading the write starts from already unlocks it. This loosens an
   * app: only a change the user confirmed in the native confirm window may call it.
   */
  unlock(helper: UnlockHelper, key: string, now = Date.now()): Promise<boolean> {
    if (!isUnlockableKey(key)) return Promise.reject(new RangeError("only an app on the unlockable list can be unlocked"));
    return this.update(helper, (unlocks) => {
      if (unlocks.some((entry) => entry.key === key)) return false;
      unlocks.push({ key, created_at: new Date(now).toISOString() });
      return true;
    });
  }

  /** Removes the unlock of `key` (a relock, which needs no confirm); false, and nothing written, when it had none. */
  relock(helper: UnlockHelper, key: string): Promise<boolean> {
    return this.update(helper, (unlocks) => {
      const before = unlocks.length;
      unlocks.splice(0, unlocks.length, ...unlocks.filter((entry) => entry.key !== key));
      return unlocks.length !== before;
    });
  }

  /**
   * One write, as grants.json's (`GrantStore.update`): the unlocks that count as of now (none from
   * a reading that did not verify; ignored entries are dropped), changed by `change` (false:
   * nothing to write), each signed again, the file signed with the next generation, written to a
   * temporary file in the same folder and renamed over unlocks.json. The next generation is above
   * the file's, this store's and the helper's floor (so it moves forward after the file was deleted
   * or the floor's registry key made again), and the floor is raised to it before the rename, so
   * the floor never lags behind the file. Should the file change between the reading and the
   * rename, the write starts over from the new file. Should the key turn out to be new while the
   * reading had unlocks, they are not signed under it: the write starts over and the reading, read
   * under the new key, unlocks nothing. Writes of this store run one at a time; a reading the
   * helper could not verify, or a floor it could not read or raise, is an error.
   */
  private update(helper: UnlockHelper, change: (unlocks: Unlock[]) => boolean): Promise<boolean> {
    return this.serial(async () => {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const loaded = await this.load(helper, true);
        if (!loaded) throw new Error("unlocks.json could not be verified");
        const unlocks = loaded.unlocks.map(({ mac: _mac, ...unlock }) => unlock);
        if (!change(unlocks)) return false;
        const signed = unlocks.length === 0 ? { macs: [], keyState: "ok" as const } : await askMacs(helper.mac, unlocks.map((fields) => ({ kind: "unlock" as const, fields })));
        if (!signed) throw new Error("the helper did not sign the unlocks");
        if (signed.keyState !== "ok" && loaded.unlocks.length > 0) {
          // The unlocks were verified under a key that is gone: void them, as a reading would have.
          await this.record(invalid("file", null, "key_lost"));
          this.loaded = { version: loaded.version, generation: loaded.generation, unlocks: [], verdict: { state: "void", reason: "key_lost" } };
          continue;
        }
        const floor = await this.floorOf(helper);
        if (floor === undefined) throw new Error("the helper did not read the floor of unlocks.json");
        const generation = Math.max(loaded.generation, this.highWater, floor) + 1;
        const sealed = await askMacs(helper.mac, [{ kind: "unlock_file", fields: { version: UNLOCKS_VERSION, generation, unlock_macs: signed.macs } }]);
        if (!sealed || (sealed.keyState !== "ok" && loaded.unlocks.length > 0)) throw new Error("the helper did not sign unlocks.json");
        const content = { version: UNLOCKS_VERSION, generation, unlocks: unlocks.map((unlock, index) => ({ ...unlock, mac: signed.macs[index] })), file_mac: sealed.macs[0] };
        await mkdir(path.dirname(this.file), { recursive: true });
        const temp = `${this.file}.${process.pid}.${randomUUID()}.tmp`;
        try {
          await writeFile(temp, `${JSON.stringify(content, null, 2)}\n`, "utf8");
          if ((await fileVersion(this.file)).version !== loaded.version) {
            await unlink(temp);
            this.loaded = undefined;
            continue;
          }
          const raised = await this.floorOf(helper, generation);
          if (raised === undefined) throw new Error("the helper did not raise the floor of unlocks.json");
          // Terminal-unlock review fix (round 2): a floor already above this generation would void the file at once.
          if (raised > generation) throw new Error("the floor of unlocks.json is already above the generation being written");
          await renameOver(temp, this.file);
        } catch (error) {
          await unlink(temp).catch(() => undefined);
          throw error;
        }
        // Terminal-unlock review fix: a void reading this write replaced is logged here, where readings are not.
        if (!this.logReadings && loaded.voided) await this.record(loaded.voided);
        this.highWater = Math.max(this.highWater, generation);
        // Read (and verified) again at the next check, like any change to the file.
        this.loaded = undefined;
        return true;
      }
      throw new Error("unlocks.json kept changing while it was written");
    });
  }
}

/** The unlocks that count, as of one check. */
export class UnlockView {
  private readonly loaded: Loaded;

  constructor(loaded: Loaded) {
    this.loaded = loaded;
  }

  /** Whether the app of identity key `key` is unlocked: a verified, unlockable entry of a reading that verified. */
  unlocked(key: string): boolean {
    return this.loaded.verdict.state === "valid" && this.loaded.unlocks.some((entry) => entry.key === key);
  }

  /** The unlocks that count, without their MACs. */
  entries(): Unlock[] {
    return this.loaded.unlocks.map(({ mac: _mac, ...unlock }) => unlock);
  }

  /** Whether the reading behind this view verified (`UnlockVerdict`). */
  verdict(): UnlockVerdict {
    return this.loaded.verdict;
  }
}

interface ParsedFile {
  generation: number;
  unlocks: unknown[];
  fileMac?: string;
}

function invalid(entry: "file" | "unlock", key: string | null, reason: UnlockInvalidReason): UnlockInvalidEvent {
  return { event: "unlock_invalid", entry, key: key === null ? null : Array.from(key).slice(0, LOGGED_KEY_MAX).join(""), reason };
}

function keyOf(value: unknown): string | null {
  const key = typeof value === "object" && value !== null ? (value as { key?: unknown }).key : undefined;
  return typeof key === "string" ? key : null;
}

/**
 * The file's parts, or null when it is not a version 1 unlocks file: not a JSON object, another
 * version, `unlocks` not an array, a generation that is not a whole number, a `file_mac` that is
 * not 64 hex digits, or a field it does not have.
 */
function parseFile(text: string): ParsedFile | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const { version, generation, unlocks, file_mac: fileMac, ...rest } = value as Record<string, unknown>;
  if (version !== UNLOCKS_VERSION || Object.keys(rest).length > 0) return null;
  if (unlocks !== undefined && !Array.isArray(unlocks)) return null;
  if (generation !== undefined && !(Number.isSafeInteger(generation) && (generation as number) >= 0)) return null;
  if (fileMac !== undefined && !(typeof fileMac === "string" && MAC_PATTERN.test(fileMac))) return null;
  return {
    generation: (generation as number | undefined) ?? 0,
    unlocks: (unlocks as unknown[] | undefined) ?? [],
    ...(fileMac === undefined ? {} : { fileMac: fileMac as string }),
  };
}
