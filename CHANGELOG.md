# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.4.0] - 2026-12-06

### Added

- A successful `computer_set_value` carries `read_back_matches` (`true` or
  `false`) in its `structuredContent` and in the log's `tool_call`, so a client
  that sees only the structured result can tell whether the field reads back as
  sent. It is absent for a password field and for a field that could not be read
  back. The text of the result is unchanged. Called alone, a read-back that
  differs is still a success with a warning.
- A new error code, `read_back_mismatch`, only on a `computer_batch` step: a
  `set_value` step whose field still reads differently after the read-back is
  now a failed step (`sent: true`, `outcome: unknown`), and the batch stops
  there; the steps after it are not run, and the message asks the AI to look at
  the window and send only what is missing. The foreground notices of that step
  (`restore_failed`, `foreground_restored`) stay on its line. A single
  `computer_set_value` never returns it. The `deskpass` skill, its error
  reference, the tool descriptions and `docs/development.md` describe it.
- A background `computer_set_value` that makes the app open its own dialog (File
  Explorer asking about a name that already exists, or a changed extension) is
  still `input_failed` after about 3 seconds with `sent: true` and
  `outcome: unknown`, but now names the dialog (window id, title, push
  buttons; check boxes, radio buttons and group boxes are not listed) in its
  text and in `structuredContent.dialog`, says it is not known whether the
  value was applied until the dialog is answered (the app may be asking before
  it applies it; File Explorer does not rename until then), and says to bring
  the dialog to the front with `computer_activate_window` first, since another
  window may lie over it, then to answer it with a screenshot and a foreground
  click or key. Deskpass does not answer it. The skill's error reference
  describes it.

### Changed

- The read-back of `computer_set_value` treats a line break as the same
  whether it is CR LF, CR or LF, so a multi-line field (Notepad, for example)
  that stores the new line it was sent as CR LF no longer reads as "not what
  was sent".
- When the first read-back of `computer_set_value` differs, the helper reads
  again briefly before deciding, and stops at once on a match, so an app that
  applies the value a moment late (File Explorer renaming an item) reads as
  sent. The limit is in `docs/development.md`.
- The `deskpass` skill says that a web page's select box and date input are not
  for `computer_set_value` (focus the element and use the keyboard), that the
  file name box of a file dialog takes it, and that a batch stops on
  `read_back_mismatch`.

### Fixed

- A foreground `computer_set_value` or element action whose app did not answer
  within its time limit said Deskpass keeps giving the foreground back if the
  app takes it, but only a background action does that. Its message now says
  only that the app may still perform the action later.
- `computer_set_value` on the file name box of a common file dialog (Save As,
  Open) with a name already in it reported "reads back as sent", but the dialog
  used the old name and saved the file under it, in the folder the dialog was
  showing. The text now goes in as an edit, in the background and without moving
  the keyboard focus, so the dialog uses it. Old-style file dialogs and an Office
  app's own Save As screen are not recognised and behave as before.
- `computer_element_action` `invoke` in the background on a dialog's button
  (a file dialog's Save button, a message box's buttons), while another window
  was in front answered ok (with the foreground given back) but the dialog did
  not act on the click. The click is now delivered as the command the button
  sends to its dialog, queued for the app without giving the button the
  keyboard focus, so the click works, also when the app is busy for a moment,
  and the click itself no longer makes the dialog take the foreground, so the
  window in front stays in front and no restore is reported for it.
  The answer does not wait for a prompt the click opens (overwrite this file?)
  to be closed: it comes after a short bounded wait (at most 1 second) for the
  app to answer. Other elements, and `foreground` delivery, are unchanged.
- `computer_set_value` on an item of File Explorer's file list (or a file
  dialog's) renamed the items that were selected instead of that item, as
  File Explorer writes the value into the selection with the item added to it;
  since a renamed item stays selected, a run of renames went wrong from the
  third. The item is now made the only selected one before its value is
  written, so the rename goes to that item and the AI needs no `select` first.
  This changes the user's selection in that window. When the item cannot be
  selected, nothing is written (`sent: false`, `outcome: not_performed`). Other
  apps' list items and fields are unchanged. The tool description, the
  `deskpass` skill and `docs/development.md` say so.

## [0.3.1] - 2026-12-03

### Changed

