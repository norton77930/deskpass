//! Set-value-trust ticket 08: `set_value` on an item of the shell's item view, the file list File
//! Explorer shows (`UIItem` in `UIItemsView`). The view applies a value written to one of its items
//! to the selection, with the item added to it: with other items selected it renamed those, not the
//! item, and as a renamed item stays selected, a run of renames went wrong from the third. The
//! helper now makes the item the only selected one first. These tests use the same view in the
//! fixture's real Open dialog (`--open-dialog`, several items selectable at once) over a folder of
//! their own, and check the names on disk.

use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::{self, Receiver};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use windows::Win32::Foundation::HWND;
use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED};
use windows::Win32::System::StationsAndDesktops::{CloseDesktop, OpenInputDesktop, DESKTOP_READOBJECTS};
use windows::Win32::UI::Accessibility::{
    CUIAutomation, IUIAutomation, IUIAutomationElement, IUIAutomationScrollItemPattern, IUIAutomationScrollPattern, IUIAutomationSelectionItemPattern, TreeScope_Descendants,
    UIA_ListControlTypeId, UIA_ListItemControlTypeId, UIA_ScrollItemPatternId, UIA_ScrollPatternId, UIA_ScrollPatternNoScroll, UIA_SelectionItemPatternId,
};

#[path = "interactive_lock.rs"]
mod interactive_lock;

/// Two items are selected (set up through UI Automation, not the helper); a background set_value on
/// a third renames that one on disk, leaves the two selected ones as they were, and reads back as sent.
#[test]
fn with_two_other_items_selected_set_value_renames_only_its_item() {
    if !interactive_desktop() {
        eprintln!("SKIP interactive: no desktop");
        return;
    }
    let _interactive = interactive_lock::acquire();
    let names = numbered("item", 5);
    let mut dialog = OpenDialog::open("selected", &names);
    dialog.selection.select(&names[0]);
    dialog.selection.add_to_selection(&names[1]);
    assert!(dialog.selection.is_selected(&names[0]) && dialog.selection.is_selected(&names[1]), "could not select the two other items");
    assert!(!dialog.selection.is_selected(&names[2]), "the target was selected before the set_value");

    let set = dialog.set_value(&names[2], "renamed-03");
    let mut expected = names.clone();
    expected[2] = "renamed-03".to_string();
    dialog.assert_folder_holds(&expected, &set);
    assert_eq!(set["ok"], true, "{set}");
    assert_eq!(set["result"]["read_back"], "renamed-03", "{set}");
    assert_eq!(set["result"]["read_back_matches"], true, "{set}");
    // The helper made the target the only selected item before it wrote, so the two others are no
    // longer selected. The dialog's view drops the selection after a rename (measured: nothing is
    // selected afterwards), where File Explorer's keeps the renamed item selected.
    let selected = dialog.selection.selected();
    assert!(selected.iter().all(|name| name == "renamed-03"), "selected after the set_value: {selected:?}; listed: {:?}", dialog.selection.listed());
}

/// Ten background set_values, one per item, with no select in between: each renames its own item.
/// Before the fix the third renamed the first two again (`name (1)`, `name (2)`) and not itself.
#[test]
fn ten_items_set_one_after_another_are_each_renamed() {
    if !interactive_desktop() {
        eprintln!("SKIP interactive: no desktop");
        return;
    }
    let _interactive = interactive_lock::acquire();
    let names = numbered("item", 10);
    let renamed = numbered("done", 10);
    let mut dialog = OpenDialog::open("run", &names);
    for (name, new_name) in names.iter().zip(&renamed) {
        let set = dialog.set_value(name, new_name);
        assert_eq!(set["ok"], true, "set_value on {name}: {set}; folder holds {:?}", dialog.on_disk());
        assert_eq!(set["result"]["read_back_matches"], true, "set_value on {name}: {set}; folder holds {:?}", dialog.on_disk());
    }
    dialog.assert_folder_holds(&renamed, &json!("after the tenth set_value"));
}

/// `prefix-01` … `prefix-<count>`, files without an extension, so the view shows their full names.
fn numbered(prefix: &str, count: usize) -> Vec<String> {
    (1..=count).map(|at| format!("{prefix}-{at:02}")).collect()
}

