//! Ticket 166 (N3): the wiring of ticket 163's background nudge, seen through the helper's debug-only
//! `debug_nudges` (children started, children that sent their move). `nudge::wanted` has unit
//! tests; these tests show that a background action asks it with the helper's real clocks:
//! a foreground action that injects input (a click on the test's own fixture window) makes the first
//! background action start one child and the next one none; nothing injected, physical input
//! after the injection (`debug_user_input`) and a stop mean no child. The child itself
//! (`deskpass-helper --zero-move`) exits 0, writes nothing and leaves the cursor where it was.
//!
//! The only input these tests make goes through the helper's `click` to the fixture window the test
//! started (the helper refuses it when another window covers the fixture), and the child's zero
//! move, which moves nothing.

use std::io::{BufRead, BufReader, Write};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::{self, Receiver};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use windows::Win32::Foundation::POINT;
use windows::Win32::System::StationsAndDesktops::{CloseDesktop, OpenInputDesktop, DESKTOP_READOBJECTS};
use windows::Win32::UI::WindowsAndMessaging::GetCursorPos;

#[path = "interactive_lock.rs"]
mod interactive_lock;

/// A click on the fixture (foreground, so SendInput is injected), then a background toggle: the
/// helper's input is the newest, so exactly one child is started and reports its move sent. A second
/// background toggle right after starts none: the child's move is newer than the helper's input.
#[test]
fn the_first_background_action_after_injected_input_starts_one_child_and_the_second_none() {
    let Some(mut scene) = Scene::start() else { return };
    scene.click_button();
    assert_eq!(scene.nudges(), (0, 0), "a foreground action started a child");

    let first = scene.toggle();
    assert_eq!(first["ok"], true, "{first}");
    assert_eq!(scene.nudges(), (1, 1), "the first background action after injected input did not start one child that sent its move");

    let second = scene.toggle();
    assert_eq!(second["ok"], true, "{second}");
    assert_eq!(scene.nudges(), (1, 1), "the second background action started a child although the first one's move was the newest input");
}

/// Nothing was injected since the helper started (the fixture was only read), so the helper's
/// input is not the newest: a background action starts no child.
#[test]
fn a_background_action_when_nothing_was_injected_starts_no_child() {
    let Some(mut scene) = Scene::start() else { return };
    assert_eq!(scene.nudges(), (0, 0));

    let toggled = scene.toggle();
    assert_eq!(toggled["ok"], true, "{toggled}");
    assert_eq!(scene.nudges(), (0, 0), "a child was started although the helper had injected nothing");
}

/// The helper injected input (a click), then the user gave physical input (marked with
/// `debug_user_input`, as a test's own SendInput is injected and never counts): the user's input is
/// the newest, so a background action starts no child.
#[test]
fn a_background_action_after_physical_input_that_followed_the_injection_starts_no_child() {
    let Some(mut scene) = Scene::start() else { return };
    scene.click_button();
    std::thread::sleep(Duration::from_millis(50));
    let marked = scene.helper.request("debug_user_input", json!({ "typing_ms": 0 }));
    assert_eq!(marked["ok"], true, "{marked}");

    let toggled = scene.toggle();
    assert_eq!(toggled["ok"], true, "{toggled}");
    assert_eq!(scene.nudges(), (0, 0), "a child was started although the user's physical input was newer than the helper's");
}

/// After a click, `debug_stop` (the stop of a physical Esc): a background action is refused
/// `interrupted` and starts no child, although the helper's input is the newest. After `resume` the
/// same action does start one, so the stop was the only reason there was none.
///
/// Three checks keep a stopped helper from starting a child, and this test fails only when all
/// three are gone: `dispatch` refuses input methods while stopped, `prepare_background` checks the
/// stop, and `before_background_action` checks it again. The last only covers a stop landing between
/// the second and the spawn, which a request-level test cannot time.
#[test]
fn a_stopped_helper_starts_no_child_and_starts_one_again_after_resume() {
    let Some(mut scene) = Scene::start() else { return };
    scene.click_button();
    let stopped = scene.helper.request("debug_stop", json!({}));
    assert_eq!(stopped["ok"], true, "{stopped}");

    let refused = scene.toggle();
    assert_eq!(refused["error"]["code"], "interrupted", "{refused}");
    assert_eq!(scene.nudges(), (0, 0), "a child was started after the stop");

    let resumed = scene.helper.request("resume", json!({}));
    assert_eq!(resumed["ok"], true, "{resumed}");
    let toggled = scene.toggle();
    assert_eq!(toggled["ok"], true, "{toggled}");
    assert_eq!(scene.nudges(), (1, 1), "the stop was lifted, yet the background action started no child");
}

/// The child (`deskpass-helper --zero-move`) exits 0, writes nothing to stdout or stderr, and the
/// cursor is where it was: its one move is a zero move.
#[test]
fn the_zero_move_child_exits_0_writes_nothing_and_leaves_the_cursor_where_it_was() {
    if !interactive_desktop() {
        eprintln!("SKIP interactive: no desktop");
        return;
    }
    let _interactive = interactive_lock::acquire();
    let before = cursor();
    let output = Command::new(env!("CARGO_BIN_EXE_deskpass-helper")).arg("--zero-move").stdin(Stdio::null()).output().expect("run the helper as the nudge child");
    let after = cursor();
    assert_eq!(output.status.code(), Some(0), "the child did not report its move taken: {:?}", output.status);
    assert!(output.stdout.is_empty(), "the child wrote to stdout: {:?}", String::from_utf8_lossy(&output.stdout));
    assert!(output.stderr.is_empty(), "the child wrote to stderr: {:?}", String::from_utf8_lossy(&output.stderr));
    assert_eq!((after.x, after.y), (before.x, before.y), "the child moved the cursor");
}

