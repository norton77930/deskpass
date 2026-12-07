<p align="center">
  <img src="docs/logo.svg" width="64" height="64" alt="Deskpass logo">
</p>

<h1 align="center">Deskpass</h1>

<h3 align="center">Your coding agent asks before it touches an app.</h3>

<p align="center">
  A computer use MCP server for Windows. Each app needs your OK,<br>
  the work runs in the background, and Ctrl+Alt+Esc stops it.
</p>

<p align="center">
  <img src="docs/media/readme-approve-en.gif" width="100%"
    alt="A terminal asks to turn on dark mode; the Deskpass: Approve app window asks about Settings with Always allow, Allow once and Deny; Allow once is pressed and Settings switches Dark mode on">
</p>

<p align="center"><sub>An animation built from Deskpass's own dialog text, not a screen recording: the agent asks for Settings, Allow once lets it in, and Dark mode goes on.</sub></p>

<table align="center">
  <tr>
    <td align="center" width="220"><h2>21</h2>MCP tools<br><sub>UI tree, click, type, read text, wait, batch</sub></td>
    <td align="center" width="220"><h2>Every</h2>app asks first<br><sub>no answer counts as a refusal</sub></td>
    <td align="center" width="220"><h2>0</h2>admin rights<br><sub>per-user install, no build tools</sub></td>
  </tr>
</table>

<p align="center">
  <a href="https://github.com/norton77930/deskpass/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/norton77930/deskpass/ci.yml?branch=master&style=flat-square&labelColor=16181d&label=CI" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-2ea44f?style=flat-square&labelColor=16181d" alt="MIT license"></a>
  <img src="https://img.shields.io/badge/platform-Windows%2010%20%C2%B7%2011-2ea44f?style=flat-square&labelColor=16181d" alt="Platform: Windows 10 and 11">
</p>

<p align="center">
  <a href="#install"><b>Install</b></a> · <a href="#it-asks-before-it-touches-an-app">How consent works</a> · <a href="#why-not-screenshot-and-click-computer-use">Compare</a> · <a href="#how-it-works">How it works</a> · <a href="#evidence">Evidence</a> · <a href="README.zh-TW.md">繁體中文</a>
</p>

## It asks before it touches an app

The first time the AI wants an app, a Deskpass window asks you, and no answer
counts as a refusal. **Allow once** lasts for the session; **Always allow** is
offered only for signed apps and can be revoked on the settings page. Terminals,
the Registry Editor, Task Manager and UAC prompts are blocked; browsers, mail,
the file manager and password managers are asked every session. Key
combinations that reach beyond the app, such as anything with the Win key,
`alt+f4` or `alt+tab`, need a consent of their own.

## Works in the background

<p align="center">
  <img src="docs/media/readme-background-en.gif" width="100%"
    alt="The user keeps typing meeting notes in one window while, beside it, Settings switches flip on and off under an AI is operating notice; the user's mouse pointer stays where it was">
</p>

Button, checkbox, list and field actions and scrolling run through UI
Automation without bringing the window forward or moving your pointer. Deskpass
waits until your keyboard has been idle for 0.3 seconds before each one, and if
the app grabs the foreground anyway, it is handed back at once. An action that
cannot run in the background is refused (`background_unavailable`) instead of
quietly taking your screen.

## Reads the UI tree, not pixels

<p align="center">
  <img src="docs/media/readme-uitree-en.gif" width="100%"
    alt="On the left a crosshair hesitates over a screenshot at about 812, 344; on the right the UI tree lists Button Open and Button Save, element 12 is highlighted and click 12 succeeds">
</p>

`computer_get_ui_tree` lists a window's controls with numbers, roles, values and
states. The AI clicks an element by its number and reads the new state back,
`computer_set_value` writes a whole field and checks it, and `computer_read_text`
reads text without a screenshot. Screenshots and zoom are still there for web
content and canvases.

## Ctrl+Alt+Esc stops it

<p align="center">
  <img src="docs/media/readme-stop-en.gif" width="100%"
    alt="The Ctrl, Alt and Esc keys are pressed; the AI is operating border disappears and the terminal shows stopped_by_user and You stopped it">
</p>

A physical Ctrl+Alt+Esc stops the AI at any time, from any app; a single Esc
stops it while it works in the foreground. Keys the AI sends itself never count.
After a stop, Deskpass asks you before the AI may continue.

The whole idea in 34 seconds:

