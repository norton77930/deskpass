import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { delimiter, dirname, join, parse, relative } from "node:path";
import { test } from "node:test";
import { repoRoot } from "./harness.ts";

// The messages are pinned to Traditional Chinese with DESKPASS_LANG unless a test asks for English (ticket 04).
// Ticket 134. install.ps1 runs here with -SkipShellIntegration and LOCALAPPDATA pointing at a
// temporary folder: nothing outside that folder is touched (no MCP registration, no shortcut).
// Ticket 11 tests run the whole script (no -SkipShellIntegration) with LOCALAPPDATA and APPDATA in a temporary
// folder, a PATH that has either no claude or a fake claude.cmd, and a Set-Clipboard function defined before the
// script runs (it shadows the cmdlet), so neither the real Claude Code config nor the real clipboard is touched.
// The agent skill step: every run also points CLAUDE_CONFIG_DIR and USERPROFILE at folders inside the temporary
// folder, so the real ~/.claude (where the skill would be installed) is never read or written.

async function workDir(): Promise<string> {
  await mkdir(join(repoRoot(), "test-tmp"), { recursive: true });
  return mkdtemp(join(repoRoot(), "test-tmp", "install-script-"));
}

async function put(root: string, files: Record<string, string>): Promise<void> {
  for (const [file, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, file)), { recursive: true });
    await writeFile(join(root, file), content);
  }
}

/** An unzipped package as install.ps1 expects it (no node_modules). */
async function makePackage(root: string, version: string): Promise<string> {
  const dir = join(root, `package-${version}`);
  await put(dir, {
    "dist/index.js": `server ${version}`,
    "dist/deskpass-helper.exe": "helper",
    "dist/helper-build.json": "{}",
    "package.json": "{}",
    "README.md": "readme",
    "deskpass-settings.vbs": "vbs",
    "uninstall.ps1": "uninstall",
    "skills/deskpass/SKILL.md": `skill ${version}`,
    "skills/deskpass/references/errors.md": `errors ${version}`,
    VERSION: `${version}\n`,
  });
  await writeFile(join(dir, "install.ps1"), await readFile(join(repoRoot(), "packaging", "install.ps1")));
  return dir;
}

/** Where a run's Claude Code config folder lives when a test does not choose: inside the run's own temporary folder, not created. */
function isolatedClaudeEnv(dir: string): Record<string, string> {
  return { CLAUDE_CONFIG_DIR: join(dir, "claude-config"), USERPROFILE: join(dir, "home") };
}

function install(packageDir: string, localAppData: string, lang = "zh-TW"): { code: number | null; output: string } {
  const script = join(packageDir, "install.ps1");
  const result = spawnSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-ExecutionPolicy",
      "Bypass",
      "-Command",
      `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; & '${script}' -SkipShellIntegration; exit $LASTEXITCODE`,
    ],
    {
      encoding: "utf8",
      env: { ...process.env, ...isolatedClaudeEnv(dirname(localAppData)), LOCALAPPDATA: localAppData, DESKPASS_LANG: lang },
      timeout: 120_000,
    },
  );
  return { code: result.status, output: `${result.stdout}${result.stderr}` };
}

