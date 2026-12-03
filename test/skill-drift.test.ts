import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { connectServer, repoRoot } from "./harness.ts";

// Rule: the skill (skills/deskpass/) must not name a tool or an error code that
// the server and helper no longer have. It guarantees the names still exist, not that what the
// skill says about them is still true.
//
// How a mention is recognised:
//  - tool name: any `computer_` followed by lowercase letters, digits or underscores, backticked or
//    not (so `computer_*` as a wildcard is not a name). It must be in the server's listTools().
//  - error code: a backticked snake_case token with at least one underscore, e.g. `stale_screenshot`.
//    Ordinary words (no underscore) and prose are never taken for codes, and `computer_*` names are
//    judged as tools above. It must appear, as a whole word, in the text of src/**/*.ts or
//    helper/src/**/*.rs. Parameter names (`delivery_mode`) and background reasons (`needs_pointer`)
//    also pass that way, which is wanted: they are names the skill may use and they live in the sources.
//  - error code, by heading: every backticked token in a `###` heading of references/errors.md is a code,
//    single words included (`interrupted`, `offscreen`), and is checked the same way. That file gives each
//    code its own heading, so this covers the codes the underscore rule cannot tell from ordinary words.
//  Error codes have no central definition (the server's ToolFailure codes and the Rust helper's
//  codes are plain strings), hence the source-text scan.

const SKILL_DIR = join(repoRoot(), "skills", "deskpass");

async function filesUnder(dir: string, extension: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(extension))
    .map((entry) => join(entry.parentPath, entry.name))
    .sort();
}

async function skillFiles(): Promise<string[]> {
  return filesUnder(SKILL_DIR, ".md");
}

function toolMentions(text: string): string[] {
  return [...new Set(text.match(/\bcomputer_[a-z0-9_]*[a-z0-9]\b/g) ?? [])];
}

function errorCodeMentions(text: string): string[] {
  const codes = [...text.matchAll(/`([a-z][a-z0-9]*(?:_[a-z0-9]+)+)`/g)].map((match) => match[1]);
  return [...new Set(codes)].filter((code) => !code.startsWith("computer_"));
}

/** Every backticked token in a `###` heading line, whatever its shape. */
function headingCodeMentions(text: string): string[] {
  const codes = [...text.matchAll(/^###[ \t].*$/gm)].flatMap((heading) => [...heading[0].matchAll(/`([^`]+)`/g)].map((match) => match[1]!));
  return [...new Set(codes)];
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

async function sourceText(): Promise<string> {
  const files = [...(await filesUnder(join(repoRoot(), "src"), ".ts")), ...(await filesUnder(join(repoRoot(), "helper", "src"), ".rs"))];
  return (await Promise.all(files.map((file) => readFile(file, "utf8")))).join("\n");
}

test("the skill folder has SKILL.md named deskpass and references/errors.md", async () => {
  const skill = await readFile(join(SKILL_DIR, "SKILL.md"), "utf8");
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---/.exec(skill)?.[1] ?? "";
  assert.match(frontmatter, /^name: deskpass\s*$/m);
  assert.match(frontmatter, /^description: .*computer_\*/m);
  const errors = await readFile(join(SKILL_DIR, "references", "errors.md"), "utf8");
  for (const code of ["background_unavailable", "stale_screenshot", "interrupted"]) assert.match(errors, new RegExp(`\`${code}\``));
});

test("every computer_* tool the skill names is a tool the server lists", async () => {
  const harness = await connectServer();
  try {
    const { tools } = await harness.client.listTools();
    const listed = new Set(tools.map((tool) => tool.name));
    const unknown: string[] = [];
    for (const file of await skillFiles()) {
      for (const name of toolMentions(await readFile(file, "utf8"))) {
        if (!listed.has(name)) unknown.push(`${name} (in ${file.slice(SKILL_DIR.length + 1)})`);
      }
    }
    assert.deepEqual(unknown, [], `the skill names tools the server does not list: ${unknown.join(", ")}`);
  } finally {
    await harness.close();
  }
});

test("every error code the skill names appears in the server or helper source", async () => {
  const sources = await sourceText();
  const unknown: string[] = [];
  for (const file of await skillFiles()) {
    const text = await readFile(file, "utf8");
    const isErrorList = file.endsWith(join("references", "errors.md"));
    for (const code of new Set([...errorCodeMentions(text), ...(isErrorList ? headingCodeMentions(text) : [])])) {
      if (!new RegExp(`\\b${escapeRegExp(code)}\\b`).test(sources)) unknown.push(`${code} (in ${file.slice(SKILL_DIR.length + 1)})`);
    }
  }
  assert.deepEqual(unknown, [], `the skill names error codes found nowhere in src/ or helper/src/: ${unknown.join(", ")}`);
});

test("the mention recognisers pick up names and codes and leave ordinary words alone", () => {
  assert.deepEqual(toolMentions("Use `computer_click` or computer_get_ui_tree; the computer_* tools; a computer is"), ["computer_click", "computer_get_ui_tree"]);
  assert.deepEqual(errorCodeMentions("`stale_screenshot`, `interrupted`, plain_text, `computer_click`, `Not_Code`"), ["stale_screenshot"]);
});

test("the heading recogniser takes every backticked token of a ### heading, single words included, and nothing else", () => {
  const text = [
    "### `interrupted`",
    "Body mentions `body_token` and `word`.",
    "### `helper_crashed`, `helper_timeout`",
    "## `h2_heading`",
    "#### `h4_heading`",
    "### Plain heading with no code",
    "### `offscreen` and `interrupted` again",
  ].join("\n");
  assert.deepEqual(headingCodeMentions(text), ["interrupted", "helper_crashed", "helper_timeout", "offscreen"]);
});
