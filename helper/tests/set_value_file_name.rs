//! Set-value-trust ticket 05: `set_value` on the file name box of a real common Save dialog (the
//! fixture's `--save-dialog`, IFileSaveDialog) prefilled with an existing file, as Notepad's Save As
//! is. Such a dialog ignores a value only set through UI Automation and saves the prefilled name in
//! the folder it last remembered. It must use the value written: after the Save button is invoked
//! the file is at the path sent, nowhere else, and the prefilled file is untouched.

use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::{self, Receiver};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use windows::Win32::System::StationsAndDesktops::{CloseDesktop, OpenInputDesktop, DESKTOP_READOBJECTS};
use windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow;

#[path = "interactive_lock.rs"]
mod interactive_lock;

const PREFILLED: &str = "prefilled.txt";
const ORIGINAL: &str = "the original prefilled file";
/// The fixture's `SAVED_BY_FIXTURE`.
const SAVED: &str = "saved by the fixture";

/// The dialog starts in `start` with `prefilled.txt` (which exists there) as its item to save. A
/// background set_value puts a full path in another folder into the box and the Save button is
/// invoked: the fixture writes to that path, and `start` holds only the untouched prefilled file.
#[test]
fn a_full_path_set_into_a_prefilled_save_dialog_is_where_the_file_is_saved() {
    if !interactive_desktop() {
        eprintln!("SKIP interactive: no desktop");
        return;
    }
    let _interactive = interactive_lock::acquire();
    let mut dialog = SaveDialog::open("saved", false);
    let target = dialog.root.0.join("target");
    std::fs::create_dir_all(&target).expect("target folder");
    let chosen = target.join("new-name.txt");
    dialog.set_name(chosen.to_str().expect("path text"));
    // Set-value-trust ticket 07: Save goes in the background too. UI Automation's Invoke of this
    // button fronts the dialog first and the foreground restore took it back before the click
    // acted, so the dialog stayed open; the button now gets the click as a window message, and the
    // foreground is never touched. The dialog closing is reported as the target closed
    // (`foreground_changed.target_closed`), with the user's window still in front.
    dialog.assert_user_in_front();
    let invoked = dialog.invoke_save();
    assert_eq!(invoked["ok"], true, "{invoked}");
    dialog.assert_user_in_front();

    let deadline = Instant::now() + Duration::from_secs(10);
    while dialog.fixture.0.try_wait().expect("fixture state").is_none() {
        assert!(Instant::now() < deadline, "the dialog did not close after Save");
        std::thread::sleep(Duration::from_millis(50));
    }
    // The fixture does not write outside `root`; it records where the dialog would have saved.
    let outside = std::fs::read_to_string(dialog.root.0.join("outside.txt")).ok();
    assert_eq!(outside, None, "the dialog chose a path outside the test's folder, not the one sent");
    let start = dialog.start();
    let in_start: Vec<String> = std::fs::read_dir(&start).expect("start folder").map(|entry| entry.expect("entry").file_name().to_string_lossy().into_owned()).collect();
    let prefilled = std::fs::read_to_string(start.join(PREFILLED)).unwrap_or_default();
    assert_eq!(prefilled, ORIGINAL, "the dialog saved over the prefilled file; start folder holds {in_start:?}");
    assert_eq!(in_start, vec![PREFILLED.to_string()], "the dialog saved into its starting folder");
    assert_eq!(std::fs::read_to_string(&chosen).ok().as_deref(), Some(SAVED), "nothing was saved at the path sent");
    assert_foreground_untouched(&invoked["result"], &dialog.user_id);
}

/// Set-value-trust ticket 07: a background click that opens a modal dialog is not held until that
/// dialog closes. The dialog keeps its overwrite prompt and the box names the existing file, so Save
/// opens the prompt: the invoke answers ok, the prompt is open (a window the fixture's Save dialog
/// owns is listed) and nothing is saved. The prompt may take the foreground when it opens; the helper
/// gives it back as for any app that does (`foreground_restored`, ADR 0002), so the answer's
/// foreground fields are not checked here.
#[test]
fn a_background_click_that_opens_a_modal_prompt_is_answered_while_the_prompt_is_open() {
    if !interactive_desktop() {
        eprintln!("SKIP interactive: no desktop");
        return;
    }
    let _interactive = interactive_lock::acquire();
    let mut dialog = SaveDialog::open("prompt", true);
    let existing = dialog.start().join(PREFILLED);
    dialog.set_name(existing.to_str().expect("path text"));
    let invoked = dialog.invoke_save();
    assert_eq!(invoked["ok"], true, "{invoked}");
    // The click did something: the overwrite prompt is a window owned by the Save dialog.
    let prompt = dialog.owned_window();
    assert!(prompt.is_some(), "no window owned by the Save dialog is open: the click did not open the overwrite prompt");
    assert!(dialog.fixture.0.try_wait().expect("fixture state").is_none(), "the dialog closed without asking");
    assert_eq!(std::fs::read_to_string(existing).unwrap_or_default(), ORIGINAL, "the existing file was overwritten");
}

/// The fixture's Save dialog (`--save-dialog`), opened in `<root>/start` with `prefilled.txt`, a
/// helper with the dialog's tree read, and another fixture window as the user's window, in front:
/// the dialog is never the window in front.
struct SaveDialog {
    // Dropped in this order: the helper and the fixtures before their folder.
    helper: Helper,
    fixture: KillOnDrop,
    _user: KillOnDrop,
    root: TempDir,
    window_id: String,
    user_id: String,
    tree: Value,
}