test("a fresh install copies the few files, with no node_modules", async () => {
  const dir = await workDir();
  try {
    const localAppData = join(dir, "local");
    await mkdir(localAppData);
    const result = install(await makePackage(dir, "1.2.3"), localAppData);
    assert.equal(result.code, 0, result.output);
    assert.match(result.output, /安裝 Deskpass 1\.2\.3/);
    const programDir = join(localAppData, "Programs", "Deskpass");
    assert.equal(await readFile(join(programDir, "dist", "index.js"), "utf8"), "server 1.2.3");
    assert.equal(existsSync(join(programDir, "node_modules")), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("installing the same version over an old install with node_modules says reinstall and removes node_modules and node_modules.old-*", async () => {
  const dir = await workDir();
  try {
    const localAppData = join(dir, "local");
    const programDir = join(localAppData, "Programs", "Deskpass");
    await put(programDir, {
      VERSION: "1.2.3\n",
      "dist/index.js": "old server",
      "dist/panel.js": "a file the new version does not ship",
      "node_modules/zod/package.json": "{}",
      "node_modules.old-1/zod/package.json": "{}",
      "node_modules.old-2/x/y.js": "",
    });
    const result = install(await makePackage(dir, "1.2.3"), localAppData);
    assert.equal(result.code, 0, result.output);
    assert.match(result.output, /重新安裝 Deskpass 1\.2\.3\(覆蓋現有的\)/);
    assert.doesNotMatch(result.output, /升級 Deskpass/);
    assert.equal(await readFile(join(programDir, "dist", "index.js"), "utf8"), "server 1.2.3");
    assert.equal(existsSync(join(programDir, "dist", "panel.js")), false);
    for (const name of ["node_modules", "node_modules.old-1", "node_modules.old-2"]) {
      assert.equal(existsSync(join(programDir, name)), false, name);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("installing a different version says upgrade from the old to the new", async () => {
  const dir = await workDir();
  try {
    const localAppData = join(dir, "local");
    const programDir = join(localAppData, "Programs", "Deskpass");
    await put(programDir, { VERSION: "1.0.0\n", "dist/index.js": "old server" });
    const result = install(await makePackage(dir, "1.1.0"), localAppData);
    assert.equal(result.code, 0, result.output);
    assert.match(result.output, /升級 Deskpass 1\.0\.0 → 1\.1\.0/);
    assert.doesNotMatch(result.output, /重新安裝/);
    assert.equal((await readFile(join(programDir, "VERSION"), "utf8")).trim(), "1.1.0");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("with DESKPASS_LANG=en the messages are English with no CJK", async () => {
  const dir = await workDir();
  try {
    const localAppData = join(dir, "local");
    await mkdir(localAppData);
    const result = install(await makePackage(dir, "1.2.3"), localAppData, "en");
    assert.equal(result.code, 0, result.output);
    assert.match(result.output, /Installing Deskpass 1\.2\.3/);
    assert.doesNotMatch(result.output, /[\u3000-\u9fff\uff00-\uffef]/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// -SkipShellIntegration ends the script before its closing message, so that wording is checked in the source.
test("the closing message says reinstall only for the same version", async () => {
  const script = await readFile(join(repoRoot(), "packaging", "install.ps1"), "utf8");
  assert.match(script, /if \(\$reinstall\) \{\s*Write-Host \(Msg "doneReinstall"\)/);
  assert.match(script, /elseif \(\$upgrade\) \{\s*Write-Host \(Msg "doneUpgrade"\)/);
  assert.match(script, /doneReinstall\s*= "重新安裝完成。請重新啟動你的 AI client/);
  assert.match(script, /doneUpgrade\s*= "升級完成。/);
  assert.match(script, /if \(\$oldVersion -eq \$version\)/);
});

// ---- Ticket 11: MCP clients other than Claude Code ------------------------------------------------------------

/** PATH without any directory that holds a claude command. */
function pathWithoutClaude(): string {
  const entries = (process.env.PATH ?? "").split(delimiter).filter((entry) => {
    if (entry === "") return false;
    return !["claude.exe", "claude.cmd", "claude.bat", "claude.ps1", "claude"].some((name) => existsSync(join(entry, name)));
  });
  return entries.join(delimiter);
}

interface FullInstall {
  code: number | null;
  output: string;
  clipboard: string | undefined;
  claudeLog: string | undefined;
  localAppData: string;
}

/**
 * Runs the whole install.ps1 (shortcut and MCP registration included) inside `dir`. `claude` is "none" (not on PATH)
 * or "fake" (a claude.cmd that logs its arguments and exits 0). `clipboard` is "stub" (Set-Clipboard writes to a
 * file) or "broken" (Set-Clipboard throws). `env` overrides the isolated CLAUDE_CONFIG_DIR / USERPROFILE (an empty
 * string counts as not set). `cwd` is the current directory the script starts in (default: the repository).
 */
async function installFull(
  dir: string,
  version: string,
  lang: string,
  claude: "none" | "fake",
  clipboard: "stub" | "broken" = "stub",
  env: Record<string, string> = {},
  cwd?: string,
): Promise<FullInstall> {
  const localAppData = join(dir, "local");
  const appData = join(dir, "roaming");
  await mkdir(localAppData, { recursive: true });
  await mkdir(appData, { recursive: true });
  const claudeLogFile = join(dir, "claude-calls.txt");
  const clipboardFile = join(dir, "clipboard.txt");
  let path = pathWithoutClaude();
  if (claude === "fake") {
    const binDir = join(dir, "fake-bin");
    await put(binDir, { "claude.cmd": `@echo off\r\necho %*>> "${claudeLogFile}"\r\nexit /b 0\r\n` });
    path = `${binDir}${delimiter}${path}`;
  }
  const setClipboard =
    clipboard === "stub"
      ? `function Set-Clipboard { param([Parameter(ValueFromPipeline=$true)]$Value) Set-Content -LiteralPath '${clipboardFile}' -Value $Value -Encoding UTF8 }`
      : `function Set-Clipboard { param($Value) throw 'clipboard is not available here' }`;
  const script = join(await makePackage(dir, version), "install.ps1");
  const result = spawnSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-ExecutionPolicy",
      "Bypass",
      "-Command",
      `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; ${setClipboard}; & '${script}'; exit $LASTEXITCODE`,
    ],
    {
      encoding: "utf8",
      cwd,
      env: { ...process.env, ...isolatedClaudeEnv(dir), ...env, LOCALAPPDATA: localAppData, APPDATA: appData, DESKPASS_LANG: lang, PATH: path },
      timeout: 120_000,
    },
  );
  const readIf = async (file: string) => (existsSync(file) ? (await readFile(file, "utf8")).replace(/^﻿/, "") : undefined);
  return {
    code: result.status,
    output: `${result.stdout}${result.stderr}`,
    clipboard: await readIf(clipboardFile),
    claudeLog: await readIf(claudeLogFile),
    localAppData,
  };
}

function expectedDefinition(localAppData: string): unknown {
  return {
    mcpServers: { deskpass: { command: "node", args: [join(localAppData, "Programs", "Deskpass", "dist", "index.js")] } },
  };
}

test("without claude on PATH the install completes, prints the MCP server definition and copies it to the clipboard", async () => {
  const dir = await workDir();
  try {
    const result = await installFull(dir, "1.2.3", "en", "none");
    assert.equal(result.code, 0, result.output);
    assert.ok(result.clipboard !== undefined, `Set-Clipboard was not called\n${result.output}`);
    assert.deepEqual(JSON.parse(result.clipboard), expectedDefinition(result.localAppData));
    assert.ok(result.output.includes(result.clipboard.trim()), `the printed definition differs from the clipboard\n${result.output}`);
    assert.match(result.output, /Copied the definition above to the clipboard/);
    assert.match(result.output, /CodeBuddy, Cursor, Claude Desktop, Codex CLI/);
    // Claude Code users still get their one-liner, worded as an option rather than an error.
    assert.match(result.output, /claude mcp add --scope user --transport stdio deskpass -- node "/);
    assert.match(result.output, /Install complete\. Restart your AI client/);
    assert.doesNotMatch(result.output, /[　-鿿＀-￯]/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("with claude on PATH the install still registers it at user scope and also prints the definition", async () => {
  const dir = await workDir();
  try {
    const result = await installFull(dir, "1.2.3", "en", "fake");
    assert.equal(result.code, 0, result.output);
    const serverPath = join(result.localAppData, "Programs", "Deskpass", "dist", "index.js");
    assert.ok(result.claudeLog !== undefined, "the fake claude was never called");
    const calls = result.claudeLog.split(/\r?\n/).filter((line) => line.length > 0);
    assert.equal(calls[0], "mcp remove --scope user deskpass");
    // The path is quoted when it holds a space (this repository's folder does).
    assert.equal(calls[1], `mcp add --scope user --transport stdio deskpass -- node ${/\s/.test(serverPath) ? `"${serverPath}"` : serverPath}`);
    assert.match(result.output, /Registered the MCP server 'deskpass' in Claude Code/);
    assert.ok(result.clipboard !== undefined, result.output);
    assert.deepEqual(JSON.parse(result.clipboard), expectedDefinition(result.localAppData));
    assert.ok(result.output.includes(result.clipboard.trim()), result.output);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a clipboard that cannot be written only warns: the install still succeeds and the definition is printed", async () => {
  const dir = await workDir();
  try {
    const result = await installFull(dir, "1.2.3", "en", "none", "broken");
    assert.equal(result.code, 0, result.output);
    assert.match(result.output, /Could not copy to the clipboard/);
    assert.match(result.output, /"deskpass": \{/);
    assert.match(result.output, /Install complete\./);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("zh-TW runs print the same definition and tell the user to restart their AI client", async () => {
  const dir = await workDir();
  try {
    const result = await installFull(dir, "1.2.3", "zh-TW", "none");
    assert.equal(result.code, 0, result.output);
    assert.ok(result.clipboard !== undefined, result.output);
    assert.deepEqual(JSON.parse(result.clipboard), expectedDefinition(result.localAppData));
    assert.ok(result.output.includes(result.clipboard.trim()), result.output);
    assert.match(result.output, /已複製到剪貼簿/);
    assert.match(result.output, /安裝完成。請重新啟動你的 AI client/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// ---- The agent skill: installing and removing it ----------------------------------------------------------------------
// The skill goes to <Claude Code config dir>\skills\deskpass (CLAUDE_CONFIG_DIR, else USERPROFILE\.claude) when that
// folder exists or claude is on PATH, with a marker file that tells uninstall.ps1 the folder is Deskpass's own.

const MARKER = ".deskpass-skill.json";
/** What install.ps1 writes and uninstall.ps1 requires: a marker file that is merely present is not enough. */
const VALID_MARKER = '{"managedBy":"deskpass","version":"0.0.1"}';

async function readText(file: string): Promise<string> {
  return readFile(file, "utf8");
}

async function markerVersion(target: string): Promise<string> {
  return JSON.parse((await readText(join(target, MARKER))).replace(/^﻿/, "")).version;
}

/** Runs the repository's uninstall.ps1 (-SkipShellIntegration: no claude call, no shortcut) in the run's isolated environment. */
function uninstall(
  dir: string,
  lang: string,
  extraArgs: string[] = [],
  env: Record<string, string> = {},
  cwd?: string,
): { code: number | null; output: string } {
  const script = join(repoRoot(), "packaging", "uninstall.ps1");
  const result = spawnSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-ExecutionPolicy",
      "Bypass",
      "-Command",
      `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; & '${script}' -SkipShellIntegration ${extraArgs.join(" ")}; exit $LASTEXITCODE`,
    ],
    {
      encoding: "utf8",
      cwd,
      env: {
        ...process.env,
        ...isolatedClaudeEnv(dir),
        ...env,
        LOCALAPPDATA: join(dir, "local"),
        APPDATA: join(dir, "roaming"),
        PATH: pathWithoutClaude(),
        DESKPASS_LANG: lang,
      },
      timeout: 120_000,
    },
  );
  return { code: result.status, output: `${result.stdout}${result.stderr}` };
}

test("a fresh install copies the skill into the Claude Code config folder with a marker holding the version", async () => {
  const dir = await workDir();
  try {
    const config = join(dir, "claude-config");
    await mkdir(config);
    const result = await installFull(dir, "1.2.3", "en", "none");
    assert.equal(result.code, 0, result.output);
    const target = join(config, "skills", "deskpass");
    assert.equal(await readText(join(target, "SKILL.md")), "skill 1.2.3");
    assert.equal(await readText(join(target, "references", "errors.md")), "errors 1.2.3");
    assert.equal(await markerVersion(target), "1.2.3");
    assert.match(result.output, /Installed the Deskpass agent skill for Claude Code/);
    assert.doesNotMatch(result.output, /[　-鿿＀-￯]/);
    // The installed copy keeps the skill too, and the closing output prints where it is.
    const kept = join(result.localAppData, "Programs", "Deskpass", "skills", "deskpass");
    assert.equal(await readText(join(kept, "SKILL.md")), "skill 1.2.3");
    assert.ok(result.output.includes(kept), `the skill path ${kept} is not printed\n${result.output}`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("installing over a marked older skill replaces the whole folder, with no file of the old version left", async () => {
  const dir = await workDir();
  try {
    const config = join(dir, "claude-config");
    await mkdir(config);
    const first = await installFull(dir, "1.0.0", "en", "none");
    assert.equal(first.code, 0, first.output);
    const target = join(config, "skills", "deskpass");
    const installedCopy = join(first.localAppData, "Programs", "Deskpass", "skills", "deskpass");
    // Files the old version shipped and the new one does not.
    await put(target, { "old-only.md": "old", "references/old-reference.md": "old" });
    await put(installedCopy, { "old-only.md": "old" });
    const second = await installFull(dir, "1.1.0", "en", "none");
    assert.equal(second.code, 0, second.output);
    assert.equal(await readText(join(target, "SKILL.md")), "skill 1.1.0");
    assert.equal(await markerVersion(target), "1.1.0");
    assert.equal(existsSync(join(target, "old-only.md")), false);
    assert.equal(existsSync(join(target, "references", "old-reference.md")), false);
    assert.equal(existsSync(join(installedCopy, "old-only.md")), false);
    assert.equal(await readText(join(installedCopy, "SKILL.md")), "skill 1.1.0");
    // Nothing else is left beside the skill folder (no staging folder).
    assert.deepEqual(await readdir(join(config, "skills")), ["deskpass"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a deskpass skill folder without the marker is not overwritten: the install warns and still succeeds", async () => {
  const dir = await workDir();
  try {
    const config = join(dir, "claude-config");
    const target = join(config, "skills", "deskpass");
    await put(target, { "SKILL.md": "my own skill", "notes.txt": "mine" });
    const result = await installFull(dir, "1.2.3", "en", "none");
    assert.equal(result.code, 0, result.output);
    assert.equal(await readText(join(target, "SKILL.md")), "my own skill");
    assert.equal(await readText(join(target, "notes.txt")), "mine");
    assert.deepEqual((await readdir(target)).sort(), ["SKILL.md", "notes.txt"]);
    assert.match(result.output, /was not installed by Deskpass/);
    assert.ok(result.output.includes(target), result.output);
    // The rest of the install is unaffected.
    assert.equal(await readText(join(result.localAppData, "Programs", "Deskpass", "skills", "deskpass", "SKILL.md")), "skill 1.2.3");
    assert.match(result.output, /Install complete\./);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("without Claude Code (no config folder, no claude on PATH) the skill is skipped without error but its path is still printed", async () => {
  const dir = await workDir();
  try {
    const result = await installFull(dir, "1.2.3", "en", "none");
    assert.equal(result.code, 0, result.output);
    assert.equal(existsSync(join(dir, "claude-config")), false);
    assert.equal(existsSync(join(dir, "home", ".claude")), false);
    assert.match(result.output, /agent skill was not installed for it/);
    const kept = join(result.localAppData, "Programs", "Deskpass", "skills", "deskpass");
    assert.equal(await readText(join(kept, "SKILL.md")), "skill 1.2.3");
    assert.ok(result.output.includes(kept), result.output);
    assert.match(result.output, /Install complete\./);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("with claude on PATH the skill is installed even when the config folder does not exist yet", async () => {
  const dir = await workDir();
  try {
    const result = await installFull(dir, "1.2.3", "en", "fake");
    assert.equal(result.code, 0, result.output);
    const target = join(dir, "claude-config", "skills", "deskpass");
    assert.equal(await readText(join(target, "SKILL.md")), "skill 1.2.3");
    assert.ok(existsSync(join(target, MARKER)));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("CLAUDE_CONFIG_DIR wins over USERPROFILE", async () => {
  const dir = await workDir();
  try {
    const config = join(dir, "claude-config");
    const home = join(dir, "home");
    await mkdir(config);
    await mkdir(join(home, ".claude"), { recursive: true });
    const result = await installFull(dir, "1.2.3", "en", "none", "stub", { CLAUDE_CONFIG_DIR: config, USERPROFILE: home });
    assert.equal(result.code, 0, result.output);
    assert.equal(await readText(join(config, "skills", "deskpass", "SKILL.md")), "skill 1.2.3");
    assert.equal(existsSync(join(home, ".claude", "skills")), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("without CLAUDE_CONFIG_DIR the config folder is .claude under USERPROFILE", async () => {
  const dir = await workDir();
  try {
    const home = join(dir, "home");
    await mkdir(join(home, ".claude"), { recursive: true });
    const result = await installFull(dir, "1.2.3", "en", "none", "stub", { CLAUDE_CONFIG_DIR: "", USERPROFILE: home });
    assert.equal(result.code, 0, result.output);
    assert.equal(await readText(join(home, ".claude", "skills", "deskpass", "SKILL.md")), "skill 1.2.3");
    assert.equal(existsSync(join(dir, "claude-config")), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a skill folder that is a junction is not touched by install or uninstall, even with a marker in the folder it points to", async () => {
  const dir = await workDir();
  try {
    const config = join(dir, "claude-config");
    const elsewhere = join(dir, "elsewhere");
    await put(elsewhere, { "SKILL.md": "somebody else's", [MARKER]: VALID_MARKER });
    await mkdir(join(config, "skills"), { recursive: true });
    await symlink(elsewhere, join(config, "skills", "deskpass"), "junction");
    const result = await installFull(dir, "1.2.3", "en", "none");
    assert.equal(result.code, 0, result.output);
    assert.match(result.output, /was not installed by Deskpass/);
    assert.equal(await readText(join(elsewhere, "SKILL.md")), "somebody else's");
    assert.equal(await readText(join(elsewhere, MARKER)), VALID_MARKER);
    const removed = uninstall(dir, "en");
    assert.equal(removed.code, 0, removed.output);
    assert.match(removed.output, /no Deskpass marker/);
    assert.equal(await readText(join(elsewhere, "SKILL.md")), "somebody else's");
    assert.ok(existsSync(join(elsewhere, MARKER)));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("uninstall removes the skill folder that carries the marker and nothing else in the config folder", async () => {
  const dir = await workDir();
  try {
    const config = join(dir, "claude-config");
    await put(config, { "settings.json": "{}", "skills/other/SKILL.md": "another skill" });
    const installed = await installFull(dir, "1.2.3", "en", "none");
    assert.equal(installed.code, 0, installed.output);
    const target = join(config, "skills", "deskpass");
    assert.ok(existsSync(join(target, MARKER)));
    await put(installed.localAppData, { "deskpass/settings.json": "{}" });
    const result = uninstall(dir, "en");
    assert.equal(result.code, 0, result.output);
    assert.match(result.output, /Deleted the Deskpass agent skill/);
    assert.equal(existsSync(target), false);
    assert.equal(await readText(join(config, "skills", "other", "SKILL.md")), "another skill");
    assert.equal(await readText(join(config, "settings.json")), "{}");
    assert.equal(existsSync(join(installed.localAppData, "Programs", "Deskpass")), false);
    // -RemoveData behaves as before: the data folder stays unless it is given.
    assert.ok(existsSync(join(installed.localAppData, "deskpass", "settings.json")));
    const again = uninstall(dir, "en", ["-RemoveData"]);
    assert.equal(again.code, 0, again.output);
    assert.equal(existsSync(join(installed.localAppData, "deskpass")), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("uninstall works when the path above LOCALAPPDATA holds the old name, and still leaves the old-name folder alone", async () => {
  // A checkout folder named computer-use-mcp (as on CI) puts the old name in every path; only %LOCALAPPDATA%\computer-use-mcp is off limits.
  await mkdir(join(repoRoot(), "test-tmp"), { recursive: true });
  const outer = await mkdtemp(join(repoRoot(), "test-tmp", "computer-use-mcp-"));
  const dir = join(outer, "run");
  try {
    await mkdir(dir, { recursive: true });
    const installed = await installFull(dir, "1.2.3", "en", "none");
    assert.equal(installed.code, 0, installed.output);
    await put(installed.localAppData, { "deskpass/settings.json": "{}", "computer-use-mcp/old.txt": "old" });
    const result = uninstall(dir, "en", ["-RemoveData"]);
    assert.equal(result.code, 0, result.output);
    assert.equal(existsSync(join(installed.localAppData, "Programs", "Deskpass")), false);
    assert.equal(existsSync(join(installed.localAppData, "deskpass")), false);
    assert.equal(existsSync(join(dir, "claude-config", "skills", "deskpass")), false);
    assert.equal(await readText(join(installed.localAppData, "computer-use-mcp", "old.txt")), "old");
  } finally {
    await rm(outer, { recursive: true, force: true });
  }
});

test("uninstall keeps a skill folder without the marker and says why", async () => {
  const dir = await workDir();
  try {
    const config = join(dir, "claude-config");
    const target = join(config, "skills", "deskpass");
    await put(target, { "SKILL.md": "my own skill" });
    await mkdir(join(dir, "local"), { recursive: true });
    const result = uninstall(dir, "en");
    assert.equal(result.code, 0, result.output);
    assert.equal(await readText(join(target, "SKILL.md")), "my own skill");
    assert.match(result.output, /no Deskpass marker/);
    assert.ok(result.output.includes(target), result.output);
    assert.doesNotMatch(result.output, /[　-鿿＀-￯]/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("uninstall finds the skill the same way: CLAUDE_CONFIG_DIR first, then USERPROFILE\\.claude", async () => {
  const dir = await workDir();
  try {
    const home = join(dir, "home");
    const viaHome = join(home, ".claude", "skills", "deskpass");
    const viaConfig = join(dir, "claude-config", "skills", "deskpass");
    await put(viaHome, { "SKILL.md": "home", [MARKER]: VALID_MARKER });
    await put(viaConfig, { "SKILL.md": "config", [MARKER]: VALID_MARKER });
    await mkdir(join(dir, "local"), { recursive: true });
    assert.equal(uninstall(dir, "en", [], { USERPROFILE: home }).code, 0);
    assert.equal(existsSync(viaConfig), false);
    assert.ok(existsSync(viaHome));
    assert.equal(uninstall(dir, "en", [], { USERPROFILE: home, CLAUDE_CONFIG_DIR: "" }).code, 0);
    assert.equal(existsSync(viaHome), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("zh-TW runs show the skill messages in Traditional Chinese", async () => {
  const dir = await workDir();
  try {
    const config = join(dir, "claude-config");
    await mkdir(config);
    const fresh = await installFull(dir, "1.2.3", "zh-TW", "none");
    assert.equal(fresh.code, 0, fresh.output);
    assert.match(fresh.output, /已為 Claude Code 安裝 Deskpass agent skill/);
    assert.match(fresh.output, /給其他 AI client 用的 agent skill/);
    const removed = uninstall(dir, "zh-TW");
    assert.equal(removed.code, 0, removed.output);
    assert.match(removed.output, /已刪除 Deskpass agent skill/);

    const own = join(config, "skills", "deskpass");
    await put(own, { "SKILL.md": "mine" });
    const kept = await installFull(dir, "1.2.3", "zh-TW", "none");
    assert.equal(kept.code, 0, kept.output);
    assert.match(kept.output, /不是 Deskpass 裝的/);
    const keptOnRemove = uninstall(dir, "zh-TW");
    assert.match(keptOnRemove.output, /沒有 Deskpass 標記/);
    assert.equal(await readText(join(own, "SKILL.md")), "mine");

    await rm(config, { recursive: true, force: true });
    const none = await installFull(dir, "1.2.3", "zh-TW", "none");
    assert.match(none.output, /沒有為它安裝 agent skill/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// ---- The skill step must never take the rest of the install or uninstall down ----

/** A drive letter that is not mapped on this machine. */
function unmappedDrive(): string {
  for (const letter of "ZYXWVUTSRQPONMLKJIHGFED") {
    if (!existsSync(`${letter}:\\`)) return `${letter}:`;
  }
  throw new Error("every drive letter is mapped");
}

/** Holds `folder` as the current directory of a child process: while it lives, a rename or delete of the folder fails. */
async function holdingAsCwd<T>(folder: string, body: () => Promise<T> | T): Promise<T> {
  const child = spawn("cmd.exe", ["/c", "ping -n 30 127.0.0.1 >nul"], { cwd: folder, stdio: "ignore" });
  await new Promise<void>((resolve, reject) => {
    child.once("spawn", () => resolve());
    child.once("error", reject);
  });
  try {
    return await body();
  } finally {
    // /T: ping.exe is a child of cmd.exe and holds the folder too.
    spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

test("a config folder on an unmapped drive only warns: the install still registers claude and completes", async () => {
  const dir = await workDir();
  try {
    const result = await installFull(dir, "1.2.3", "en", "fake", "stub", { CLAUDE_CONFIG_DIR: `${unmappedDrive()}\\none\\claude` });
    assert.equal(result.code, 0, result.output);
    assert.match(result.output, /Could not install the agent skill for Claude Code/);
    assert.match(result.output, /Registered the MCP server 'deskpass' in Claude Code/);
    assert.ok(result.claudeLog?.includes("mcp add"), result.output);
    assert.match(result.output, /Install complete\./);
    assert.equal(await readText(join(result.localAppData, "Programs", "Deskpass", "skills", "deskpass", "SKILL.md")), "skill 1.2.3");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a config folder on an unmapped drive only warns: the uninstall still removes the program files", async () => {
  const dir = await workDir();
  try {
    const installed = await installFull(dir, "1.2.3", "en", "none");
    assert.equal(installed.code, 0, installed.output);
    const result = uninstall(dir, "en", [], { CLAUDE_CONFIG_DIR: `${unmappedDrive()}\\none\\claude` });
    assert.equal(result.code, 0, result.output);
    assert.match(result.output, /agent skill for Claude Code could not be removed/);
    assert.match(result.output, /Deleted the program files/);
    assert.match(result.output, /Uninstall complete\./);
    assert.equal(existsSync(join(installed.localAppData, "Programs", "Deskpass")), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a quoted CLAUDE_CONFIG_DIR is not a usable folder: the skill is skipped and the rest of install and uninstall completes", async () => {
  const dir = await workDir();
  try {
    const config = join(dir, "claude-config");
    await mkdir(config);
    const quoted = `"${config}"`;
    const installed = await installFull(dir, "1.2.3", "en", "fake", "stub", { CLAUDE_CONFIG_DIR: quoted });
    assert.equal(installed.code, 0, installed.output);
    assert.ok(installed.claudeLog?.includes("mcp add"), installed.output);
    assert.match(installed.output, /Install complete\./);
    assert.equal(existsSync(join(config, "skills")), false);
    const removed = uninstall(dir, "en", [], { CLAUDE_CONFIG_DIR: quoted });
    assert.equal(removed.code, 0, removed.output);
    assert.match(removed.output, /Deleted the program files/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a CLAUDE_CONFIG_DIR that is not fully qualified (relative, \\path, C:path) is never resolved against the current directory", async () => {
  const dir = await workDir();
  try {
    // The folder exists and holds a marked skill, and the scripts start in `dir`, so each of these would resolve to it.
    const folder = join(dir, "rel-config");
    const skill = join(folder, "skills", "deskpass");
    await put(skill, { "SKILL.md": "mine", [MARKER]: VALID_MARKER });
    const root = parse(dir).root;
    const rest = relative(root, folder);
    const forms = ["rel-config", `\\${rest}`, `${root.slice(0, 2)}${rest}`];
    for (const form of forms) {
      const installed = await installFull(dir, "1.2.3", "en", "none", "stub", { CLAUDE_CONFIG_DIR: form }, dir);
      assert.equal(installed.code, 0, `${form}\n${installed.output}`);
      assert.equal(await markerVersion(skill).catch(() => "gone"), "0.0.1", `install must not touch ${form}`);
      assert.equal(await readText(join(skill, "SKILL.md")), "mine", form);
      const removed = uninstall(dir, "en", [], { CLAUDE_CONFIG_DIR: form }, dir);
      assert.equal(removed.code, 0, `${form}\n${removed.output}`);
      assert.equal(await readText(join(skill, "SKILL.md")), "mine", `uninstall must not touch ${form}`);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a failure inside the skill step (a file named skills in the config folder) only warns", async () => {
  const dir = await workDir();
  try {
    const config = join(dir, "claude-config");
    await put(config, { skills: "not a folder" });
    const result = await installFull(dir, "1.2.3", "en", "fake");
    assert.equal(result.code, 0, result.output);
    assert.match(result.output, /Could not install the agent skill for Claude Code/);
    assert.match(result.output, /Registered the MCP server 'deskpass' in Claude Code/);
    assert.match(result.output, /Install complete\./);
    assert.equal(await readText(join(config, "skills")), "not a folder");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("an installed skill folder that another process is using is left whole, with its marker, and the install still completes", async () => {
  const dir = await workDir();
  try {
    const config = join(dir, "claude-config");
    await mkdir(config);
    const first = await installFull(dir, "1.0.0", "en", "none");
    assert.equal(first.code, 0, first.output);
    const target = join(config, "skills", "deskpass");
    const second = await holdingAsCwd(target, () => installFull(dir, "1.1.0", "en", "none"));
    assert.equal(second.code, 0, second.output);
    assert.match(second.output, /Could not install the agent skill for Claude Code/);
    assert.match(second.output, /Upgrade complete\./);
    assert.equal(await markerVersion(target), "1.0.0");
    assert.equal(await readText(join(target, "SKILL.md")), "skill 1.0.0");
    assert.equal(await readText(join(target, "references", "errors.md")), "errors 1.0.0");
    // Nothing is left beside it (no staging or renamed-aside folder).
    assert.deepEqual(await readdir(join(config, "skills")), ["deskpass"]);
    // Once nothing holds it any more, the next install replaces it.
    const third = await installFull(dir, "1.1.0", "en", "none");
    assert.equal(third.code, 0, third.output);
    assert.equal(await markerVersion(target), "1.1.0");
    assert.deepEqual(await readdir(join(config, "skills")), ["deskpass"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("uninstall leaves a skill folder that another process is using whole, with its marker, and still removes the program files", async () => {
  const dir = await workDir();
  try {
    const config = join(dir, "claude-config");
    await mkdir(config);
    const installed = await installFull(dir, "1.0.0", "en", "none");
    assert.equal(installed.code, 0, installed.output);
    const target = join(config, "skills", "deskpass");
    const result = await holdingAsCwd(target, () => uninstall(dir, "en"));
    assert.equal(result.code, 0, result.output);
    assert.match(result.output, /agent skill for Claude Code could not be removed/);
    assert.match(result.output, /Deleted the program files/);
    assert.equal(await markerVersion(target), "1.0.0");
    assert.equal(await readText(join(target, "SKILL.md")), "skill 1.0.0");
    assert.deepEqual(await readdir(join(config, "skills")), ["deskpass"]);
    // Once nothing holds it any more, uninstall removes it.
    await mkdir(join(dir, "local"), { recursive: true });
    const again = uninstall(dir, "en");
    assert.equal(again.code, 0, again.output);
    assert.equal(existsSync(target), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

for (const [label, markerText] of [
  ["an empty object", "{}"],
  ["another owner", '{"managedBy":"someone-else","version":"1"}'],
  ["not JSON", "this is not json"],
  ["a JSON string", '"deskpass"'],
] as const) {
  test(`a marker holding ${label} does not make the folder Deskpass's: install and uninstall leave it alone`, async () => {
    const dir = await workDir();
    try {
      const target = join(dir, "claude-config", "skills", "deskpass");
      await put(target, { "SKILL.md": "somebody else's", [MARKER]: markerText });
      const installed = await installFull(dir, "1.2.3", "en", "none");
      assert.equal(installed.code, 0, installed.output);
      assert.match(installed.output, /was not installed by Deskpass/);
      const removed = uninstall(dir, "en");
      assert.equal(removed.code, 0, removed.output);
      assert.match(removed.output, /no Deskpass marker/);
      assert.equal(await readText(join(target, "SKILL.md")), "somebody else's");
      assert.equal(await readText(join(target, MARKER)), markerText);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
}

test("the next install sweeps staging and renamed-aside skill folders an earlier run left behind, and only those", async () => {
  const dir = await workDir();
  try {
    const skills = join(dir, "claude-config", "skills");
    await put(skills, {
      ".deskpass-skill-new-1/SKILL.md": "half copied",
      ".deskpass-skill-old-2/SKILL.md": "renamed aside",
      "my-skill/SKILL.md": "another skill",
      ".deskpass-skill-notes/SKILL.md": "not one of ours",
    });
    const result = await installFull(dir, "1.2.3", "en", "none");
    assert.equal(result.code, 0, result.output);
    assert.deepEqual((await readdir(skills)).sort(), [".deskpass-skill-notes", "deskpass", "my-skill"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

/** The message tables of a packaging script: language -> key -> value (the text between the quotes, as written). */
function messageTables(script: string): Record<"en" | "zh-TW", Record<string, string>> {
  const zhStart = script.indexOf('"zh-TW" = @{');
  const enStart = script.indexOf('"en" = @{');
  assert.ok(enStart >= 0 && zhStart > enStart, "message tables not found");
  const parse = (block: string) => {
    const table: Record<string, string> = {};
    for (const match of block.matchAll(/^\s+(\w+)\s*=\s*"(.*)"\s*$/gm)) table[match[1]!] = match[2]!;
    return table;
  };
  return { en: parse(script.slice(enStart, zhStart)), "zh-TW": parse(script.slice(zhStart)) };
}

for (const file of ["install.ps1", "uninstall.ps1"]) {
  test(`${file}: both message tables have the same keys, and the English one has no CJK`, async () => {
    const tables = messageTables(await readFile(join(repoRoot(), "packaging", file), "utf8"));
    assert.ok(Object.keys(tables.en).length > 10);
    assert.deepEqual(Object.keys(tables["zh-TW"]).sort(), Object.keys(tables.en).sort());
    for (const [key, value] of Object.entries(tables.en)) {
      assert.doesNotMatch(value, /[　-鿿＀-￯]/, key);
    }
  });

  test(`${file}: messages that tell the user to close or restart name the AI client, not only Claude Code`, async () => {
    const tables = messageTables(await readFile(join(repoRoot(), "packaging", file), "utf8"));
    // Only the messages about registering or de-registering with Claude Code itself may name just Claude Code.
    const claudeCodeOnly = new Set([
      "mcpRegistered", "mcpNoClaude", "mcpRemoved", "mcpNotThere",
      "skillInstalled", "skillNoClaude", "skillBadConfigDir", "skillNotOurs", "skillFailed", "skillRemoved", "skillKept", "skillRemoveFailed",
    ]);
    for (const language of ["en", "zh-TW"] as const) {
      for (const [key, value] of Object.entries(tables[language])) {
        if (claudeCodeOnly.has(key) || !value.includes("Claude Code")) continue;
        assert.match(value, /AI client/, `${file} ${language} ${key}: ${value}`);
      }
    }
  });
}

test("the install, upgrade and reinstall completion messages tell the user to restart their AI client in both languages", async () => {
  const tables = messageTables(await readFile(join(repoRoot(), "packaging", "install.ps1"), "utf8"));
  for (const language of ["en", "zh-TW"] as const) {
    for (const key of ["doneInstall", "doneUpgrade", "doneReinstall"]) {
      assert.match(tables[language][key]!, /AI client/, `${language} ${key}`);
      assert.match(tables[language][key]!, /CodeBuddy/, `${language} ${key}`);
    }
  }
});

test("packaging files hold no CJK outside the zh-TW message table and the zh-TW shortcut name", async () => {
  for (const file of ["install.ps1", "uninstall.ps1", "deskpass-settings.vbs"]) {
    const script = await readFile(join(repoRoot(), "packaging", file), "utf8");
    const zhStart = script.indexOf('"zh-TW" = @{');
    const zhEnd = zhStart < 0 ? -1 : script.indexOf("\n  }\n", zhStart);
    const rest = (zhStart < 0 ? script : script.slice(0, zhStart) + script.slice(zhEnd)).replaceAll("Deskpass 設定", "Deskpass");
    // Any non-ASCII character other than the BOM would be a leftover from another language.
    const stray = [...rest].filter((ch) => ch.charCodeAt(0) > 0x7f && ch !== "﻿");
    assert.deepEqual(stray, [], `${file} has non-ASCII text outside the zh-TW table`);
  }
});

test("a package without skills\\deskpass\\references\\errors.md is refused before anything is installed", async () => {
  const dir = await workDir();
  try {
    const localAppData = join(dir, "local");
    await mkdir(localAppData);
    const packageDir = await makePackage(dir, "1.2.3");
    await rm(join(packageDir, "skills", "deskpass", "references", "errors.md"));
    const result = install(packageDir, localAppData, "en");
    assert.equal(result.code, 1, result.output);
    assert.match(result.output, /Cannot find skills\\deskpass\\references\\errors\.md/);
    assert.equal(existsSync(join(localAppData, "Programs")), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a CLAUDE_CONFIG_DIR that is set but not a full path gets its own message, not the claude-not-found one", async () => {
  const dir = await workDir();
  try {
    for (const [lang, bad, notFound] of [
      ["en", /CLAUDE_CONFIG_DIR is set but is not a full path \(rel-config\)/, /no config folder and no claude on PATH/],
      ["zh-TW", /CLAUDE_CONFIG_DIR 已設定,但不是完整路徑\(rel-config\)/, /找不到 Claude Code/],
    ] as const) {
      const result = await installFull(dir, "1.2.3", lang, "none", "stub", { CLAUDE_CONFIG_DIR: "rel-config" });
      assert.equal(result.code, 0, result.output);
      assert.match(result.output, bad);
      assert.doesNotMatch(result.output, notFound);
      if (lang === "en") assert.doesNotMatch(result.output, /[　-鿿＀-￯]/);
    }
    // Not set at all keeps the old message.
    const unset = await installFull(dir, "1.2.3", "en", "none");
    assert.match(unset.output, /no config folder and no claude on PATH/);
    assert.doesNotMatch(unset.output, /CLAUDE_CONFIG_DIR is set/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// The skill step's helpers are written out in both scripts because each must run on its own (the language rule is repeated
// the same way). They must not drift apart: the text of each is compared, and each copy carries the warning.
test("the skill helpers repeated in install.ps1 and uninstall.ps1 are textually identical and say so", async () => {
  const [install, uninstall] = await Promise.all(
    ["install.ps1", "uninstall.ps1"].map(async (file) => (await readFile(join(repoRoot(), "packaging", file), "utf8")).replace(/\r\n/g, "\n")),
  );
  for (const [file, script] of [["install.ps1", install], ["uninstall.ps1", uninstall]] as const) {
    assert.match(script, /repeated in install\.ps1 and uninstall\.ps1; change them together/, `${file} lacks the warning comment`);
  }
  const part = (script: string, name: string): string | undefined =>
    name.startsWith("function ")
      ? new RegExp(`^${name}\\b[\\s\\S]*?^}`, "m").exec(script)?.[0]
      : new RegExp(`^${name.replace(/\$/g, "\\$")}.*$`, "m").exec(script)?.[0];
  for (const name of ["$skillMarkerName =", "function Get-ClaudeConfigDir", "function Test-OwnSkillFolder"]) {
    const fromInstall = part(install, name);
    assert.ok(fromInstall, `${name} not found in install.ps1`);
    assert.equal(part(uninstall, name), fromInstall, `${name} differs between install.ps1 and uninstall.ps1`);
  }
});