fn cursor() -> POINT {
    let mut point = POINT::default();
    unsafe { GetCursorPos(&mut point) }.expect("cursor position");
    point
}

/// The fixture window (with controls) the test started, and a helper that knows it. Nothing is
/// foregrounded or sent until a test asks.
struct Scene {
    helper: Helper,
    window_id: String,
    tree: Value,
    _fixture: KillOnDrop,
    _interactive: interactive_lock::InteractiveLock,
}

impl Scene {
    fn start() -> Option<Self> {
        if !interactive_desktop() {
            eprintln!("SKIP interactive: no desktop");
            return None;
        }
        let interactive = interactive_lock::acquire();
        let fixture = KillOnDrop(Command::new(env!("CARGO_BIN_EXE_fixture-window")).arg("--ui-controls").spawn().expect("fixture"));
        let mut helper = Helper::spawn();
        let window_id = wait_for_window(&mut helper, "CUMCP_FIXTURE");
        let mut scene = Scene { helper, window_id, tree: Value::Null, _fixture: fixture, _interactive: interactive };
        let read = scene.helper.request("get_ui_tree", json!({ "window_id": scene.window_id }));
        assert_eq!(read["ok"], true, "{read}");
        scene.tree = read["result"].clone();
        Some(scene)
    }

    fn index(&self, role: &str, name: &str) -> u64 {
        let elements = self.tree["elements"].as_array().expect("elements");
        let element = elements.iter().find(|element| element["role"] == role && element["name"] == name).unwrap_or_else(|| panic!("no {role} {name} in {}", self.tree));
        element["index"].as_u64().expect("index")
    }

    /// A foreground click on the fixture's button: the helper brings the fixture forward (and
    /// refuses when another window covers it), then injects the click.
    fn click_button(&mut self) {
        let index = self.index("button", "Click me");
        let clicked = self.helper.request("click", json!({ "window_id": self.window_id, "element": { "tree_id": self.tree["tree_id"], "index": index } }));
        assert_eq!(clicked["ok"], true, "the foreground click failed, so the test must fail rather than skip: {clicked}");
    }

    fn toggle(&mut self) -> Value {
        let index = self.index("check box", "Remember me");
        self.helper.request("element_action", json!({ "window_id": self.window_id, "tree_id": self.tree["tree_id"], "index": index, "action": "toggle", "delivery_mode": "background" }))
    }

    /// `(spawned, sent)` of `debug_nudges`.
    fn nudges(&mut self) -> (u64, u64) {
        let nudges = self.helper.request("debug_nudges", json!({}));
        assert_eq!(nudges["ok"], true, "{nudges}");
        (nudges["result"]["spawned"].as_u64().expect("spawned"), nudges["result"]["sent"].as_u64().expect("sent"))
    }
}

fn wait_for_window(helper: &mut Helper, title_prefix: &str) -> String {
    let deadline = Instant::now() + Duration::from_secs(5);
    while Instant::now() < deadline {
        let listed = helper.request("list_windows", json!({}));
        let found = listed["result"]["windows"].as_array().and_then(|windows| {
            windows.iter().find_map(|window| window["title"].as_str().filter(|title| title.starts_with(title_prefix)).map(|_| window["window_id"].as_str().unwrap_or("").to_string()))
        });
        if let Some(found) = found {
            return found;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    panic!("{title_prefix} was not listed");
}

fn interactive_desktop() -> bool {
    unsafe {
        let Ok(desktop) = OpenInputDesktop(Default::default(), false, DESKTOP_READOBJECTS) else {
            return false;
        };
        let _ = CloseDesktop(desktop);
        true
    }
}

struct KillOnDrop(Child);
impl Drop for KillOnDrop {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

struct Helper {
    child: Child,
    incoming: Receiver<Value>,
    next_id: u64,
}

impl Helper {
    fn spawn() -> Self {
        let mut child = Command::new(env!("CARGO_BIN_EXE_deskpass-helper"))
            .args(["--server-pid", &std::process::id().to_string()])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .spawn()
            .expect("helper");
        let stdout = child.stdout.take().expect("stdout");
        let (sender, incoming) = mpsc::channel();
        std::thread::spawn(move || {
            for line in BufReader::new(stdout).lines() {
                let Ok(line) = line else { break };
                let value: Value = serde_json::from_str(&line).unwrap_or_else(|_| json!({ "raw": line }));
                if sender.send(value).is_err() {
                    break;
                }
            }
        });
        let ready = incoming.recv_timeout(Duration::from_secs(10)).expect("ready");
        assert_eq!(ready["event"], "ready", "{ready}");
        Self { child, incoming, next_id: 1 }
    }

    fn request(&mut self, method: &str, params: Value) -> Value {
        let id = self.next_id;
        self.next_id += 1;
        let mut stdin = self.child.stdin.as_ref().expect("stdin");
        writeln!(stdin, "{}", json!({ "id": id, "method": method, "params": params })).unwrap();
        stdin.flush().unwrap();
        loop {
            let value = self.incoming.recv_timeout(Duration::from_secs(15)).expect("response");
            if value.get("event").is_some() || value["id"].as_u64() != Some(id) {
                continue;
            }
            return value;
        }
    }
}

impl Drop for Helper {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}