https://github.com/user-attachments/assets/b6fd9e67-86ad-419e-9310-ff57b3a82c80

## Why not screenshot-and-click computer use?

The usual way to let a model use a desktop is to send it a screenshot and let it
click at pixel coordinates with the real mouse and keyboard. It works on
anything that is drawn on screen, and Deskpass keeps it for exactly that. What
it cannot do is tell the model what a control is, or leave the desktop to you
while the model works.

| When… | Screenshot and coordinates | Deskpass |
| :--- | :--- | :--- |
| the target is a small button in a dense window | the model estimates a pixel position on a scaled-down image and can miss | the model reads the window's UI tree and clicks the element by its number |
| the window is resized after the screenshot | coordinates from the old image land somewhere else | an element action does not depend on coordinates; a coordinate from a screenshot taken before the resize is refused (`stale_screenshot`) and nothing is sent |
| the model needs to know a control's state | it judges from pixels whether a box is ticked or a list is open | the tree reports value and states (on, off, expanded, focused, disabled), and actions read the new state back |
| the model fills in a text field | text is typed key by key, at the app's pace, and an input method can compose or hold characters | `computer_set_value` writes the whole value through UI Automation and reads it back |
| you keep working while the AI acts | every click needs the window in front and moves your cursor | button, checkbox, list and field actions and scrolling run in the background; if the app grabs the foreground, it is given back at once, and an action that cannot run in the background is refused (`background_unavailable`) instead of quietly taking your screen |

The screenshot is still there: `computer_screenshot` and `computer_zoom` cover
what the tree does not, such as web content and canvases.

## Install

