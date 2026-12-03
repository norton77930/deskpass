//! Ticket 163 (ADR 0002): before a background action, a zero mouse move from a short-lived child
//! process, but only when the helper's own injected input is the newest input.
//!
//! The process that received the last input may set the foreground. When that is the helper (its
//! ALT tap for a foreground switch, typing, a click, or the zero move of a refused restore), the
//! Win32 UI Automation proxy, which runs inside the helper, fronts the target of a background
//! action on its first try; the helper gives the foreground back, the proxy fronts the control
//! again some 400 ms later, and a drop-down list collapses when it loses activation. A zero move
//! sent by another process makes that process the last to receive input, and the proxy then
//! behaves as it does when the user's input is the newest: the list stays expanded (measured 10 of
//! 10, 0 of 10 without it, 0 of 10 with a plain sleep instead).
//!
//! Every SendInput of the helper goes through [`send_input`], which records when it was made. The
//! user's physical input is what the idle wait's hooks saw (`idle::last_physical_input`). A
//! background action spawns the child ([`CHILD_FLAG`], [`child_main`]) only when [`wanted`] says
//! so, waits for it at most [`CHILD_WAIT`], and goes on as before whatever the child did.

use std::io;
use std::os::windows::io::AsRawHandle;
use std::os::windows::process::CommandExt;
use std::process::{Child, Command, Stdio};
#[cfg(debug_assertions)]
use std::sync::atomic::AtomicUsize;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use windows::Win32::Foundation::{HANDLE, WAIT_OBJECT_0};
use windows::Win32::System::Threading::{WaitForSingleObject, CREATE_NO_WINDOW};
use windows::Win32::UI::Input::KeyboardAndMouse::{SendInput, INPUT, INPUT_0, INPUT_MOUSE, MOUSEEVENTF_MOVE, MOUSEINPUT};

use crate::idle;

/// The helper's own command-line flag that makes it the nudge child: one zero move, then exit.
pub(crate) const CHILD_FLAG: &str = "--zero-move";

/// How long a background action waits for the child; starting one takes about 260 ms (240-470 ms
/// measured). A child still running then is killed and the action goes on.
const CHILD_WAIT: Duration = Duration::from_millis(1000);

/// When the helper last injected input, on `idle`'s clock (ms, 0: never).
static INJECTED: AtomicU64 = AtomicU64::new(0);
/// When the last child that reported its zero move sent was started, on the same clock (0: never).
static NUDGED: AtomicU64 = AtomicU64::new(0);

/// Test builds only: children started, and those that reported the move sent (`debug_nudges`).
#[cfg(debug_assertions)]
static SPAWNED: AtomicUsize = AtomicUsize::new(0);
#[cfg(debug_assertions)]
static SENT: AtomicUsize = AtomicUsize::new(0);

/// `SendInput`, recording when input was injected (any part of it taken). Every SendInput of the
/// helper process goes through here; the child's own move does not (it is another process).
pub(crate) unsafe fn send_input(inputs: &[INPUT], size: i32) -> u32 {
    let taken = SendInput(inputs, size);
    if taken > 0 {
        INJECTED.fetch_max(idle::now_ms(), Ordering::SeqCst);
    }
    taken
}

/// A relative mouse move by zero: moves no cursor and presses nothing. The child's only input, and
/// the one a refused restore sends (`restore::give_back`).
pub(crate) fn zero_move() -> INPUT {
    INPUT { r#type: INPUT_MOUSE, Anonymous: INPUT_0 { mi: MOUSEINPUT { dx: 0, dy: 0, mouseData: 0, dwFlags: MOUSEEVENTF_MOVE, time: 0, dwExtraInfo: 0 } } }
}

/// Whether a background action needs the child's move first, from when (on one clock, 0: never)
/// the helper last injected input, the user last gave physical input, and a child last moved: only
/// when the helper injected and neither came after it. A tie counts as the helper's being newest,
/// so a doubtful case costs a child rather than the target taking the foreground.
pub(crate) fn wanted(injected: u64, physical: u64, nudged: u64) -> bool {
    injected != 0 && physical <= injected && nudged <= injected
}

/// Ticket 163: called by a background action before its idle wait. Spawns the child when
/// [`wanted`] and the user has not stopped input; a child that cannot start, fails or outlasts
/// [`CHILD_WAIT`] is logged and the action goes on as it would have without it.
pub(crate) fn before_background_action() {
    if !wanted(INJECTED.load(Ordering::SeqCst), idle::last_physical_input(), NUDGED.load(Ordering::SeqCst)) || crate::esc::stopped() {
        return;
    }
    #[cfg(debug_assertions)]
    SPAWNED.fetch_add(1, Ordering::SeqCst);
    match nudge_and_record(spawn_child, CHILD_WAIT, idle::now_ms, &NUDGED) {
        Outcome::Sent => {
            #[cfg(debug_assertions)]
            SENT.fetch_add(1, Ordering::SeqCst);
        }
        Outcome::NotStarted(error) => eprintln!("background nudge: the child did not start ({error})"),
        Outcome::Failed(code) => eprintln!("background nudge: the child did not send its move (exit code {code:?})"),
        Outcome::TimedOut => eprintln!("background nudge: the child did not finish within {} ms and was ended", CHILD_WAIT.as_millis()),
    }
}

/// How the child went.
#[derive(Debug, PartialEq)]
enum Outcome {
    /// It exited 0: its move was taken.
    Sent,
    NotStarted(String),
    /// It exited otherwise (`None`: its exit could not be read).
    Failed(Option<i32>),
    /// It was still running at the limit and was killed.
    TimedOut,
}

fn spawn_child() -> io::Result<Child> {
    // No console (a console child of a helper without one would open a window), and the helper's
    // protocol pipes are not the child's stdio (its stdout is the protocol). The child may still
    // inherit those pipe handles, since the helper got them inheritable from Node; it holds them
    // for at most `CHILD_WAIT` and never uses them (ticket 166).
    Command::new(std::env::current_exe()?).arg(CHILD_FLAG).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).creation_flags(CREATE_NO_WINDOW.0).spawn()
}