/// The fixture's Open dialog (`--open-dialog`) on a folder of its own holding `names`, a helper,
/// and another fixture window as the user's window, in front: the dialog is never in front.
struct OpenDialog {
    // Dropped in this order: the helper and the fixtures before their folder.
    helper: Helper,
    selection: Selection,
    _fixture: KillOnDrop,
    _user: KillOnDrop,
    folder: TempDir,
    window_id: String,
}

impl OpenDialog {
    fn open(name: &str, names: &[String]) -> Self {
        let folder = TempDir::new(name);
        for name in names {
            std::fs::write(folder.0.join(name), name).expect("item file");
        }
        let fixture = KillOnDrop(Command::new(env!("CARGO_BIN_EXE_fixture-window")).arg("--open-dialog").arg(&folder.0).spawn().expect("fixture"));
        let mut helper = Helper::spawn();
        let window_id = wait_for_window(&mut helper, |title| title == "CUMCP_OPEN");
        let selection = Selection::of(&window_id, names);
        let user = KillOnDrop(Command::new(env!("CARGO_BIN_EXE_fixture-window")).spawn().expect("user window"));
        let user_id = wait_for_window(&mut helper, |title| title.starts_with("CUMCP_FIXTURE"));
        let activated = helper.request("activate_window", json!({ "window_id": user_id }));
        assert_eq!(activated["ok"], true, "could not bring the user's window to the front: {activated}");
        Self { helper, selection, _fixture: fixture, _user: user, folder, window_id }
    }

    /// A background set_value of `value` on the list item named `name`, found in a tree read now
    /// (an earlier rename re-sorts the list); the helper's answer.
    fn set_value(&mut self, name: &str, value: &str) -> Value {
        self.selection.scroll_into_view(name);
        let read = self.helper.request("get_ui_tree", json!({ "window_id": self.window_id }));
        assert_eq!(read["ok"], true, "{read}");
        let tree = &read["result"];
        let elements = tree["elements"].as_array().expect("elements");
        let Some(item) = elements.iter().find(|element| element["role"] == "list item" && element["name"] == name) else {
            panic!("{name} is not in the dialog's list before its own set_value (renamed by an earlier one?); folder holds {:?}", self.on_disk());
        };
        self.helper.request(
            "set_value",
            json!({ "window_id": self.window_id, "tree_id": tree["tree_id"], "index": item["index"], "value": value, "delivery_mode": "background" }),
        )
    }

    /// The names in the folder, sorted.
    fn on_disk(&self) -> Vec<String> {
        let mut names: Vec<String> = std::fs::read_dir(&self.folder.0).expect("folder").map(|entry| entry.expect("entry").file_name().to_string_lossy().into_owned()).collect();
        names.sort();
        names
    }

    /// The folder holds `expected` and nothing else, within a few seconds (the view renames on disk
    /// after the call that sent the value may have returned).
    fn assert_folder_holds(&self, expected: &[String], answer: &Value) {
        let mut expected = expected.to_vec();
        expected.sort();
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            let now = self.on_disk();
            if now == expected {
                return;
            }
            assert!(Instant::now() < deadline, "the folder holds {now:?}, not {expected:?}; the helper answered {answer}");
            std::thread::sleep(Duration::from_millis(100));
        }
    }
}

/// The dialog's list items as UI Automation gives them to this test, to set up a selection the
/// helper did not make and to check it.
struct Selection {
    automation: IUIAutomation,
    root: IUIAutomationElement,
}