impl SaveDialog {
    fn open(name: &str, overwrite_prompt: bool) -> Self {
        let root = TempDir::new(name);
        let start = root.0.join("start");
        std::fs::create_dir_all(&start).expect("start folder");
        std::fs::write(start.join(PREFILLED), ORIGINAL).expect("prefilled file");
        let mut command = Command::new(env!("CARGO_BIN_EXE_fixture-window"));
        command.arg("--save-dialog").arg(&start).arg(PREFILLED);
        if overwrite_prompt {
            command.arg("--overwrite-prompt");
        }
        let fixture = KillOnDrop(command.spawn().expect("fixture"));
        let mut helper = Helper::spawn();
        let window_id = wait_for_window(&mut helper, "CUMCP_SAVE");
        let tree = read_tree(&mut helper, &window_id);
        let user = KillOnDrop(Command::new(env!("CARGO_BIN_EXE_fixture-window")).spawn().expect("user window"));
        let user_id = wait_for_window_titled(&mut helper, |title| title.starts_with("CUMCP_FIXTURE"));
        let activated = helper.request("activate_window", json!({ "window_id": user_id }));
        assert_eq!(activated["ok"], true, "could not bring the user's window to the front: {activated}");
        let dialog = Self { helper, fixture, _user: user, root, window_id, user_id, tree };
        dialog.assert_user_in_front();
        dialog
    }

    fn assert_user_in_front(&self) {
        let in_front = (unsafe { GetForegroundWindow() }.0 as isize).to_string();
        assert_eq!(in_front, self.user_id, "the user's window is not in front");
    }

    fn start(&self) -> PathBuf {
        self.root.0.join("start")
    }

    /// A background set_value of `sent` into the file name box, read back as sent.
    fn set_name(&mut self, sent: &str) {
        // The file name box: an edit in a combo box, both named after the box's label. The folder
        // view also shows an edit holding the prefilled name (the file's name column), which is not it.
        let name_box = index_of(&self.tree, |element| element["role"] == "edit" && element["name"] == "CUMCP name:" && element["value"] == PREFILLED);
        let set = self.helper.request(
            "set_value",
            json!({ "window_id": self.window_id, "tree_id": self.tree["tree_id"], "index": name_box, "value": sent, "delivery_mode": "background" }),
        );
        assert_eq!(set["ok"], true, "{set}");
        assert_eq!(set["result"]["read_back"], sent, "{set}");
        assert_eq!(set["result"]["read_back_matches"], true, "{set}");
        assert!(set["result"].get("foreground_changed").is_none(), "{set}");
    }

    /// The window of the fixture's process owned by the Save dialog (the overwrite prompt), when one
    /// is listed within a few seconds.
    fn owned_window(&mut self) -> Option<String> {
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            let listed = self.helper.request("list_windows", json!({}));
            let found = listed["result"]["windows"].as_array().and_then(|windows| {
                windows.iter().find(|window| window["owner_window_id"].as_str() == Some(self.window_id.as_str())).map(|window| window["window_id"].as_str().unwrap_or("").to_string())
            });
            if found.is_some() || Instant::now() >= deadline {
                return found;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
    }

    /// A background invoke of the Save button; the helper's answer.
    fn invoke_save(&mut self) -> Value {
        let save = index_of(&self.tree, |element| element["role"] == "button" && element["name"].as_str().is_some_and(|name| name.contains("CUMCP Save")));
        self.helper.request(
            "element_action",
            json!({ "window_id": self.window_id, "tree_id": self.tree["tree_id"], "index": save, "action": "invoke", "delivery_mode": "background" }),
        )
    }
}

/// A background action's `result` from an action that never moved the foreground: nothing was
/// given back (`foreground_restored`, `restore_failed`), and `foreground_changed`, when there, only
/// says the target closed while `in_front` (the window in front before) still is.
fn assert_foreground_untouched(result: &Value, in_front: &str) {
    assert!(result.get("foreground_restored").is_none(), "{result}");
    assert!(result.get("restore_failed").is_none(), "{result}");
    if let Some(changed) = result.get("foreground_changed") {
        assert_eq!(changed["target_closed"], true, "{result}");
        let foreground = &changed["foreground"];
        assert_eq!(foreground["window_id"], in_front, "another window took the foreground: {result}");
    }
}

fn read_tree(helper: &mut Helper, window_id: &str) -> Value {
    let read = helper.request("get_ui_tree", json!({ "window_id": window_id }));
    assert_eq!(read["ok"], true, "{read}");
    read["result"].clone()
}

fn index_of(tree: &Value, matches: impl Fn(&Value) -> bool) -> u64 {
    let elements = tree["elements"].as_array().expect("elements");
    let element = elements.iter().find(|element| matches(element)).unwrap_or_else(|| panic!("no such element in {tree}"));
    element["index"].as_u64().unwrap_or_else(|| panic!("not numbered: {element}"))
}

fn wait_for_window(helper: &mut Helper, title: &str) -> String {
    wait_for_window_titled(helper, |listed| listed == title)
}

fn wait_for_window_titled(helper: &mut Helper, wanted: impl Fn(&str) -> bool) -> String {
    let deadline = Instant::now() + Duration::from_secs(10);
    while Instant::now() < deadline {
        let listed = helper.request("list_windows", json!({}));
        let found = listed["result"]["windows"].as_array().and_then(|windows| {
            windows.iter().find(|window| wanted(window["title"].as_str().unwrap_or(""))).map(|window| window["window_id"].as_str().unwrap_or("").to_string())
        });
        if let Some(found) = found {
            return found;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    panic!("the window was not listed");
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

/// A folder of its own under the temp folder, removed with everything in it when dropped.
struct TempDir(PathBuf);
impl TempDir {
    fn new(name: &str) -> Self {
        let path = std::env::temp_dir().join(format!("deskpass-file-name-box-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&path);
        std::fs::create_dir_all(&path).expect("temp folder");
        Self(path)
    }
}
impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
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
            .stderr(Stdio::null())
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