/// Ticket 165: starts the child (`nudge_with`) and, when its move was sent, records in `nudged` the
/// time read before it was started, not when it exited: input the helper injects while the child
/// runs (a later restore's zero move) then stays newer than the nudge, and the next action nudges.
fn nudge_and_record(spawn: impl FnOnce() -> io::Result<Child>, limit: Duration, now: impl Fn() -> u64, nudged: &AtomicU64) -> Outcome {
    let started = now();
    let outcome = nudge_with(spawn, limit);
    if outcome == Outcome::Sent {
        nudged.fetch_max(started, Ordering::SeqCst);
    }
    outcome
}

/// Starts a child with `spawn` and waits for it (`wait_bounded`).
fn nudge_with(spawn: impl FnOnce() -> io::Result<Child>, limit: Duration) -> Outcome {
    match spawn() {
        Ok(mut child) => wait_bounded(&mut child, limit),
        Err(error) => Outcome::NotStarted(error.to_string()),
    }
}

/// Waits at most `limit` for `child` to exit; one still running is killed (not waited for again),
/// so no child outlives the action that started it by more than its termination.
fn wait_bounded(child: &mut Child, limit: Duration) -> Outcome {
    let waited = unsafe { WaitForSingleObject(HANDLE(child.as_raw_handle()), limit.as_millis().min(u128::from(u32::MAX - 1)) as u32) };
    if waited != WAIT_OBJECT_0 {
        let _ = child.kill();
        return Outcome::TimedOut;
    }
    match child.try_wait() {
        Ok(Some(status)) if status.success() => Outcome::Sent,
        Ok(Some(status)) => Outcome::Failed(status.code()),
        _ => Outcome::Failed(None),
    }
}

/// The child (`deskpass-helper --zero-move`): sends one zero move and answers, as its exit code,
/// whether it was taken (0) or not (1). Nothing else is done or sent.
pub fn child_main() -> i32 {
    let taken = unsafe { SendInput(&[zero_move()], std::mem::size_of::<INPUT>() as i32) };
    if taken == 1 { 0 } else { 1 }
}