impl Selection {
    /// Waits until the dialog lists the first of `names`. The view only has elements for the rows
    /// it shows (nine of ten in the dialog at its own size), so the rest are found by scrolling.
    fn of(window_id: &str, names: &[String]) -> Self {
        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
            let automation: IUIAutomation = CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER).expect("UI Automation");
            let window = HWND(window_id.parse::<isize>().expect("window id") as *mut core::ffi::c_void);
            let root = automation.ElementFromHandle(window).expect("the dialog as an element");
            let selection = Self { automation, root };
            let deadline = Instant::now() + Duration::from_secs(10);
            while selection.find(&names[0]).is_none() {
                assert!(Instant::now() < deadline, "the dialog does not list {}", names[0]);
                std::thread::sleep(Duration::from_millis(100));
            }
            selection
        }
    }

    fn find(&self, name: &str) -> Option<IUIAutomationElement> {
        unsafe {
            let found = self.root.FindAll(TreeScope_Descendants, &self.automation.CreateTrueCondition().ok()?).ok()?;
            (0..found.Length().unwrap_or(0)).filter_map(|at| found.GetElement(at).ok()).find(|element| {
                element.CurrentControlType().is_ok_and(|kind| kind == UIA_ListItemControlTypeId) && element.CurrentName().is_ok_and(|now| now == name)
            })
        }
    }

    fn pattern(&self, name: &str) -> IUIAutomationSelectionItemPattern {
        let item = self.find(name).unwrap_or_else(|| panic!("{name} is not listed"));
        unsafe { item.GetCurrentPatternAs(UIA_SelectionItemPatternId) }.unwrap_or_else(|error| panic!("{name} cannot be selected: {error}"))
    }

    fn select(&self, name: &str) {
        unsafe { self.pattern(name).Select() }.unwrap_or_else(|error| panic!("could not select {name}: {error}"));
    }

    fn add_to_selection(&self, name: &str) {
        unsafe { self.pattern(name).AddToSelection() }.unwrap_or_else(|error| panic!("could not add {name} to the selection: {error}"));
    }

    fn is_selected(&self, name: &str) -> bool {
        unsafe { self.pattern(name).CurrentIsSelected() }.is_ok_and(|selected| selected.as_bool())
    }

    /// The names of the list items the dialog has elements for, in its order.
    fn listed(&self) -> Vec<String> {
        unsafe {
            let Some(found) = self.automation.CreateTrueCondition().ok().and_then(|all| self.root.FindAll(TreeScope_Descendants, &all).ok()) else { return Vec::new() };
            (0..found.Length().unwrap_or(0))
                .filter_map(|at| found.GetElement(at).ok())
                .filter(|element| element.CurrentControlType().is_ok_and(|kind| kind == UIA_ListItemControlTypeId))
                .filter_map(|element| element.CurrentName().ok().map(|name| name.to_string()))
                .collect()
        }
    }

    /// The names of the selected ones among them.
    fn selected(&self) -> Vec<String> {
        self.listed().into_iter().filter(|name| self.is_selected(name)).collect()
    }

    /// So that the item is in the helper's tree however many rows the dialog shows; the selection
    /// is not changed.
    fn scroll_into_view(&self, name: &str) {
        let Some(item) = self.find(name).or_else(|| self.scrolled_to(name)) else { return };
        if let Ok(pattern) = unsafe { item.GetCurrentPatternAs::<IUIAutomationScrollItemPattern>(UIA_ScrollItemPatternId) } {
            let _ = unsafe { pattern.ScrollIntoView() };
        }
    }
}

impl Selection {
    /// A row the view has no element for yet: scrolls the list to its end and waits for the item.
    fn scrolled_to(&self, name: &str) -> Option<IUIAutomationElement> {
        unsafe {
            let found = self.root.FindAll(TreeScope_Descendants, &self.automation.CreateTrueCondition().ok()?).ok()?;
            let list = (0..found.Length().unwrap_or(0)).filter_map(|at| found.GetElement(at).ok()).find(|element| element.CurrentControlType().is_ok_and(|kind| kind == UIA_ListControlTypeId))?;
            let scroll: IUIAutomationScrollPattern = list.GetCurrentPatternAs(UIA_ScrollPatternId).ok()?;
            scroll.SetScrollPercent(UIA_ScrollPatternNoScroll, 100.0).ok()?;
        }
        let deadline = Instant::now() + Duration::from_secs(3);
        loop {
            if let Some(item) = self.find(name) {
                return Some(item);
            }
            if Instant::now() >= deadline {
                return None;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
    }
}

fn wait_for_window(helper: &mut Helper, wanted: impl Fn(&str) -> bool) -> String {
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
        let path = std::env::temp_dir().join(format!("deskpass-shell-item-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&path);
        std::fs::create_dir_all(&path).expect("temp folder");
        Self(path)
    }
}
impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(Path::new(&self.0));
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
