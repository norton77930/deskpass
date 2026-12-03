// Scripted stand-in for the Rust helper. Speaks the JSON-lines protocol.
import { createHmac } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import process, { argv, exit, stderr, stdin, stdout } from "node:process";

const args = parseArgs(argv.slice(2));
const script = JSON.parse(readFileSync(args.script, "utf8"));

if (script.markerPath) writeFileSync(script.markerPath, "started");
// Open-source ticket 03: the arguments each start of the helper was given, one JSON line per start.
if (script.argsPath) appendFileSync(script.argsPath, `${JSON.stringify(argv.slice(2))}\n`);

writeLine({ event: "ready" });

if (args.serverPid) {
  const timer = setInterval(() => {
    try {
      process.kill(Number(args.serverPid), 0);
    } catch {
      exit(0);
    }
  }, 500);
  timer.unref();
}

// Lines end at "\n" only, as the real helper reads them: node:readline would also end one at U+2028 or U+2029,
// which JSON leaves unescaped inside a string (ticket 94's odd display name).
let pending = "";
stdin.setEncoding("utf8");
stdin.on("data", (chunk) => {
  pending += chunk;
  let end;
  while ((end = pending.indexOf("\n")) >= 0) {
    const line = pending.slice(0, end).replace(/\r$/, "");
    pending = pending.slice(end + 1);
    void handleLine(line);
  }
});

async function handleLine(line) {
  if (!line.trim()) return;
  let request;
  try {
    request = JSON.parse(line);
  } catch {
    stderr.write("fake-helper: request is not json\n");
    return;
  }
  // `at` is when the request arrived, so tests can tell what was sent while another was answered.
  if (script.logPath) appendFileSync(script.logPath, `${JSON.stringify({ ...request, at: Date.now() })}\n`);
  const queue = script.handlers?.[request.method];
  const scripted = queue && queue.length > 0;
  const step = scripted ? queue.shift() : defaultStep(request.method, request.params ?? {});
  // Saved only when a step was taken: several fakes can share one script (the settings server starts
  // helpers of its own for the Start Menu and for each confirm), and one that took nothing must not put
  // back, from its older copy, a step another one has taken.
  if (scripted) saveScript();
  // Terminal-unlock ticket 03: a step held until the file `waitFor` appears (the capture launcher's
  // confirm window, open until it is told the answer); the file's JSON is the rest of the step
  // (`result`, `error`, ...), and the file is removed once read.
  if (typeof step.waitFor === "string") Object.assign(step, await heldStep(step.waitFor));
  if (step.delayMs) await delay(step.delayMs);
  if (step.stderr) stderr.write(step.stderr.endsWith("\n") ? step.stderr : `${step.stderr}\n`);
  for (const event of step.events ?? []) writeLine(event);
  if (step.exit !== undefined) {
    await delay(50);
    exit(step.exit === true ? 1 : step.exit);
  }
  if (typeof step.raw === "string") {
    stdout.write(step.raw.endsWith("\n") ? step.raw : `${step.raw}\n`);
    return;
  }
  const response = step.error ? { id: request.id, ok: false, error: step.error } : { id: request.id, ok: true, result: step.result ?? {} };
  // Events the helper sends just after this response, while no request is in flight (as its stop
  // notifier writes `stopped` right after answering the request it interrupted). One write, so the
  // server reads them together: the real helper refuses input after a stop (`main.rs` dispatch),
  // which this fake does not, so a next request sent between two reads would wrongly succeed.
  stdout.write([response, ...(step.eventsAfter ?? [])].map((value) => `${JSON.stringify(value)}\n`).join(""));
}

function defaultStep(method, params) {
  if (method === "grant_mac") return grantMac(params);
  if (method === "unlock_floor") return unlockFloor(params);
  if (method === "ping") return { result: { version: script.version ?? "20", ...(script.build === undefined ? {} : { build: script.build }) } };
  // Terminal-unlock ticket 05: unless a test scripts it, the process runs in no Windows Terminal (a chain of the process alone).
  if (method === "process_ancestors") return { result: { chain: [{ pid: params.pid, path: process.execPath, started_ms: Date.now(), package_family_name: null }], complete: true } };
  return { result: {} };
}