/// Test builds only: how many children were started and how many sent their move.
#[cfg(debug_assertions)]
pub fn debug_nudges() -> serde_json::Value {
    serde_json::json!({ "spawned": SPAWNED.load(Ordering::SeqCst), "sent": SENT.load(Ordering::SeqCst) })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;

    #[test]
    fn nothing_injected_means_no_nudge() {
        assert!(!wanted(0, 0, 0));
        assert!(!wanted(0, 500, 0));
        assert!(!wanted(0, 0, 500));
    }

    #[test]
    fn the_helpers_input_newest_means_a_nudge() {
        assert!(wanted(100, 0, 0));
        assert!(wanted(100, 99, 0));
        assert!(wanted(100, 99, 50));
    }

    #[test]
    fn physical_input_after_the_helpers_means_no_nudge() {
        assert!(!wanted(100, 101, 0));
        assert!(!wanted(100, 5_000, 0));
    }

    #[test]
    fn a_child_move_after_the_helpers_input_means_no_nudge_until_the_helper_injects_again() {
        assert!(!wanted(100, 0, 101));
        assert!(wanted(102, 0, 101));
    }

    #[test]
    fn a_tie_counts_as_the_helpers_input_being_newest() {
        assert!(wanted(100, 100, 0));
        assert!(wanted(100, 0, 100));
    }

    #[test]
    fn a_child_that_cannot_start_is_not_started_at_once() {
        let started = Instant::now();
        let outcome = nudge_with(|| Err(io::Error::other("no such file")), Duration::from_secs(5));
        assert_eq!(outcome, Outcome::NotStarted("no such file".to_string()));
        assert!(started.elapsed() < Duration::from_millis(100));
    }

    #[test]
    fn a_child_that_exits_with_an_error_failed() {
        let outcome = nudge_with(|| Command::new("cmd").args(["/c", "exit 3"]).stdout(Stdio::null()).spawn(), Duration::from_secs(5));
        assert_eq!(outcome, Outcome::Failed(Some(3)));
    }

    #[test]
    fn a_child_that_exits_0_sent() {
        let outcome = nudge_with(|| Command::new("cmd").args(["/c", "exit 0"]).stdout(Stdio::null()).spawn(), Duration::from_secs(5));
        assert_eq!(outcome, Outcome::Sent);
    }

    /// Ticket 165: input the helper injects while the child runs (a later restore's zero move) is
    /// newer than the nudge, so the next background action nudges again.
    #[test]
    fn input_injected_while_the_child_runs_still_wants_the_next_nudge() {
        let clock = AtomicU64::new(100);
        let now = || clock.fetch_add(100, Ordering::SeqCst);
        let injected = AtomicU64::new(0);
        let nudged = AtomicU64::new(0);
        let outcome = nudge_and_record(
            || {
                injected.store(now(), Ordering::SeqCst);
                Command::new("cmd").args(["/c", "exit 0"]).stdout(Stdio::null()).spawn()
            },
            Duration::from_secs(5),
            now,
            &nudged,
        );
        assert_eq!(outcome, Outcome::Sent);
        let (injected, nudged) = (injected.load(Ordering::SeqCst), nudged.load(Ordering::SeqCst));
        assert!(wanted(injected, 0, nudged), "a nudge stamped at {nudged} hides the input injected at {injected}");
    }

    #[test]
    fn a_failed_child_records_no_nudge() {
        let nudged = AtomicU64::new(0);
        let outcome = nudge_and_record(|| Command::new("cmd").args(["/c", "exit 3"]).stdout(Stdio::null()).spawn(), Duration::from_secs(5), || 100, &nudged);
        assert_eq!(outcome, Outcome::Failed(Some(3)));
        assert_eq!(nudged.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn a_slow_child_is_given_up_on_at_the_limit_and_killed() {
        // `ping -n 6` runs about 5 s.
        let mut child = Command::new("ping").args(["-n", "6", "127.0.0.1"]).stdout(Stdio::null()).spawn().expect("ping");
        let started = Instant::now();
        assert_eq!(wait_bounded(&mut child, Duration::from_millis(100)), Outcome::TimedOut);
        assert!(started.elapsed() < Duration::from_millis(1_000), "the wait took {:?}", started.elapsed());
        let ended = Instant::now();
        let _ = child.wait();
        assert!(ended.elapsed() < Duration::from_millis(2_000), "the child was not killed: it ran on for {:?}", ended.elapsed());
    }

    #[test]
    fn the_childs_move_moves_nothing_and_presses_nothing() {
        let input = zero_move();
        assert_eq!(input.r#type, INPUT_MOUSE);
        let mouse = unsafe { input.Anonymous.mi };
        assert_eq!((mouse.dx, mouse.dy, mouse.mouseData, mouse.dwFlags), (0, 0, 0, MOUSEEVENTF_MOVE));
    }

    /// Every SendInput of the helper process is recorded: none is called directly but here.
    #[test]
    fn every_send_input_of_the_helper_goes_through_send_input() {
        // Ticket 166: every module of the helper binary is read from `src/` when the test runs, so a
        // new one is scanned without being listed. `nudge.rs` is the one place that calls it, and
        // `src/bin/` holds other executables (not the helper process).
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut scanned = Vec::new();
        for entry in std::fs::read_dir(&dir).expect("read helper/src") {
            let path = entry.expect("helper/src entry").path();
            let name = path.file_name().and_then(|name| name.to_str()).unwrap_or_default().to_string();
            if !path.is_file() || !name.ends_with(".rs") || name == "nudge.rs" {
                continue;
            }
            let source = std::fs::read_to_string(&path).expect("read a helper module");
            assert!(!source.contains("SendInput("), "{name} calls SendInput directly; use nudge::send_input");
            scanned.push(name);
        }
        for known in ["input.rs", "restore.rs", "main.rs", "uia.rs"] {
            assert!(scanned.iter().any(|name| name == known), "{known} was not scanned: {scanned:?}");
        }
    }
}