- A success that has `structuredContent` now also has the whole text of the
  result in it, as `structuredContent.text`: the result's text blocks joined
  with a newline. Claude Code shows the model only the `structuredContent` of
  such a success and drops its text, so the model did not see lines such as the
  one saying the user's window lost the foreground. This covers every success
  that carries `structuredContent`: a background click (also with
  `restore_failed` or `foreground_restored`), `computer_set_value`,
  `computer_element_action`, a background scroll, and the window and element
  conditions of `computer_wait_for`. The text blocks and the other fields are
  unchanged. An error, a success without `structuredContent` and the success of
  a `computer_batch` are unchanged. The replay of such a success has a `text`
  that starts with the replay line, and still has `replayed: true`. The tool
  descriptions and the `deskpass` skill say so.
- `app_changed` (the window has turned into another app) is reported as
  `sent: false` and `outcome: not_performed`, also as the failed step of a
  `computer_batch`; it could be reported as `unknown` before, though the check
  is made before any input. A call with an `action_id` that fails this way is
  not kept, so the same id runs again.
- The line at the end of an error text gives no advice after the labels when the
  error's own message already says what to do: it is only `sent: false,
  outcome: not_performed.`, without "the call can be repeated". These are the
  errors that never get the stall hint (the user's stop, the approval refusals,
  `blocked_app`, `elevated_target`, `in_use`, and the two that say to resend the
  same call, `action_in_progress` and `cancelled_before_dispatch`) and, new in
  this version, `app_changed` (the message asks the AI to choose the window
  again) and `password_field` when nothing was sent (the message asks the AI to
  have the user type it). A `password_field` that stopped typing partway keeps
  its advice to look at the window. `app_changed` and `password_field` still
  count towards the stall hint. The tool descriptions, the `deskpass` skill and
  `docs/development.md` describe this, and say that the line is at the end of the
  error text, where a stall hint may follow it, and for a `computer_batch` on the
  failed step's own line, not "the last line".

## [0.3.0] - 2026-12-03

### Added

- The `deskpass` agent skill, a short guide for an AI that operates Windows apps
  through the `computer_*` tools. It covers what the tool descriptions cannot,
  the choices that span several tools: read the window's UI tree first and act
  on elements by number, with coordinates only for web content, canvases and
  custom-drawn controls; act in the background by default and take the
  foreground only as a deliberate choice for one action; write a whole field
  with `computer_set_value` instead of typing it key by key; combine predictable
  steps in `computer_batch` and wait for a condition with `computer_wait_for`
  instead of a guessed number of seconds; read long text with
  `computer_read_text` instead of screenshots or the clipboard; narrow a large
  tree with `max_depth`, `interactive_only` or a subtree root; and what to do
  after each error code (for example `background_unavailable`,
  `stale_screenshot`, `interrupted`), kept in `references/errors.md` and read
  only when an error occurs. A test fails when the skill names a tool or error
  code that the server no longer has.
  On eight desktop tasks run twice each with Claude Sonnet 5.5, the runs that
  read the skill took 10 screenshots instead of 32, sent input through the
  foreground 14 times instead of 24 and hit 4 tool errors instead of 24. They
  used about 12% more tokens (1,354,205 against 1,205,438). They finished 15
  of 16 tasks against 16 of 16 without it: in the one failure the
  Settings window took the foreground after a background action, which the
  same steps did not cause in seven other runs.
- `install.ps1` installs the skill. It keeps a copy in
  `%LOCALAPPDATA%\Programs\Deskpass\skills\deskpass` and prints its path at the
  end, for AI clients other than Claude Code to use by hand. When Claude Code is
  there (its config folder exists or `claude` is on PATH) it also installs the
  skill to `<config folder>\skills\deskpass`, where the config folder is
  `CLAUDE_CONFIG_DIR` when that is set and `%USERPROFILE%\.claude` otherwise
  (a full path is required). The installed folder holds a marker file,
  `.deskpass-skill.json`, with the version; an install over a marked folder
  replaces it whole, so nothing of the old version stays. A `deskpass` folder
  without the marker, or one that is a junction or symlink, is never
  overwritten: the install warns, skips the skill for Claude Code and carries on.
  Without Claude Code the skill step is skipped without an error. Whatever goes
  wrong in this step is only a warning. The release zip contains the skill in
  `skills\deskpass`, covered by the same SHA-256 and build provenance, and the
  packaging check fails when a skill file is missing.
- `uninstall.ps1` removes the skill in the Claude Code config folder, found by
  the same rule as at install, only when the folder has the Deskpass marker; a
  folder without it is kept and the reason is shown. `-RemoveData` is unchanged.
  The copy in the install folder goes with the program files. The messages
  about the skill are in English and Traditional Chinese like the rest of the
  scripts.
- The user can unlock the Store Windows Terminal, the one built-in block with an
  exception. In the settings page's App tab the row of the Store Windows
  Terminal (listed whenever it is installed, tagged "Can be unlocked") has an
  "Unlock..." button; Deskpass opens its own confirmation window that lists the
  risks, and the unlock takes effect only when the user chooses Allow there
  (focus on Cancel, Allow ignored for 0.7 seconds, Esc, close and 60 seconds
  without an answer cancel). "Lock again" takes effect at once with no
  confirmation, also in a running session. An unlocked Windows Terminal is high
  risk: asked every server session through Deskpass's own dialog (never the
  client's question), with "Deny" and "Allow once" only. Only that package can be
  unlocked: Windows Terminal Preview, the portable build, a renamed copy, the
  `wt` alias and every other terminal stay blocked, and no MCP tool or approval
  dialog can unlock. The unlock is kept in `unlocks.json` beside the grants file,
  signed the same way (MAC, `generation`); unlike the grants file, any bad
  entry voids the whole file, nothing is unlocked and `unlock_invalid` is logged.
  Rollback is stopped by a floor the helper keeps in the registry
  (`HKCU\Software\Deskpass\UnlockFloor\<hash of the data folder>`, value
  `generation`, never lowered): a file below it is void (`unlock_invalid`, reason
  `rollback`), every write goes on above it and raises it first, and when it
  cannot be read nothing is unlocked (reason `floor_unavailable`; unlock and
  relock on the settings page answer 503). It stops anything that can only
  write files, such as copying an old `unlocks.json` back after a relock. A
  missing or void file seen by the settings server raises the floor by one, so
  a hidden file put back later is void too (not when no settings page read the
  folder while the file was gone); it
  does not stop something that can write the user's registry, and the grants
  file still has only the per-process guard. A floor of the wrong type or at its
  maximum blocks unlocking until the key is deleted by hand.
  `uninstall.ps1 -RemoveData` keeps this key on purpose and prints the command
  to delete it (`reg delete "HKCU\Software\Deskpass\UnlockFloor" /f`); only the
  message of the script changed, not what it deletes.
  Settings server: `POST /api/unlock` (202 and an `id`, `GET /api/unlock?id=`,
  sharing the confirm slot with "Restore default...") and `POST /api/relock`;
  log events `tier_unlocked`, `tier_relocked`, `unlock_confirm`,
  `unlock_invalid` and `client_host_unknown`. `computer_launch_app` starts an
  unlocked Windows Terminal by its `computer_list_apps` `app_id` or full path,
  and `computer_list_apps` marks it blocked or not to match. The helper protocol
  is now version 20 (`confirm_change` kind `unlock`, `grant_mac` kinds `unlock`
  and `unlock_file`, `process_ancestors` and `unlock_floor`), so the helper and
  the server must be from the same build. The signed text of the `unlock` and
  `unlock_file` kinds includes the kind's name, so an `unlocks.json` from an
  older development build reads as `bad_mac` and the user unlocks again. See
  ADR 0004.
- The AI cannot operate the Windows Terminal that hosts its own AI client, even
  when unlocked: it gets `blocked_app`, with a message that asks it to tell the
  user the client can run elsewhere, for example in VS Code's terminal. The
  server finds the host from the helper's `process_ancestors`, kept once the
  helper has answered; when the ancestors cannot be read, no Windows Terminal
  unlock counts, and a failed request is asked again at the next check instead
  of blocking Windows Terminal for the whole server run. Windows Terminal 1.18
  and later runs all windows in one process, so there it blocks every Windows
  Terminal window. Known limit: under Windows 11's default-terminal handoff, a
  shell started from Start or Run has no Windows Terminal among its ancestors,
  so the hosting Windows Terminal is not recognised; start the AI client inside
  the Terminal app or outside Windows Terminal (for example in VS Code).
- An action is not done twice when the AI sends a call again. The tools that
  change something (`computer_click`, `computer_set_value`,
  `computer_element_action`, `computer_type_text`, `computer_paste_text`,
  `computer_press_key`, `computer_scroll`, `computer_drag`,
  `computer_move_mouse`, `computer_activate_window`, `computer_launch_app`) and
  `computer_batch` take an optional parameter `action_id`, an id the AI makes up
  (1 to 64 characters of `A-Z`, `a-z`, `0-9`, `_` and `-`; anything else is
  `invalid_params` and nothing is sent). A batch takes one for the whole batch,
  and a step that carries one is `invalid_params`. Sending the same call again
  with the same `action_id` returns what the first call ended with and does not
  run it again: no lock, no approval question, no input. That result, a replay,
  starts with a line saying so, followed by the first call's own text, and has
  `replayed: true` in `structuredContent` when the first result had one (a
  failure's `sent` and `outcome`; a plain success has none, so the line is how
  the AI tells); a resend that arrives while the first call is still running (the user has not
  answered the approval question yet) waits for it. Two new error codes:
  `action_id_reused` (the id was used for another tool or other parameters;
  nothing is sent) and `action_in_progress` (the first call did not finish
  while the resend waited, and may still be acting; the AI must not redo it
  under a new id). A call that did nothing is not kept, so the same id runs
  again. The records live in the server's memory only, for 10 minutes or 200
  calls, and are never written to disk. A call without `action_id` behaves as
  before. The tool descriptions and the `deskpass` skill tell the AI to use a
  new `action_id` for every new action and to reuse one only to resend the same
  call whose result did not arrive.
- A failed call of a tool that changes something, and the failed step of a
  `computer_batch`, say in `structuredContent` whether input was sent and what
  to do about it: `sent` (a boolean) and `outcome`, one of `not_performed`
  (nothing was sent, safe to repeat), `partial` (only part of the input was
  sent) or `unknown` (the input was sent and what it did is not known: a helper
  request that timed out, a helper that died after the input, an app that did
  not answer a UI Automation action, a paste not read by the target). After
  `partial` or `unknown` the AI looks at the window before it acts again. The
  same two labels are a line at the end of the error text, before the stall hint if there is one (`sent: true, outcome:
  partial - only part of the input was sent; ...`) and, for a batch, on the
  failed step's line (`(sent: true, outcome: partial)`), because Claude Code
  shows the model only the text of an error. A success has neither field. The
  helper's error
  data gains `input_sent` and `input_partial` for this; the helper protocol
  version is unchanged.
- The AI client's cancellation is respected. When the client cancels a call
  (MCP `notifications/cancelled`), for example because it stopped waiting while
  the approval question was open, Deskpass checks before the first input is
  sent and, if the call was cancelled, sends nothing: the call fails
  `cancelled_before_dispatch` (`not_performed`), and a batch stops before the
  step it was about to start. The user's answer to the approval question is
  still remembered, so a retry does not ask again. Input that has begun is never
  cut short. Claude Code (checked with 2.1.334) sends this cancellation when
  its tool timeout runs out, so an approval answered after the timeout sends
  nothing; `action_id` still guards a client that does not cancel.
- A stall hint. When the same call fails with the same error three times in a
  row (the same tool, the same parameters apart from `action_id` and
  `action_summary`, a batch step's `action_summary` too, the same error code),
  the error text of the third failure and of each one after it ends with a
  sentence asking the AI to change its approach, or to take a screenshot or read
  the UI tree first. It is only a hint: nothing is refused. A success, or any
  other call (a read tool too), starts the count again; a replay is not counted.
  An error that itself says to stop, to report to the user or to resend the same
  call later (a stop, an approval refusal, `blocked_app`, `in_use`,
  `action_in_progress`...) gets no hint and is never counted: the same call
  failing like that leaves the count as it was, and any other call failing like
  that starts it again.
- The action log's `tool_call` line has new optional fields: `action_id` and
  `replayed` for a call with a valid `action_id` (a replay is a line of its
  own), and `outcome` for a failed call that changes something. A cancelled call
  is logged with `result: cancelled_before_dispatch`. The log still never holds
  typed or pasted text, clipboard content, screenshots, UI trees or window titles.

### Changed

- The `blocked_app` message for a Store Windows Terminal that is not unlocked
  adds that the user can unlock it on the Deskpass settings page. Other blocked
  apps' messages are unchanged.
- The description of `computer_launch_app` says which names `app` accepts: a
  full executable path or a name registered under App Paths (`notepad`,
  `mspaint`, `winword`). Many built-in apps such as File Explorer and Settings
  are not registered, and a URI such as `ms-settings:colors` is not an app, so
  both fail with `launch_failed`; the description tells the AI to call
  `computer_list_apps` and launch by its `app_id`, or pass the full executable
  path. Behaviour is unchanged.
- `computer_read_text`'s description and the README say how to read VS Code's
  code editor: its text is offered through UI Automation only while the setting
  `editor.accessibilitySupport` is `on` (the default `auto` stays off for
  Deskpass), and then it is about 500 lines around the cursor
  (`editor.accessibilityPageSize`); otherwise the AI reads the screen or asks
  the user to turn the setting on.
- The README's known limitation about a client whose tool-call timeout is
  shorter than the approval dialog now describes this behaviour: a cancel that
  arrives before input is sent sends nothing, and sending the call again with
  the same `action_id` never acts twice.

### Fixed

- `computer_get_ui_tree` no longer numbers an element whose only ability is
  keyboard focus, such as a plain Win32 container window; 0.2.0 numbered these
  and gave them `click` and `focus`, though `interactive_only` was meant to
  change only which numbered elements it keeps. Keyboard focus still makes a
  numbered element count for `interactive_only`.

## [0.2.0] - 2026-11-08

### Added

- `computer_wait_for` waits for a window instead of for a guessed number of
  seconds: `window_appears` (a listed window whose title contains `text`, case
  ignored; the result has the window's info and `window_id`) and `window_gone`
  (the window `window_id` has closed). `timeout_seconds` is 0.1 to 30, default
  10. It needs no approval and no lock and sends no input; it looks every 300 ms
  after the previous look ended. `window_gone` is met only when Windows says the
  window no longer exists, not by a window that is hidden, on another virtual
  desktop or whose app cannot be identified, and not by a read that failed. A
  success has `met_after_ms`; a timeout is the new error `wait_timeout`, naming
  the condition and the time waited and saying no input was sent. Esc fails it
  with `interrupted` at once. As a `computer_batch` step a timeout stops the
  batch, and the wait never runs past the batch's 60 seconds. `computer_wait` is
  unchanged.
- `computer_wait_for` also waits for an element: `element_appears` and
  `element_gone` take `window_id` and `text` and match like the `query` of
  `computer_get_ui_tree` (name or value, case ignored; a password field is never
  searched). Unlike the window conditions they need the app's approval and the
  operator lock, and a blocked app is refused. The polls keep no element
  references and do not replace the window's latest tree, so the `tree_id` and
  numbers the AI holds stay valid however long the wait; once `element_appears`
  is met, one normal read returns that tree with its `tree_id` (if that read no
  longer finds the element, the wait goes on). A read that was cut short and found
  nothing does not make `element_gone` true, and a wait that only had such reads
  says at the timeout that it could not be confirmed; a match in a cut-short tree
  does make `element_appears` true. A window that closes fails the wait with
  `window_not_found`. The wait counts as lock activity. New helper method
  `find_in_ui_tree`; helper protocol version 12.
- `computer_get_ui_tree` takes two optional parameters to read less of a large
  app. `max_depth` (1 to 30, anything else is `invalid_params`) shows that many
  levels; the children below are counted in `(omitted N children)` and the tree
  ends with `truncated: depth`. `interactive_only` returns only the numbered
  elements and the lines above them; a label with nothing numbered below it is
  left out. The 500-line limit counts the lines that are output, so
  `interactive_only` reaches further down a large app; the 60-children limit and
  the 3-second budget are unchanged. Both work together and with `query`. A tree
  read with either begins with a line saying it is not the whole tree. It has its
  own `tree_id`, its numbers work with `computer_click` and the other element
  tools, and it becomes the window's latest tree. Without them the result is
  exactly what it was, and `computer_screenshot`'s `include_ui_tree` is
  unchanged. Helper protocol version 13.
- `computer_get_ui_tree` can read one part of a window: `root_element_index` (a
  number from the window's latest tree, or from the tree `tree_id` names) starts
  the walk at that element, which is level 0, and returns only what is below it.
  `max_depth` counts from the root (1 is the root alone, with its children counted
  as omitted), and `interactive_only` and `query` work as usual. The window's
  popups (menus, drop-down lists) are not included in this mode. A root that no
  longer exists is refused with the same error any `element_index` tool gives, and
  a `tree_id` without `root_element_index` is `invalid_params`. The subtree has its
  own `tree_id`, its numbers work with `computer_click` and the other element
  tools, and it becomes the window's latest tree. The result begins with a line
  saying which element it is the subtree of (the element's name is quoted and
  escaped like any app text). Without `root_element_index` the result is exactly
  what it was; `computer_screenshot`'s `include_ui_tree` and `find_in_ui_tree` are
  unchanged. Helper protocol version 14.
- `computer_read_text` reads the text of one element of a UI tree through UI
  Automation, so a model need not read it off a screenshot. `scope` is
  `selection` (the text the user has selected, from the element's text pattern
  only; several ranges are joined with line breaks and counted; nothing selected
  is a normal result with empty text) or `document` (the default: the text
  pattern's whole text, else the element's value; an element with neither is
  `not_supported`, with a hint to take a screenshot). `max_chars` is 1 to 20,000
  (the default); text past it is cut on a character, never inside a surrogate
  pair, and the result says `more: true`. The element's password state is read
  from the element itself, not from the tree, before any text is read: a
  password field is `password_field`. It uses the app's approval like a
  screenshot (risk tier, `expected_app`, elevated windows), is cut off by a stop
  (`interrupted`), gives `read_timeout` with no partial text when the app does not
  answer within 3 seconds, and changes nothing of the user's: no input, no
  clipboard, foreground, pointer or selection change. The text is returned in a
  block of its own between begin and end lines carrying a random code, after a
  line that gives the character count and `more` and says it is app content; no
  error holds app text. The action log gets a `text_read` event with the app,
  `scope`, character count and `more`, never the text. It can be a
  `computer_batch` step. Helper protocol version 15.
- `computer_read_text` reads a long text in pieces with `offset` (default 0, in
  characters, that is code points; negative or not a whole number is
  `invalid_params`). Reading in order by `offset`, as the result's note says, until
  `more` is false gives the whole text with nothing lost or repeated, and a piece
  never ends inside a surrogate pair. An offset past the end is a normal result
  with empty text. For a selection, `offset` counts in the ranges' text joined with
  line breaks, and the note counts the ranges of the selection. The text is read
  from its start up to the piece, so that providers that count characters
  differently cannot lose or repeat text: a later piece of a very long document can
  take longer, and over 3 seconds it is `read_timeout` with no partial text. Helper
  protocol version 16.

### Security

- `computer_press_key` refuses key combinations that act beyond the approved app
  until you allow them: anything with the Win key (the Win key alone too),
  `alt+f4`, `ctrl+alt+delete`, `alt+tab`, `ctrl+alt+tab`, `alt+escape`,
  `ctrl+escape`, `ctrl+shift+escape`, `ctrl+alt+escape`, `alt+f8` and `alt+f11`,
  in any order, under any key alias and with more keys held. You are asked in
  Deskpass's own Windows dialog, never through the MCP client, for one combination
  in one app. "Always allow" does not cover it, and the answer is kept in memory
  until the MCP server restarts. A refusal is remembered that long too; no answer,
  or a dialog that could not be shown, is not. Each step of `computer_batch` goes
  through the same check. Log events: `approval` with `subject: "system_key"`, the
  app and the `combination`. Helper protocol version 11.
- `computer_click` and `computer_drag` with `win` in `modifiers` (or its aliases)
  go through the same consent, under the same combination as `computer_press_key`,
  so an answer about `win` in an app holds for all three; a batch step too. A
  refusal sends nothing and brings nothing to the front. A click in the background
  stays `background_unavailable` (`needs_pointer`) with no dialog; only its
  foreground retry asks. `ctrl`, `shift` and `alt` are unchanged.
- `reg.exe` and `rundll32.exe` are started by their full `System32` path. Started
  by their bare names, Windows looked for them in the current directory first,
  which is the folder the MCP client started the server in (usually the user's
  project), so a program of that name in a cloned repository ran when the server
  started.
- `computer_launch_app` starts `.exe` files only. A `.bat` or `.cmd` ran through
  cmd.exe, a blocked-tier terminal, while the approval named only the script.
- `computer_launch_app` no longer looks a relative path up in the current
  directory: `app` is a full path or a name the App Paths registry knows.
- A signed app is known by its signer only when its file name is the original
  name in its version information. A signature covers a file's content but not
  its name, so a copy of cmd.exe saved as notepad.exe verified as Microsoft's
  Notepad and used Notepad's "Always allow"; saved as tool.exe it was a normal
  app. It is now known by its path, and the risk tiers look at both names, so
  any copy of a blocked program is blocked. A signed app whose file name differs
  from its original name, or that has no version information, can now only be
  allowed once; for other apps the identity key and existing "Always allow"
  entries are unchanged. A signed Electron app (VS Code, for one), whose version
  information names Electron whatever its file is called, keeps its identity key
  and its "Always allow". A tier you raised for an app under its signer still
  applies when the app's key changes this way. Helper protocol version 10.
- Window titles and app names are quoted and escaped in every tool result
  (`computer_list_windows`, a launch's window, and the messages that name a
  dialog, a covering window or the new foreground), as the UI tree already
  was: a title with line breaks could add lines that read as the tool's own.
  An app name, which is its executable's file description and so chosen by
  whoever built it, is also flattened to one line of at most 100 characters,
  without bidi or zero-width characters, wherever Deskpass shows it, including
  the approval question.
- The MCP SDK is 1.32.2 and zod 4.6.7 (from 1.30 and 3.25), and the locked
  dependencies are updated: `npm audit` reported 3 high and 5 moderate
  advisories, among them zod's memory exhaustion on oversized collections
  (GHSA-mrhx-c7xc-m3w5); it now reports none. Deskpass uses zod only
  through the SDK.
- A background action whose UI Automation call did not answer within 3
  seconds keeps its foreground watch until that call returns (at most 30
  seconds). The call cannot be cancelled, so the app could take the action,
  and the foreground, after the request had been answered, when nothing gave
  the foreground back any more.
- The server waits 15 seconds for `click`, `element_action` and `set_value`
  instead of 10. A background click at a point can take about 11.5 seconds at
  worst, and timing out killed the helper in the middle of the action, with the
  watch that gives the foreground back.

### Changed

- `interactive_only` now drops numbered elements that can only be scrolled into
  view: Chromium gives almost every element that ability, so in Edge it removed
  nothing. It keeps the numbered elements that can do more (an interactive
  control type, or invoke, toggle, a settable value, expand/collapse, selection
  or keyboard focus) and their ancestors. Numbering without it is unchanged.
- **`computer_scroll` now defaults to `delivery_mode: "background"`** (it was
  foreground). A background scroll does not move the cursor or turn the real
  wheel: the helper finds the deepest element of the window's own UI tree at the
  point and goes up to the first element whose ScrollPattern scrolls in that
  direction. It first posts `amount` wheel messages to the window under the point,
  and only when the position did not move (an app such as Edge ignores them, or
  the point is in a popup) calls SmallIncrement or SmallDecrement `amount` times.
  That call makes some apps (Notepad, Word, Edge) come forward for a moment, and
  the foreground is given back; the posted wheel does not. `amount` then counts
  wheel notches or small increments, and one small increment need not be the
  distance of a wheel notch, which the tool description says. The result gives
  the scroll position in percent before and after (`scroll_percent_before`,
  `scroll_percent_after`) and `moved`; an element already at the end is a success
  with `moved: false`. Nothing that scrolls at the point is
  `background_unavailable` with the new reason `no_scroll_pattern`; a minimized
  window keeps `minimized`. The border and stop notice, the wait for the user to
  stop, `foreground_restored`, the stale-screenshot checks and the user's
  "Allow background operation" switch work as for a background click (with the switch
  off a scroll is done in the foreground, with the note). Ask for the old behavior
  with `delivery_mode: "foreground"`, which is unchanged. In a `computer_batch`, a
  scroll step takes the same default. The server waits 15 seconds for a
  scroll, as for a click. Helper protocol version 17.

- Releases are built by a GitHub Actions workflow from the tagged source, not
  on a workstation: it runs the checks, packages the zip, publishes its SHA-256
  and a signed build provenance (`gh attestation verify`), and opens a draft
  release. CI's actions are pinned by commit SHA with read-only permissions,
  the Rust toolchain is pinned (`rust-toolchain.toml`), and Dependabot proposes
  updates.

- When the user has raised an app to a stricter tier, the reason given to the AI
  now says the tier was raised on the settings page, not in the control panel,
  which the settings page replaced.

### Fixed

- The first tree read of a Chromium window (Edge, Chrome, VS Code) no longer
  ends with "This app did not expose elements for its web content" when the
  web content was built while the tree was read.
- A background `computer_scroll` the app took as wheel messages now says it
  scrolled by wheel notches; it said "small increments", which is only what
  the ScrollPattern fallback does.
- `press_key`: shift plus an arrow, Home, End, PageUp, PageDown, Insert or
  Delete now selects text when NumLock is on. These keys were sent without the
  extended-key flag, so Windows read them as numpad keys and, with NumLock on,
  released shift.
- Fewer keys are lost while the user types and Deskpass falls back to bringing
  an app to the front (the 0.1.0 known limitation). Deskpass now attaches to
  the app's input thread only when bringing it forward without attaching
  failed. In a test that types every 30 ms through 6 switches per round, the
  median lost keys fell from about 4.7% to about 1% of those typed; some keys
  can still be lost, so the limitation is narrowed, not gone.
- The 0.1.0 known limitations listed a rare app identity lookup sent to the
  helper while the approval dialog is open. It was a fault in the test, not in
  Deskpass: the lookup belongs to the call that opens the dialog and is sent
  before the dialog, and Deskpass sends nothing to the helper while the dialog
  is open. The test was corrected before 0.1.0 was released, so 0.1.0 does not
  have this limitation.

## [0.1.0] - 2026-11-04

First public version of Deskpass, a Windows computer use MCP server for Claude
Code and other MCP clients.

The approval dialog, the corner notice, the settings page and the installer are
in English or Traditional Chinese, following `DESKPASS_LANG` (`en` or `zh-TW`)
or else the Windows display language.

### Added

- Per-app approval: the first time the AI wants to operate an app, a dialog
  asks the user. "Allow once" lasts for the session; "Always allow" is offered
  only for signed apps and is remembered.
- Risk tiers: apps are blocked (terminals, the registry editor, Task Manager,
  UAC prompts and Deskpass itself), high (browsers, mail, the file manager,
  password managers; always asked, never "always allow") or normal.
- A signed grants file, so "always allow" entries and raised tiers cannot be
  added or changed by editing the file.
- A settings web page, opened from the Start menu, showing which apps the AI
  can operate and its action log, with controls to block an app or revoke
  "always allow".
- UI-tree-first tools: the AI reads an app's UI Automation tree and acts on
  elements, with screenshot and zoom for what the tree does not cover.
- Background delivery for `click`, `element_action` and `set_value`: the app is
  operated without taking the user's screen or keyboard, the foreground is
  restored right away if the app grabs it, and an action that cannot run in the
  background returns `background_unavailable` instead of silently moving to the
  foreground. Background operation can be switched off in the settings page.
- The AI waits for the user to stop typing before a background action.
- A border and a corner notice while the AI operates an app.
- Stop keys: Ctrl+Alt+Esc always stops the AI; a single Esc stops it while it
  operates in the foreground.
- A batch tool that runs up to 20 steps in order.
- Logs that do not record typed text, clipboard contents or screenshots.
- A zip installer for Windows 10 (2004 or later) and Windows 11 that needs
  Node.js 22 and no build tools.

### Known limitations

- A key is occasionally lost when Deskpass falls back to bringing an app to the
  front and attaching to its input thread; about 1 in 30 runs in testing under
  natural conditions.
- If the window in front is one that cannot take focus (for example the
  on-screen keyboard) and the mouse moves during a background action, the
  window stacking order afterwards may differ from before, and the foreground
  can briefly be empty. The result may still report that the foreground was
  restored.
- Some apps (for example Calculator, Settings and Edge) take the foreground when
  a background action reaches them. Deskpass gives it back right away, but the
  screen can flicker and a key typed in that instant can reach the app.
  Preventing this by disabling the target window during the action is being
  evaluated.
- On setups with several monitors at different display scaling, window
  positions can be off by a pixel or two. If an extra keyboard layout is already
  loaded in the session, typing may not return the foreground app to its
  previous layout; this is under investigation.
- Reading the UI tree right after a background click can occasionally time out
  or miss an element (about 3 in 80 runs in testing), and a dropdown's expanded
  state was once reported wrong. Neither has been seen outside tests.
- While the approval dialog is open, a concurrent call can rarely send an app
  identity lookup to the helper before the answer; no input is sent. It was seen
  once in CI and its cause is being confirmed.
- Windows only; elevated (administrator) windows cannot be operated. Unsigned
  apps are recognised by their path, so moving one resets the choices made for
  it.