// A helper the server kills mid-write must not leave a half-written script for its replacement to read,
// so the script is written beside it and renamed over it. A rename refused while a reader has the file open
// is retried, and falls back to the plain write.
function saveScript() {
  const temp = `${args.script}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify(script));
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try {
      renameSync(temp, args.script);
      return;
    } catch {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
    }
  }
  writeFileSync(args.script, JSON.stringify(script));
  rmSync(temp, { force: true });
}

// Ticket 94: the helper's `grant_mac` with fixed test keys. The real helper keeps a random key under DPAPI in
// grants.key; this one keeps one of two fixed keys there as hex, so a test can sign entries itself
// (`FAKE_GRANT_KEY` in test/grants.test.ts). A missing file gets the first key (`created`); a file that holds no
// key gets the second (`lost_recreated`), as the real helper makes a new key when the old one cannot be unlocked.
// It checks and canonicalizes each entry as `helper/src/grants.rs` does: exactly the kind's fields, of their types,
// as JSON with the names sorted and no whitespace.
// Test-only HMAC keys, not real keys: fixed values so tests can sign grants.json entries themselves.
const GRANT_KEY = "0f1e2d3c4b5a69788796a5b4c3d2e1f000112233445566778899aabbccddeeff";
const RECREATED_GRANT_KEY = "ffeeddccbbaa99887766554433221100f0e1d2c3b4a5968778695a4b3c2d1e0f";
const isString = (value) => typeof value === "string";
const isCount = (value) => Number.isSafeInteger(value) && value >= 0;
const isMacList = (value) => Array.isArray(value) && value.every(isString);
const MAC_FIELDS = {
  grant: { key: isString, display_name: isString, path: isString, created_at: isString, last_used_at: isString },
  raised: { key: isString, tier: isString, created_at: isString },
  file: { version: isCount, generation: isCount, grant_macs: isMacList, raised_macs: isMacList },
  // Terminal-unlock ticket 01: an entry of unlocks.json and that file itself.
  unlock: { key: isString, created_at: isString },
  unlock_file: { version: isCount, generation: isCount, unlock_macs: isMacList },
};
// A test case's folders: the OS temp folder and this repository's test-tmp. The fake never touches a grants.key
// elsewhere, such as the user's own under %LOCALAPPDATA%\deskpass, whatever folder a server under test starts it with.
const GRANT_KEY_ROOTS = [tmpdir(), join(dirname(fileURLToPath(import.meta.url)), "..", "test-tmp")].map((root) => resolve(root).toLowerCase() + sep);

function canonicalMacEntry(entry) {
  if (typeof entry !== "object" || entry === null || Object.keys(entry).length !== 2) return null;
  const types = Object.hasOwn(MAC_FIELDS, entry.kind) ? MAC_FIELDS[entry.kind] : undefined;
  const fields = entry.fields;
  if (!types || typeof fields !== "object" || fields === null || Array.isArray(fields)) return null;
  const names = Object.keys(fields);
  if (names.length !== Object.keys(types).length || !names.every((name) => Object.hasOwn(types, name) && types[name](fields[name]))) return null;
  // Terminal-unlock review fix (protocol 20): unlocks.json's kinds sign their kind's name too.
  const signed = entry.kind === "unlock" || entry.kind === "unlock_file" ? { ...fields, kind: entry.kind } : fields;
  return JSON.stringify(Object.fromEntries(Object.keys(signed).sort().map((name) => [name, signed[name]])));
}

// Ticket 95: like the real helper, the key is in the folder the fake was started with (`--grants-dir`); a
// request naming a key file is refused. Without the flag both refuse (ticket 96: Node always passes it), and
// the fake also refuses a folder outside the test folders, so a test can never reach the user's folder.
function grantMac(params) {
  const payloads = Array.isArray(params.entries) ? params.entries.map(canonicalMacEntry) : null;
  if ("key_path" in params || payloads === null || payloads.some((payload) => payload === null)) {
    return { error: { code: "invalid_params", message: "entries are required, and key_path is not a parameter." } };
  }
  if (typeof args.grantsDir !== "string") {
    stderr.write("fake-helper: grant_mac without --grants-dir\n");
    return { error: { code: "internal", message: "The fake helper was started without --grants-dir." } };
  }
  const keyPath = join(args.grantsDir, "grants.key");
  if (!GRANT_KEY_ROOTS.some((root) => resolve(keyPath).toLowerCase().startsWith(root))) {
    stderr.write(`fake-helper: refusing a grants.key outside the test folders: ${keyPath}\n`);
    return { error: { code: "internal", message: "The fake helper only keeps a grants.key under a temp folder." } };
  }
  let stored;
  try {
    stored = readFileSync(keyPath, "utf8");
  } catch {
    stored = null;
  }
  let key = stored;
  let keyState = "ok";
  if (stored === null || !/^[0-9a-f]{64}$/.test(stored)) {
    key = stored === null ? GRANT_KEY : RECREATED_GRANT_KEY;
    keyState = stored === null ? "created" : "lost_recreated";
    mkdirSync(dirname(keyPath), { recursive: true });
    writeFileSync(keyPath, key);
  }
  const macs = payloads.map((payload) => createHmac("sha256", Buffer.from(key, "hex")).update(payload, "utf8").digest("hex"));
  return { result: { macs, key_state: keyState } };
}

// Terminal-unlock review fix (rollback): the helper's `unlock_floor`, which the real helper keeps in HKCU per data
// folder. The fake keeps it in `UNLOCK_FLOOR_FILE` in the case's folder (`--grants-dir`), so every fake of one case
// shares it, as helpers of one user share the registry, and a test can read or set it (`test/terminal-unlock.test.ts`).
// `{}` reads it, `{ raise_to }` raises it, never lowers; refused as the real helper refuses.
const UNLOCK_FLOOR_FILE = "unlock-floor.fake";
const MAX_FLOOR = Number.MAX_SAFE_INTEGER;

function unlockFloor(params) {
  const names = typeof params === "object" && params !== null && !Array.isArray(params) ? Object.keys(params) : null;
  const raiseTo = params?.raise_to;
  const valid = names !== null && (names.length === 0 || (names.length === 1 && names[0] === "raise_to" && Number.isSafeInteger(raiseTo) && raiseTo >= 0 && raiseTo <= MAX_FLOOR));
  if (!valid) return { error: { code: "invalid_params", message: "params must be {} or { raise_to: a whole number from 0 to 2^53 - 1 }." } };
  if (typeof args.grantsDir !== "string") return { error: { code: "internal", message: "The fake helper was started without --grants-dir." } };
  const file = join(args.grantsDir, UNLOCK_FLOOR_FILE);
  if (!GRANT_KEY_ROOTS.some((root) => resolve(file).toLowerCase().startsWith(root))) {
    return { error: { code: "internal", message: "The fake helper only keeps a floor under a temp folder." } };
  }
  let floor = 0;
  try {
    floor = Number(readFileSync(file, "utf8"));
  } catch {
    floor = 0;
  }
  if (!Number.isSafeInteger(floor) || floor < 0) return { error: { code: "internal", message: "The unlock floor is not a number." } };
  if (names.length === 1 && raiseTo > floor) {
    floor = raiseTo;
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, String(floor));
  }
  return { result: { floor } };
}

function writeLine(value) {
  stdout.write(`${JSON.stringify(value)}\n`);
}

/** Waits until `file` can be read as JSON, removes it, and returns what it held. */
async function heldStep(file) {
  for (;;) {
    let text = null;
    try {
      text = readFileSync(file, "utf8");
    } catch {
      text = null;
    }
    if (text !== null) {
      try {
        const rest = JSON.parse(text);
        rmSync(file, { force: true });
        return rest;
      } catch {
        // Still being written: read it again at the next turn.
      }
    }
    await delay(100);
  }
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseArgs(parts) {
  const parsed = {};
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i];
    if (part === "--script") parsed.script = parts[++i];
    else if (part === "--server-pid") parsed.serverPid = parts[++i];
    else if (part === "--grants-dir") parsed.grantsDir = parts[++i];
    else if (part === "--lang") parsed.lang = parts[++i];
  }
  if (!parsed.script) {
    stderr.write("fake-helper: --script is required\n");
    exit(2);
  }
  return parsed;
}
