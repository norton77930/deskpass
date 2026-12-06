# Deskpass error codes

Read this after a `computer_*` call fails. Each entry gives what the code means and what to do next.
The error message itself often names the window, element or reason; use those details.

When a call that changes something fails, a line at the end of the error text (before the stall hint, if there is one) is `sent: <true|false>, outcome: <outcome> - <what to do>` (`sent: <true|false>, outcome: <outcome>.` with no advice after a stop or a report-to-the-user code, after `action_in_progress` and `cancelled_before_dispatch` (resend the same call), after `app_changed` (choose the window again) and after `password_field` when `sent` is false (ask the user to type it): their own message says what to do), and `structuredContent` has the same two fields (for a batch, they are on the failed step's line, `(sent: ..., outcome: ...)`, and in `structuredContent.steps`). Read them before the message:

- `outcome: not_performed` (`sent: false`): nothing was sent, so a corrected call cannot act twice. It is safe to retry (`app_changed` and `action_id_reused` are `not_performed` too). The exception is a batch that was kept after an earlier acting step had run: the same `action_id` only replays its result.
- `outcome: partial` (`sent: true`): only part of the input was sent.
- `outcome: unknown` (`sent: true`): the input was sent and what it did is not known.

After `partial` or `unknown`, look at the window first (`computer_screenshot` or `computer_get_ui_tree`). Do not redo the action under a new `action_id`.
Never repeat the identical call: change the window, the element, the delivery or the tree first.

Contents:

- [The user stopped or refused](#the-user-stopped-or-refused)
- [The window](#the-window)
- [Elements and UI trees](#elements-and-ui-trees)
- [Background delivery](#background-delivery)
- [Screenshot coordinates](#screenshot-coordinates)
- [Input, waiting and reading](#input-waiting-and-reading)
- [Launching apps](#launching-apps)
- [Resending and cancelling](#resending-and-cancelling)
- [Deskpass itself](#deskpass-itself)

## The user stopped or refused

These are the user's decisions. Do not retry and do not look for a way around them.

### `interrupted`

The user pressed Esc and stopped Deskpass, during or before this call.
Next: stop calling the tools. End the turn and tell the user what was done and what was not.

### `stopped_by_user`

The user stopped Deskpass earlier and did not allow it to continue (or could not be asked).
Next: same as `interrupted`. Do not call the tools again in this turn.

### `approval_declined`

The user declined an approval question: an app's first use, the clipboard, or a key combination such as one with the Win key or alt+f4. Nothing was sent.
Next: tell the user. For a key combination, another way that needs no consent (a button or menu item in the tree) is fine to use.

### `approval_refused_earlier`

The user refused this app (or this key combination) earlier in the session, so Deskpass will not ask again.
Next: tell the user. Restarting the MCP server clears the refusal, but that is the user's call.

### `approval_unavailable`

The user could not be asked: neither the client nor a Windows dialog could show the question.
Next: tell the user. Do not retry.

### `blocked_app`

The app is in the blocked tier (the built-in list or the user's own setting) and can be neither launched nor operated.
Next: tell the user which app it is. Do not try another route into the same app.

### `elevated_target`

The app runs as administrator, and Deskpass cannot operate it.
Next: tell the user. They can do this step themselves, or run the app without administrator rights.

### `password_field`

The element is a password field. Deskpass never reads or writes passwords. Usually nothing was sent (`outcome: not_performed`). If typing moved into a password field partway, part of the input was sent (`outcome: partial`): look at the window first.
Next: ask the user to type it themselves. `computer_element_action` with `focus` on the field can put the cursor there for them.

### `in_use`

Another AI session holds the computer. The message says which process and when it last made a call.
Next: tell the user. An idle session releases the computer by itself after a while; the message says how long.

## The window

### `dialog_open`

The window has a dialog open (a Save As box, a message, a sign-in prompt) and blocks input to itself. The message names the dialog's `window_id`.
Next: read that dialog's tree and act in it (finish it, or cancel it), then return to the main window.

### `window_not_found`

The window no longer exists: it was closed, or a dialog finished.
Next: `computer_list_windows` and continue with the current `window_id`. After a dialog closes this is often expected.

### `window_minimized`

The window is minimized, so it cannot be read or waited on.
Next: `computer_activate_window` (this takes the foreground), or ask the user to restore it if they asked not to be disturbed.

### `window_not_operable`

The window cannot be operated (hidden, or not a normal app window).
Next: `computer_list_windows` and pick the visible window of the app.

### `app_unresolved`

The app inside the window could not be identified yet; it may still be starting.
Next: `computer_wait_for` `window_appears` with its title, or wait about a second, then `computer_list_windows` and retry.

### `app_changed`

The window no longer belongs to the app that was approved. Deskpass checks this again before every action, so it can happen at any call: the window was closed and another app now has its handle, a frame now hosts another app, or the window turned into another app while the user was being asked for approval.
It sent nothing: `outcome` is `not_performed`.
Next: `computer_list_windows` and choose the window again.

### `target_obscured`

Another window covers the target at that point. The message names it and says whether it stays on top.
Next: if it does not stay on top, `computer_activate_window` on the target and retry (this takes the foreground). If it does, act on an element or point it does not cover, or ask the user to move it.

### `offscreen`

The point or element is outside every screen, because part of the window is off screen.
Next: use an element or point on the visible part, or ask the user to move the window back.

## Elements and UI trees

### `no_ui_tree`

There is no tree to take the element number from: none read yet, or the one named was replaced or dropped.
Next: `computer_get_ui_tree` (narrowed with `query` if you know the label) and use a number from it.

### `element_not_found`

The element is gone, or the window changed since its tree was read.
Next: read a new tree and find the element again by its name. Do not act on another element in its place.

### `not_supported`

The element cannot do that action, is disabled, or is read-only. The message lists the actions it does have.
Next:

- `computer_set_value` refused: click or focus the field, then `computer_type_text`.
- A disabled element: the app is not ready for it. Look in the tree for what enables it, such as a required field or a selection.
- `computer_read_text` refused: the element offers no text. Read its name or value in the tree, or take a screenshot.
- A background click by coordinates on an open popup menu refused as disabled: the popup is not in the window's tree, so the click went to the element underneath it. Use the command's standard shortcut, or redo the click with `delivery_mode: "foreground"`.

### `invalid_params`

The arguments do not fit the tool: a missing or wrong parameter, an element number past the tree, a tree of another window, or an unknown key name. If the tool's schema had not been loaded yet, the message includes it.
Next: fix the arguments as the message says. Load the tool's schema first if your client defers tools.

## Background delivery

### `background_unavailable`

The action could not be done in the background, so nothing was sent and the window was not brought forward. The reason says why:

- `needs_pointer`: a right click, double click, modifiers or a non-left button.
- `no_click_pattern`: the element has no click pattern.
- `no_element_at_point`: nothing is at the point.
- `focus_needs_foreground`: focus needs the foreground.
- `no_scroll_pattern`: nothing at the point scrolls.
- `minimized`: the window is minimized.
- `tool_needs_foreground`: the tool always uses real input.

Next: first look for a background route: another element, `computer_element_action` instead of a click, or `computer_set_value` instead of typing. If there is none, decide whether taking the user's foreground for this one action is acceptable. If the user asked not to be disturbed, ask them first. Then redo only that action with `delivery_mode: "foreground"` and go back to background for the next ones. In a `computer_batch`, the batch stopped at this step: redo it alone and continue.

## Screenshot coordinates

### `no_screenshot`

A click or scroll by coordinates needs a screenshot of this window first.
Next: prefer an element from the UI tree. If the target really has no element, take `computer_screenshot` and use its coordinates.

### `stale_screenshot`

The window was resized or moved since the screenshot, so its coordinates no longer fit. Nothing was sent.
Next: take a new screenshot and use coordinates from it, or switch to an element number.

### `out_of_bounds`

The point or region lies outside the screenshot image.
Next: use coordinates inside the image of the latest screenshot (image pixels, not screen pixels).

## Input, waiting and reading

### `input_failed`

Input could not be delivered, for example because the window lost the foreground mid-way, or typing hit its 20-second limit. The message says how much was sent, and `outcome` is usually `partial`.
Next: check the current state (a tree read with `query`, or a screenshot) before sending anything again, then send only what is missing. For long text, prefer `computer_set_value`, or `computer_paste_text`.

A background `computer_set_value` whose change made the app open its own dialog (File Explorer asking about a name that already exists, or about a changed extension) is also `input_failed` after about 3 seconds, with `sent: true` and `outcome: unknown`. Its message names the dialog (`window_id`, title and buttons), and `structuredContent.dialog` has the same (`window_id`, `title`, `buttons`). Whether the value was applied is not known until the dialog is answered: the app may be asking before it applies it (File Explorer does not rename until its dialog is answered). While the dialog is open the app may not answer UI Automation, so the dialog's UI tree and background clicks may not work. Deskpass does not answer it.
Next: call `computer_activate_window` on the dialog's `window_id` first, since another window may lie over it, then take a screenshot of it and answer it with a foreground click on the button you mean (`delivery_mode: "foreground"`) or a key such as Enter or Esc; if the choice is not clearly what the user asked for, ask the user. Then check the result before going on.

### `read_back_mismatch`

A `set_value` step of a `computer_batch` sent its value, and the field still reads something else after a brief re-read: the app may have formatted the value, ignored it, or applied it late. The batch stopped at that step and the steps after it were not run. `sent` is `true` and `outcome` is `unknown`. Only a batch step gives this code: a `computer_set_value` called alone whose read-back differs is a success with a warning, and `read_back_matches` is `false` in its `structuredContent`.
Next: look at the window first (a screenshot, or a tree read of the field); the app may only have formatted the value, and then nothing is missing. Send only what is missing, in a new batch with a new `action_id`. Do not redo the whole batch, and do not resend it under the same `action_id` (that only replays this result).

### `wait_timeout`

The `computer_wait_for` condition did not hold within the time limit. No input was sent, and nothing else is implied.
Next: check whether the text or title you waited for is right (read the tree or `computer_list_windows`). A dialog may have an empty title: look for the window whose `owner_window_id` is the app's window instead. Wait longer only if the app is clearly still busy.

### `read_timeout`

The app did not answer a text read within 3 seconds, so nothing was returned.
Next: wait a moment and read again, perhaps with a smaller `max_chars`; or read the tree or a screenshot instead.

### `clipboard_busy`

Another program holds the clipboard, so it could not be read.
Next: try again in a moment.

## Launching apps

### `launch_failed`

The app could not be found or started. A name works only if Windows registers it under App Paths (`notepad`, `mspaint`); File Explorer, Settings and Store apps are not, and a URI such as `ms-settings:` is not an app.
Next: `computer_list_apps` and launch by its `app_id`, or pass the full executable path. If an `app_id` fails too ("Could not tell which executable that app runs"), use the full path; File Explorer is `C:\Windows\explorer.exe`. If the app is already open, `computer_list_windows` finds it.

## Resending and cancelling

These come from `action_id` (sending the same call again without doing it twice) and from a client that cancels a call.

### `action_id_reused`

You used one `action_id` for two different calls (another tool, or other params). Nothing was sent, and the first call's record is unchanged. `outcome` is `not_performed`.
Next: use a new `action_id` for the new action. Use the old one again only to resend the first call as it was.

### `action_in_progress`

The first call with this `action_id` may still be running, for example the user has not answered the approval question, and it did not finish while the resend waited. This resend sent nothing itself (`outcome: not_performed`).
Next: wait, then resend with the same `action_id`: you get the first call's result once it ends. Never use a new `action_id` for this action, and do not look for another way to do it: the first call may still act.

### `cancelled_before_dispatch`

The client cancelled this call before any input was sent, so nothing was done (`outcome: not_performed`). Your client normally never shows this result, since a cancelled call gets no response; it is in Deskpass's log. The user's answer to an approval question is kept, so a retry does not ask again. In a batch whose earlier steps had already run, the step's line says so: only that step and the later ones were not run, and the earlier steps' results stand.
Next: if you do see it, send the call again, with the same `action_id` if it had one. For a batch whose earlier steps had already run, do not resend the whole batch, and do not resend it with the same `action_id` (that only replays this cancelled result): send only the steps that were not run, in a new batch with a new `action_id`.

Not an error code: a replay. A resend with a used `action_id` returns the first call's result with a note line first, and `replayed: true` in `structuredContent` when the first result had one (a failure always does, and so does a success with `structuredContent`, whose `text` field then starts with the note line; a success without `structuredContent` has none, so the note line is how you tell). Nothing was done again. `sent` and `outcome` are the first call's, so read them as you would have the first time.

Not an error code: the stall hint. From the third failure in a row of the same call with the same error, the error text ends with a sentence saying so. Do not repeat the call: take a screenshot or read the UI tree to check what the window shows now, then try another method. An error whose own text says to stop, to report to the user, or to resend the same call later (`stopped_by_user`, `interrupted`, the approval refusals, `blocked_app`, `elevated_target`, `in_use`, `action_in_progress`, `cancelled_before_dispatch`; most `blocked_app` messages say to stop or report, a few say to launch the app by its own name) never gets the hint: follow that text.

## Deskpass itself

### `capture_failed`

The window could not be captured, for example because it has no visible area.
Next: make sure the window is shown (`computer_list_windows`), then use the UI tree, which needs no picture.

Not an error code: a Chromium-based window (Edge, Chrome, an Electron app) that other windows fully cover can stop painting. Its screenshot then comes back blank and its UI tree has no web content. It paints again once it is no longer fully covered. Bringing it forward (`computer_activate_window`) is a deliberate foreground choice; if the user asked not to be disturbed, ask them.

### `helper_crashed`, `helper_timeout`, `helper_version_mismatch`

Deskpass's background helper stopped, did not answer, or does not match the server version. If it stopped or did not answer after the input was sent, `outcome` is `unknown`.
Next: if `outcome` is `unknown` or `partial`, check the window first. Otherwise retry once. If it fails again, tell the user. Restarting the MCP server or reinstalling Deskpass fixes it.

### `windows_only`

Deskpass runs only on Windows.
Next: tell the user.
