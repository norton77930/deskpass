# Deskpass

Deskpass lets an AI operate apps on a Windows desktop within the scope the user has approved; the user can see what it does and stop it at any time.

## Language

### How actions are delivered

**Background delivery**:
When the AI acts on an app, the user's foreground window, window stacking order and cursor are the same after the action as before it, and no keyboard input is sent to the window the user is working in. If the app grabs the foreground itself, **foreground restore** puts it back immediately, so the user does not notice.
_Avoid_: background mode (acceptable for the feature as a whole, not for the way a single action is delivered), silent operation, hidden operation

**Foreground restore**:
During background delivery, when the target app grabs the foreground itself, Deskpass immediately puts the foreground and the window stacking order back as they were before the action. Only a foreground grabbed by the target app is restored; windows the user switches themselves are left alone.
_Avoid_: refocus, focus steal-back, auto switch-back

**Foreground delivery**:
Bring the target to the foreground first, then send real mouse or keyboard input, and hand the foreground back to the user afterwards.
_Avoid_: normal mode, regular mode, default mode

**Background unavailable** (`background_unavailable`):
The explicit refusal returned when an action cannot be completed by background delivery. The AI decides whether to redo that one action with foreground delivery; Deskpass never switches to the foreground by itself.
_Avoid_: automatic fallback, auto fallback, silent retry

### Who decides what the AI may operate

**Unlock** (解除封鎖):
On the settings page, and only after the user chooses Allow in Deskpass's native confirm window, the user relaxes an app on the unlockable list from its built-in blocked tier to the high tier. The list has one app, the Store Windows Terminal (package family `microsoft.windowsterminal_8wekyb3d8bbwe`), and every other blocked app stays blocked. An unlocked app is asked every server session through the native dialog, with no always-allow, and the user locks it again with one click that takes effect at once. The Windows Terminal that hosts the AI's own client is never operated, unlocked or not.
_Avoid_: unlock whitelist (解鎖白名單), release (放行), override, bypass

### Sending an action once

**action_id**:
An id the AI chooses for one action it intends to take (1 to 64 characters of letters, digits, `_` and `-`), sent with a state-changing tool, or once for a whole `computer_batch`. Deskpass keeps what the call ended with in memory for 10 minutes or 200 calls. Sending the same call again with the same id returns that result and does not act a second time. A new action intent gets a new id; an id is reused only to resend a call whose result never arrived, with the same tool and parameters. Reusing it for a different call is refused (`action_id_reused`) and sends nothing. The records are never written to disk.
_Avoid_: request id, idempotency key, retry token, call id

**Replay**:
The result Deskpass returns when a call arrives with an `action_id` it already holds a finished result for. It is the first call's result, with a line saying so put first, and nothing is sent to the app again. A replay is recognised by the first line of its text; a result that had `structuredContent` also carries `replayed: true` there. A replay is not an error and does not count in the stall hint.
_Avoid_: retry, cached result, second run

**Outcome** (`outcome`):
The label a failed state-changing call carries (with `sent`, whether any input was sent) in `structuredContent`, and also in a line at the end of the error text (some clients show the model only that text), so the AI can tell whether repeating the call is safe. `not_performed`: nothing was sent, so the call can be repeated. `partial`: only part of the input was sent. `unknown`: the input was sent and what it did is not known. After `partial` or `unknown` the AI looks at the window before acting again and does not redo the action under a new `action_id`. A success has no outcome.
_Avoid_: status, result code, error type