You need Windows 10 (2004 or later) or Windows 11, and
[Node.js](https://nodejs.org/) 22 or newer. No administrator rights and no build
tools.

1. Download `deskpass-<version>.zip` from
   [GitHub Releases](https://github.com/norton77930/deskpass/releases).
2. Check it against the SHA-256 in the release notes:

   ```powershell
   Get-FileHash .\deskpass-0.4.0.zip -Algorithm SHA256
   ```

   Releases are built by the [Release workflow](.github/workflows/release.yml)
   from the tagged source, with a signed build provenance. With the
   [GitHub CLI](https://cli.github.com/) you can check that the zip is the one it
   built: `gh attestation verify deskpass-0.4.0.zip --repo norton77930/deskpass`.

3. Extract the zip, open PowerShell in the extracted folder and run:

   ```powershell
   powershell -ExecutionPolicy Bypass -File .\install.ps1
   ```

The installer copies Deskpass to `%LOCALAPPDATA%\Programs\Deskpass`, registers
it in Claude Code when `claude` is on PATH, creates the Start menu shortcut
"Deskpass Settings", and prints the MCP server definition for your machine and
copies it to the clipboard, for any other client (see
[MCP client setup](#mcp-client-setup)). Then restart your AI client.

<details>
<summary><b>The agent skill, SmartScreen, interface language and uninstalling</b></summary>

**Agent skill:** the installer also installs the `deskpass` skill, a short guide
that teaches an AI how to use the tools well (read the UI tree before taking a
screenshot, act on elements in the background, batch steps and wait for a
condition, read text instead of screenshotting it, recover from each error
code).

- **Where it goes.** A copy is always kept in
  `%LOCALAPPDATA%\Programs\Deskpass\skills\deskpass`, and the installer prints
  its path at the end. When Claude Code is there (its config folder exists, or
  `claude` is on PATH), another goes to `<config folder>\skills\deskpass`. The
  config folder is `CLAUDE_CONFIG_DIR` when that is set, otherwise
  `%USERPROFILE%\.claude`; it must be a full path (a relative one is not
  used, and is not replaced by the default; the installer says that
  `CLAUDE_CONFIG_DIR` is not a full path).
- **Upgrades.** The Claude Code copy carries a marker file,
  `.deskpass-skill.json`. A folder with the marker is replaced whole on the next
  install, so no file of the old version stays.
- **A folder you made.** A `deskpass` folder in that place without the marker
  (or one that is a junction or symlink) is never overwritten or deleted: the installer warns, does not install the
  skill for Claude Code, and finishes the rest of the install. Rename or remove
  your folder and run `install.ps1` again to get the skill.
- **Without Claude Code.** The skill step is skipped without an error. The copy
  in the install folder is still there: for another AI client, copy that folder
  (`SKILL.md` and `references\`) into the client's skills folder. The release
  zip holds the same files in `skills\deskpass`.

**SmartScreen:** the helper and the scripts are not code-signed. `install.ps1`
removes the downloaded-from-the-internet mark from the installed files, so
SmartScreen usually stays quiet; if it does warn, check that the zip matches the
published SHA-256, then choose "More info" and "Run anyway". If your antivirus
or company policy blocks `deskpass-helper.exe`, ask your IT department rather
than turning protection off.

The interface (approval dialog, corner notice, settings page and installer)
follows the Windows display language: Traditional Chinese on zh-TW, zh-HK, zh-MO
or any zh-Hant language, English otherwise. Set `DESKPASS_LANG` to `en` or
`zh-TW` to choose.

To uninstall:

```powershell
powershell -ExecutionPolicy Bypass -File "$env:LOCALAPPDATA\Programs\Deskpass\uninstall.ps1"
```

Settings and logs in `%LOCALAPPDATA%\deskpass` are kept unless you add
`-RemoveData`. Even then the registry key `HKCU\Software\Deskpass\UnlockFloor`
(the rollback floor of the Windows Terminal unlock record) is kept on purpose,
and the uninstaller says how to delete it by hand:
`reg delete "HKCU\Software\Deskpass\UnlockFloor" /f`. The skill in Claude Code's config folder is removed only when it
has the Deskpass marker, found by the same rule as at install (so if
`CLAUDE_CONFIG_DIR` has changed since, the old copy stays); a folder without the
marker is kept and the uninstaller says why. Other skills and everything else
in that folder are not touched. The copy in the install folder goes with the
program files.

</details>

## How it works

Deskpass has two processes. A Node.js MCP server holds every policy decision:
approval, risk tiers, the single-operator lock, the stop state, screenshot
scaling and the action log. A Rust helper does the Win32 work it is told to do:
window capture, UI Automation, input, the border and corner notice, the approval
dialog and the stop keys.

<details>
<summary><b>Every mechanism in detail</b>: approval, the Windows Terminal unlock, the UI tree, reading text, waiting, background delivery, stop keys, key consent, <code>action_id</code>, logs</summary>

- **Per-app approval.** The first time the AI wants an app, you are asked. "Allow
  once" lasts for the session; "Always allow" is offered only for signed apps
  and is kept in a signed grants file. Terminals, the registry editor, Task
  Manager and UAC prompts are blocked; browsers, mail, the file manager and
  password managers are asked every session.
- **One block you can lift: the Store Windows Terminal.** If you want the AI to
  test an agent in a real terminal or to type into Claude Code while you record
  a demonstration, you can unlock the Store Windows Terminal (and only that app)
  on the settings page. Deskpass opens its own confirmation window, which lists
  the risks, and the unlock takes effect only when you choose Allow there; the
  AI cannot do it for you. An unlocked Windows Terminal is high risk: the AI is
  asked in Deskpass's own dialog every session, with no "Always allow", and
  "Lock again" takes effect at once. The risks are real: the AI can run any
  program in the terminal, can answer the permission prompts of Claude Code
  and other programs running there, and text printed in the terminal can steer
  it. The AI is never allowed to operate the Windows Terminal its own client
  runs in; run the AI client inside the Terminal app or somewhere else, for
  example in VS Code's terminal. Windows Terminal Preview, the portable build and every other terminal
  stay blocked. Why, and the details: [ADR 0004](docs/adr/0004-user-can-unlock-the-store-windows-terminal.md);
  the steps (in Traditional Chinese) are in the [user guide](docs/user-guide.zh-TW.md).
- **UI tree first.** `computer_get_ui_tree` lists a window's controls with
  numbers; `computer_click` with `element_index`, `computer_element_action` and
  `computer_set_value` act on them. Screenshots are scaled to the model's image
  budget and coordinates are mapped back. To read less of a large app, the AI can
  pass `max_depth` (1 to 30 levels; children below are counted as omitted) and/or
  `interactive_only` (only numbered elements that can do more than be scrolled into view,
  and the lines above them), alone or
  with `query`. To focus on one pane, `root_element_index` (with an optional
  `tree_id`, default the window's latest tree) reads only the subtree under that
  element, which counts as level 0 for `max_depth`; the window's popups are left
  out. Such a tree begins with a line saying it is not the whole tree (and, for a
  subtree, which element it is the subtree of); its numbers work like those of
  any other tree.
- **Reading text.** `computer_read_text` reads the text of one element of a UI
  tree instead of the AI reading it off a screenshot: the text you have
  selected in it (`scope: selection`) or all of its text (`scope: document`, the
  default), at most `max_chars` characters (default and most 20,000; longer text
  is cut there and the answer says `more: true`, and the AI reads on from there
  with `offset`, piece by piece, until `more` is false). It is approved like a
  screenshot and takes no input: it does not touch your clipboard, the
  foreground window, the mouse pointer or your selection. A password field is
  refused before anything is read, an element with no text to read says so, and
  an app that does not answer within 3 seconds gives no text at all (each piece
  has its own 3 seconds, and a later piece of a very long document takes longer
  than an earlier one, because the text is read from its start). The text
  comes back in a block of its own, marked as app content and not as your
  instructions. The action log records the app, the scope and how many characters
  were read, never the text. VS Code's code editor offers its text only when its
  setting `editor.accessibilitySupport` is `on` (the default, `auto`, leaves it
  off for Deskpass); then the AI can read about 500 lines around the cursor
  (`editor.accessibilityPageSize`) and your selection in the editor.
- **Waiting for a window or an element.** `computer_wait_for` waits until a
  window with some text in its title appears, or until a window closes, or until
  an element whose name or value holds some text appears or goes away (a "Loading"
  label, say), for up to 30 seconds. Waiting for a window only reads the window
  list, so it needs no approval. Waiting for an element is approved like reading
  the UI tree: the app must be allowed and Deskpass takes its lock. Either way it
  sends no input and does not touch the foreground, and the UI tree the AI
  already holds stays valid while it waits. If the time runs out it says so, and
  nothing else has happened.
- **Background delivery.** Element actions, and scrolling, run through UI Automation without
  bringing the window forward or moving your mouse pointer. Before each one Deskpass waits until your keyboard
  has been idle for 0.3 seconds (at most 3 seconds); if the app takes the
  foreground anyway, it is handed back to your window right away.
- **Stop keys.** A physical Ctrl+Alt+Esc stops the AI at any time; a single Esc
  stops it while it works in the foreground. Keys the AI sends itself never
  count. After a stop, Deskpass asks you before the AI may continue.
- **Consent for keys that reach beyond the app.** Approving an app, even with
  "Always allow", does not cover key combinations that act outside it: anything
  with the Win key, `alt+f4`, `ctrl+alt+delete`, `alt+tab`, `ctrl+alt+tab`,
  `alt+escape`, `ctrl+escape`, `ctrl+shift+escape`, `ctrl+alt+escape`, `alt+f8`
  and `alt+f11`, also with more keys held. `computer_press_key` sends them only
  after you allow that combination for that app in Deskpass's own Windows dialog.
  A click or a drag holding the Win key needs the same consent, and shares the
  answer. The answer lasts until the MCP server restarts and is never written to
  disk, and each question and answer is logged with the app and the combination.
- **Not done twice, and what happened.** A call that changes something can carry an
  `action_id` the AI makes up. Sent again with the same `action_id`, the call returns the
  first result, with a first line saying it is a replay, and does nothing a second
  time, even if the first call is still waiting for your answer to an approval
  question. When the AI client cancels a call before Deskpass has sent any input,
  nothing is sent, and your answer to the approval question is still remembered.
  The AI is told to use a new `action_id` for each new action and to reuse one only
  to resend a call whose result never arrived. These records stay in the
  server's memory (10 minutes, 200 calls at most) and are never written to disk.
  When such a call fails, the result says whether input was sent: `outcome` is
  `not_performed` (nothing was sent, safe to repeat), `partial` (only part of the input
  was sent) or `unknown` (input was sent and what it did is not known). After
  `partial` or `unknown` the AI looks at the screen first and does not redo the
  action. If the AI fails the same call the same way three times in a row, the error
  asks it to change approach; this is only a hint, and nothing is refused.
- **Logs without content.** The log records each action and the app it was on,
  never typed text, clipboard contents or screenshots. For a failed call that changes
  something it also records the `outcome`, and for a call with an `action_id` the id
  and whether the call was a replay.

</details>

Design notes, every tool, and the technical limits are in
[docs/development.md](docs/development.md). The terms are defined in
[CONTEXT.md](CONTEXT.md) and the decisions in [docs/adr/](docs/adr/).

## Supported

- **Windows 10 (2004 or later) and Windows 11, x64.** ARM64 is untested. There is
  no macOS or Linux version.
- **Tested with Claude Code.**
- **CodeBuddy, Cursor, Claude Desktop and Codex CLI:** setup is documented below,
  and the protocol was verified with a generic stdio MCP client that has no
  elicitation, but Deskpass has not been tested inside those clients.
- Any other stdio MCP client should work the same way; it is untested.

## MCP client setup

Deskpass is a stdio MCP server: the command is `node` and the one argument is the
absolute path of the installed `dist\index.js`. `install.ps1` prints the exact
definition for your machine and copies it to the clipboard; paste that. The
examples use the default location, `%LOCALAPPDATA%\Programs\Deskpass\dist\index.js`;
replace `<you>` with your Windows user name. In JSON and TOML every backslash is
written twice.

```json
{
  "mcpServers": {
    "deskpass": {
      "command": "node",
      "args": ["C:\\Users\\<you>\\AppData\\Local\\Programs\\Deskpass\\dist\\index.js"]
    }
  }
}
```

| Client | Where the configuration goes | What to add |
|---|---|---|
| Claude Code | The `claude` command, run in any folder. `install.ps1` runs it for you when `claude` is on PATH. | `claude mcp add --scope user --transport stdio deskpass -- node "C:\Users\<you>\AppData\Local\Programs\Deskpass\dist\index.js"`, then `claude mcp list` shows `deskpass`. |
| CodeBuddy | CodeBuddy Settings (top right of the chat panel), MCP tab, Add MCP (JSON editor). | The block below. CodeBuddy needs `"type": "stdio"`. |
| Cursor | `%USERPROFILE%\.cursor\mcp.json` for all projects, or `.cursor\mcp.json` inside one project. | The printed definition as it is. |
| Claude Desktop | `%APPDATA%\Claude\claude_desktop_config.json` (Settings, Developer, Edit Config). | The printed definition as it is; if the file already has an `mcpServers` object, add only the `"deskpass": { ... }` entry to it. Restart Claude Desktop. |
| Codex CLI | `%USERPROFILE%\.codex\config.toml` | The TOML below. |

CodeBuddy:

```json
{
  "mcpServers": {
    "deskpass": {
      "type": "stdio",
      "command": "node",
      "args": ["C:\\Users\\<you>\\AppData\\Local\\Programs\\Deskpass\\dist\\index.js"]
    }
  }
}
```

Codex CLI (`config.toml`):

```toml
[mcp_servers.deskpass]
command = "node"
args = ["C:\\Users\\<you>\\AppData\\Local\\Programs\\Deskpass\\dist\\index.js"]
```

Any other stdio MCP client works the same way: command `node`, one argument (the
absolute path of `dist\index.js`), and any server name you like. After editing a
client's configuration, restart the client.

Known limitation: a client that does not support MCP elicitation gets the Windows
approval dialog instead of an in-client prompt. If that client's tool-call
timeout is shorter than the time you take to answer the dialog, the client may give
up on the call while the dialog is still open. Deskpass guards against doing the action
twice in two ways. If the client cancels the call (MCP cancellation) before any input
is sent, nothing is sent after you allow, and your answer is remembered, so a retry does
not ask again. And when the agent sends the call again with the same `action_id`,
Deskpass returns the first result and never acts twice. Claude Code (checked with
2.1.334) does send the cancellation when its tool timeout runs out, so an approval you
answer after the timeout sends nothing; the `action_id` resend still guards a client
that does not cancel. A call
sent without an `action_id` and then repeated is not protected. In that case approve the
dialog, then ask the agent to retry the action; the approval is remembered according to
your settings.

The full user guide in Traditional Chinese (first approval, the settings page,
background operation, emergency stop, SmartScreen, uninstalling) is
[docs/user-guide.zh-TW.md](docs/user-guide.zh-TW.md).

## Evidence

Reproducible numbers only; no speed or success-rate benchmarks.

- **npm tests:** 711 tests, 707 pass and 4 skipped (the end-to-end tests that
  open real windows skip without a desktop), run as CI runs them with
  `DESKPASS_NO_DESKTOP=1`.
- **Rust unit tests:** 109 pass (`cargo test --bins` in `helper/`).
- **Rust desktop tests:** the integration tests in `helper/tests` drive real
  windows, so CI only checks that they compile; they run on a real desktop.
- **CI:** every push to `master` and every pull request runs the TypeScript build,
  the Rust unit tests and the npm tests on `windows-latest`
  ([workflow](.github/workflows/ci.yml)).

## Known limitations

- Windows 10 (2004 or later) and Windows 11 only.
- Windows running as administrator cannot be operated, and Deskpass never
  elevates itself.
- Unlocked Windows Terminal: Windows Terminal 1.18 and later runs all its windows
  in one process, so when the AI client runs in such a window, every Windows
  Terminal window is blocked for the AI; run the AI client somewhere else. When
  Deskpass cannot read which processes the AI client runs under, no Windows
  Terminal unlock counts until the helper can answer. When Windows Terminal is
  the default terminal and the shell that runs the AI client was started from
  Start or Run, the hosting Windows Terminal is not among those processes and is
  not recognised (Windows 11 hands the console over); start the AI client inside
  the Terminal app, or outside Windows Terminal, for example in VS Code.
- Unsigned apps are recognised by their path: if one moves, or later ships
  signed, the choices you made for it (for example blocking it) no longer apply,
  and the log does not point this out. So is a signed app whose file name is not
  the name in its version information (a renamed copy), or that has none: it can
  only be allowed once. Signed Electron apps such as VS Code are the exception:
  their version information names Electron, and they can still be always allowed.
- The AI cannot type or paste into password fields and asks you to type instead,
  but a password field the app does not mark as one is not recognised.
- Typing and key presses follow the app's pace, slower than pasting; long text is
  sent in several calls. In some built-in UWP apps (Calculator, Settings)
  Deskpass cannot confirm every key was read, so the AI is asked to check with a
  screenshot.
- A key is occasionally lost when Deskpass falls back to bringing an app to the
  front; about 1 in 30 runs in testing under natural conditions.
- Background operation:
  - Not every app supports it. Web content and apps that draw their own surface
    (for example the Paint canvas) usually have no elements to act on, so the AI
    gets `background_unavailable` and may redo the action in the foreground.
  - A background scroll scrolls the list or pane under the point with wheel
    messages posted to the window there, or through UI Automation when those
    move nothing, not with the real mouse wheel: one step is a small
    increment, which need not be the distance of a wheel notch, so the AI checks
    the result with a screenshot. Scrolling is background by default, which is a change from
    earlier versions; where nothing under the point scrolls, the AI gets
    `background_unavailable` and may redo it in the foreground.
  - A background click is a UI Automation action, not a real mouse click. A few
    apps react only to the real mouse: the action reports success but nothing
    changes. The AI checks with a screenshot.
  - Ticking a checkbox in the background occasionally has no effect in a few
    apps; the result reports the unchanged state, so the AI can redo it.
  - A key you type in the instant between the app grabbing the foreground and
    Deskpass handing it back can reach that app. This is why Deskpass waits for
    you to stop typing first.
  - Occasionally the foreground cannot be handed back: the action is done but
    your window lost focus. The AI is told and does not repeat the action; click
    back into your window.
  - If your front window is one that cannot take focus (such as the on-screen
    keyboard), the window stacking order afterwards may differ from before.
  - A drop-down that the app draws as its own popup can appear on top of your
    window; Deskpass does not move it.

## Tests

You need Node.js 22 or newer and Rust stable with the MSVC toolchain (Visual
Studio C++ build tools).

```powershell
npm ci
npm run build:ts
$env:DESKPASS_NO_DESKTOP = "1"   # skip the end-to-end tests that open real windows, as CI does
npm test
cargo test --manifest-path helper/Cargo.toml --bins
```

Without `DESKPASS_NO_DESKTOP`, `npm test` also runs the end-to-end tests, and
`npm run test:rust` runs the desktop tests in `helper/tests`. Those send real
input to the project's own test windows: keep the screen unlocked, leave the
mouse and keyboard alone, and do not run the two suites at the same time.
[docs/development.md](docs/development.md) has the details.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for building, testing and keeping both
READMEs in step. Release notes are in [CHANGELOG.md](CHANGELOG.md). To report a
security problem, follow [SECURITY.md](SECURITY.md).

## Acknowledgements

- [trycua/cua](https://github.com/trycua/cua): its Windows driver's explicit
  background and foreground delivery modes shaped
  [ADR 0001](docs/adr/0001-uia-actions-background-delivery.md). Deskpass took
  ideas from it; no code was copied.
- [Hallpass](https://github.com/norton77930/hallpass): the sibling project for
  Chrome, whose installer approach Deskpass follows.

## License

[MIT](LICENSE).
