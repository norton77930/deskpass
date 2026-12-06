//! Set-value-trust ticket 09 on a real File Explorer window: a background `set_value` that renames
//! an item of its file list, where the new name makes Explorer open its own dialog (a name that
//! already exists: "Rename File"; a changed extension: "Rename") and wait there for an answer. The
//! helper must answer `input_failed` with the input sent and name that dialog in `data.dialog` (its
//! window id, title and buttons, read with Win32), and the files must be as they were. A plain
//! rename carries no `dialog` and renames the file. The test talks to the helper process directly,
//! as the other files in this folder do; there is no MCP server and so no approval question.
//!
//! Unlike the fixture-window tests this one targets a real Explorer window, opened by the test on a
//! folder of its own (`deskpass-t09-<pid>` under the temp folder) and closed by it with WM_CLOSE;
//! explorer.exe, the user's shell, and every other window are left alone. The dialogs are answered
//! "No" through the helper's own foreground `click`, the way the product tells the model to
//! answer one. The titles and button texts are localized (zh-TW here), so they are only checked to
//! be there, not for their wording.
//!
//! Ignored by default, because it is the one test whose real input goes to a window that is not a
//! `CUMCP_` fixture: run it by name with
//! `cargo test --test set_value_explorer_dialog -- --ignored --nocapture`.

use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::{self, Receiver};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use windows::core::{BOOL, PCWSTR};
use windows::Win32::Foundation::{HWND, LPARAM, RECT, WPARAM};
use windows::Win32::Storage::FileSystem::GetLongPathNameW;
use windows::Win32::System::StationsAndDesktops::{CloseDesktop, OpenInputDesktop, DESKTOP_READOBJECTS};
use windows::Win32::UI::HiDpi::{SetProcessDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2};
use windows::Win32::UI::WindowsAndMessaging::{
    EnumChildWindows, EnumWindows, GetClassNameW, GetWindow, GetWindowRect, GetWindowTextW, IsWindow, IsWindowVisible, PostMessageW, SetWindowPos, BM_CLICK, GW_OWNER,
    SWP_NOACTIVATE, SWP_NOZORDER, WM_CLOSE, WM_COMMAND,
};

#[path = "interactive_lock.rs"]
mod interactive_lock;

/// The three renames, in one Explorer window reused one after the other (a window takes seconds to
/// open, and the helper's answer to each is what is checked, not how Explorer starts).
#[test]
#[ignore = "opens a real File Explorer window; run by name with -- --ignored"]
fn a_rename_that_opens_explorers_dialog_names_it_and_a_plain_one_does_not() {
    if !interactive_desktop() {
        eprintln!("SKIP interactive: no desktop");
        return;
    }
    // The test process reads window rectangles for the click: in physical pixels, as the helper does.
    unsafe {
        let _ = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    }
    let _interactive = interactive_lock::acquire();
    let mut session = Session::open();

    // 1. A plain rename: it succeeds, carries no dialog and leaves none open; the time it took is
    //    printed for the record, not asserted.
    let before = session.on_disk();
    let (set, waited) = session.set_value("plain_01.txt", "plain_02.txt");
    eprintln!("CASE1 plain rename: answered in {} ms, ok={}, waited_for_idle_ms={}", waited.as_millis(), set["ok"], set["result"]["waited_for_idle_ms"]);
    assert_eq!(set["ok"], true, "{set}; folder held {before:?}, holds {:?}", session.on_disk());
    assert!(!set.to_string().contains("\"dialog\""), "a plain rename carries a dialog: {set}");
    assert!(session.owned_dialogs().is_empty(), "a dialog is open after a plain rename: {set}");
    session.assert_folder_becomes(&["dup_01.txt", "dup_02.txt", "plain_02.txt", "ext_01.log"], &set);

    // 2. A name that exists: Explorer asks whether to replace, and waits.
    session.dialog_case("CASE2 existing name", "dup_02.txt", "dup_01.txt");
    // 3. A changed extension: Explorer asks whether to change it, and waits.
    session.dialog_case("CASE3 extension change", "ext_01.log", "ext_01.txt");
}

/// Everything one run owns: the Explorer window on its folder, a helper, the folder.
struct Session {
    // Dropped in this order: the window before the folder it shows.
    explorer: ExplorerWindow,
    helper: Helper,
    folder: TempDir,
}

impl Session {
    fn open() -> Self {
        let folder = TempDir::new();
        for name in ["dup_01.txt", "dup_02.txt", "plain_01.txt", "ext_01.log"] {
            std::fs::write(folder.0.join(name), name).expect("file");
        }
        let explorer = ExplorerWindow::open(&folder.0);
        let mut helper = Helper::spawn();
        // A window the user may have in front: Explorer must be listed before it is used.
        let id = explorer.id();
        let deadline = Instant::now() + Duration::from_secs(10);
        loop {
            let info = helper.request("get_window", json!({ "window_id": id }));
            if info["ok"] == true {
                break;
            }
            assert!(Instant::now() < deadline, "the helper does not know the Explorer window: {info}");
            std::thread::sleep(Duration::from_millis(200));
        }
        Self { explorer, helper, folder }
    }

    /// A background set_value of `value` on the list item for file `file`, found in a tree read now,
    /// with the time it took; the helper's answer.
    fn set_value(&mut self, file: &str, value: &str) -> (Value, Duration) {
        let window_id = self.explorer.id();
        let (tree, index) = self.find_item(file);
        let started = Instant::now();
        let set = self.helper.request("set_value", json!({ "window_id": window_id, "tree_id": tree["tree_id"], "index": index, "value": value, "delivery_mode": "background" }));
        (set, started.elapsed())
    }

    /// The tree of the Explorer window and the index of the list item for `file`, polled for up to
    /// 15 s (a window that was just resized or that just got its folder shows its rows late).
    /// Explorer may hide file extensions, and then names its items by the stem, so an item matches
    /// by the full file name or by its stem.
    fn find_item(&mut self, file: &str) -> (Value, u64) {
        let stem = Path::new(file).file_stem().and_then(|stem| stem.to_str()).expect("stem").to_string();
        let window_id = self.explorer.id();
        let deadline = Instant::now() + Duration::from_secs(15);
        loop {
            let read = self.helper.request("get_ui_tree", json!({ "window_id": window_id }));
            if read["ok"] == true {
                let found = read["result"]["elements"].as_array().and_then(|elements| {
                    elements.iter().find(|element| element["role"] == "list item" && (element["name"] == file || element["name"] == stem.as_str())).and_then(|element| element["index"].as_u64())
                });
                if let Some(index) = found {
                    return (read["result"].clone(), index);
                }
            }
            assert!(Instant::now() < deadline, "no list item for {file} in the Explorer window; the last read: {}", summary(&read));
            std::thread::sleep(Duration::from_millis(300));
        }
    }

    /// One rename of `file` to `value` that Explorer answers with a dialog: the helper's answer names
    /// it and nothing changed on disk; then "No" is clicked in it through the helper, it goes, the
    /// folder is still as it was and the window's tree reads again.
    fn dialog_case(&mut self, label: &str, file: &str, value: &str) {
        let expected = self.on_disk();
        let (set, waited) = self.set_value(file, value);
        let dialog = self.owned_dialogs();
        eprintln!("{label}: answered in {} ms", waited.as_millis());
        eprintln!("{label}: answer {set}");
        // Whatever the assertions say, the dialog is dealt with by the drop of `explorer` at the latest.
        assert_eq!(set["ok"], false, "{label}: {set}");
        assert_eq!(set["error"]["code"], "input_failed", "{label}: {set}");
        let data = &set["error"]["data"];
        assert_eq!(data["input_sent"], true, "{label}: {set}");
        let shown = &data["dialog"];
        let shown_id = shown["window_id"].as_str().unwrap_or_else(|| panic!("{label}: the answer names no dialog: {set}")).to_string();
        assert_ne!(shown_id, self.explorer.id(), "{label}: the dialog is the Explorer window itself: {set}");
        assert!(shown["title"].as_str().is_some_and(|title| !title.is_empty()), "{label}: the dialog has no title: {set}");
        let buttons: Vec<&str> = shown["buttons"].as_array().map(|buttons| buttons.iter().filter_map(Value::as_str).collect()).unwrap_or_default();
        assert!(buttons.len() == 2 && buttons.iter().all(|text| !text.is_empty()), "{label}: expected two buttons with text: {set}");
        assert!(dialog.iter().any(|owned| owned.0 as isize == shown_id.parse::<isize>().unwrap_or(0)), "{label}: {shown_id} is not a window Explorer owns now ({dialog:?}): {set}");
        assert!(waited < Duration::from_secs(8), "{label}: answered after {waited:?}");
        assert_eq!(self.on_disk(), expected, "{label}: the folder changed while the dialog is open: {set}");

        self.answer_no(&shown_id, &buttons[1]);
        let deadline = Instant::now() + Duration::from_secs(8);
        while is_open(&shown_id) {
            assert!(Instant::now() < deadline, "{label}: the dialog is still open after No was clicked");
            std::thread::sleep(Duration::from_millis(100));
        }
        assert!(self.explorer.owned_dialogs().is_empty(), "{label}: a dialog is still open after No");
        assert_eq!(self.on_disk(), expected, "{label}: the folder changed after No");
        let window_id = self.explorer.id();
        let read = self.helper.request("get_ui_tree", json!({ "window_id": window_id }));
        assert!(read["ok"] == true && read["result"]["elements"].as_array().is_some_and(|elements| !elements.is_empty()), "{label}: the window's tree does not read after the dialog went: {}", summary(&read));
    }

    /// Clicks the second button of the dialog, "No", the way the product tells the model to: a
    /// `click` of the helper in the foreground, at the button's centre in the dialog's own pixels.
    fn answer_no(&mut self, dialog_id: &str, expected_text: &str) {
        let dialog = hwnd_of(dialog_id);
        let buttons = visible_buttons(dialog);
        assert!(buttons.len() == 2, "the dialog has {} buttons of its own to Win32, not two", buttons.len());
        assert_eq!(window_text(buttons[1]), expected_text, "the helper's second button is not the second button Win32 enumerates");
        let mut rect = RECT::default();
        unsafe { GetWindowRect(buttons[1], &mut rect) }.expect("button rect");
        let info = self.helper.request("get_window", json!({ "window_id": dialog_id }));
        assert_eq!(info["ok"], true, "the helper cannot describe the dialog: {info}");
        let x = (rect.left + rect.right) / 2 - info["result"]["x"].as_i64().expect("x") as i32;
        let y = (rect.top + rect.bottom) / 2 - info["result"]["y"].as_i64().expect("y") as i32;
        let mut clicked = self.helper.request("click", json!({ "window_id": dialog_id, "x": x, "y": y, "delivery_mode": "foreground" }));
        if clicked["error"]["code"] == "target_obscured" {
            // Seen in about one run in three: a window of the user's (not this test's to move, such
            // as the editor it runs from) is in front of the dialog, which holds the foreground all
            // the same, and the click is refused with nothing sent. What a model does with that
            // answer: activate the dialog, then click again.
            let title = clicked["error"]["data"]["title"].as_str().unwrap_or("");
            let activated = self.helper.request("activate_window", json!({ "window_id": dialog_id }));
            eprintln!("NOTE the click on No was refused as covered by \"{title}\"; activate_window answered ok={}, clicking again", activated["ok"]);
            clicked = self.helper.request("click", json!({ "window_id": dialog_id, "x": x, "y": y, "delivery_mode": "foreground" }));
        }
        assert_eq!(clicked["ok"], true, "the foreground click on No failed: {clicked}");
    }

    fn owned_dialogs(&self) -> Vec<HWND> {
        self.explorer.owned_dialogs()
    }

    /// The names in the folder, sorted.
    fn on_disk(&self) -> Vec<String> {
        let mut names: Vec<String> = std::fs::read_dir(&self.folder.0).expect("folder").map(|entry| entry.expect("entry").file_name().to_string_lossy().into_owned()).collect();
        names.sort();
        names
    }

    /// The folder holds `expected` and nothing else, within a few seconds (Explorer renames on disk
    /// after the call that sent the value may have returned).
    fn assert_folder_becomes(&self, expected: &[&str], answer: &Value) {
        let mut expected: Vec<String> = expected.iter().map(|name| name.to_string()).collect();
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

/// What a failed tree read or a tree without the item looked like, short.
fn summary(read: &Value) -> String {
    if read["ok"] != true {
        return read.to_string();
    }
    let names: Vec<String> = read["result"]["elements"]
        .as_array()
        .map(|elements| elements.iter().filter(|element| element["role"] == "list item").map(|element| element["name"].to_string()).collect())
        .unwrap_or_default();
    format!("ok, list items {names:?}")
}

/// A top-level File Explorer window (`CabinetWClass`) the test opened on its folder. On drop: a
/// dialog it owns is answered "No", WM_CLOSE goes to this window only, and the drop waits for it to
/// go. explorer.exe itself is never touched.
struct ExplorerWindow(HWND);

impl ExplorerWindow {
    fn open(folder: &Path) -> Self {
        let name = folder.file_name().and_then(|name| name.to_str()).expect("folder name").to_string();
        // The long form of the path (the temp folder may be a user name in 8.3 form).
        let wide: Vec<u16> = folder.as_os_str().to_string_lossy().encode_utf16().chain(Some(0)).collect();
        let mut long = vec![0u16; 1024];
        let length = unsafe { GetLongPathNameW(PCWSTR(wide.as_ptr()), Some(&mut long)) } as usize;
        let path = if length > 0 && length < long.len() { String::from_utf16_lossy(&long[..length]) } else { folder.to_string_lossy().into_owned() };
        // Every Explorer window there is before this run opens one: only a window that is not among
        // them can be this run's (a folder opened as a tab of an old window, or a window left by a
        // killed run, is never taken for it).
        let before = cabinet_windows();
        // The process that starts the window hands it to the shell and exits; it is not waited for.
        let _ = Command::new("explorer.exe").arg(&path).spawn().expect("explorer.exe");
        let deadline = Instant::now() + Duration::from_secs(15);
        let hwnd = loop {
            let new: Vec<HWND> = cabinet_windows().into_iter().filter(|window| !before.contains(window)).collect();
            if let Some(found) = new.iter().copied().find(|window| is_this_runs_window(unsafe { IsWindowVisible(*window) }.as_bool(), &window_text(*window), &name)) {
                break found;
            }
            if Instant::now() >= deadline {
                // No `ExplorerWindow` exists to close anything: close only a new window that
                // accept would have taken (one that showed up since the look above), nothing that was
                // open before.
                for window in new.into_iter().filter(|window| is_this_runs_window(unsafe { IsWindowVisible(*window) }.as_bool(), &window_text(*window), &name)) {
                    let _ = unsafe { PostMessageW(Some(window), WM_CLOSE, WPARAM(0), LPARAM(0)) };
                }
                let shown_in_old = before.iter().any(|window| title_names_folder(&window_text(*window), &name));
                panic!("{}", no_window_message(&name, shown_in_old));
            }
            std::thread::sleep(Duration::from_millis(200));
        };
        let window = Self(hwnd);
        // Large enough to show every row.
        unsafe { SetWindowPos(hwnd, None, 80, 80, 1100, 700, SWP_NOZORDER | SWP_NOACTIVATE) }.expect("resize the Explorer window");
        window
    }

    fn id(&self) -> String {
        (self.0 .0 as isize).to_string()
    }

    /// The visible windows this Explorer window owns now: its dialogs.
    fn owned_dialogs(&self) -> Vec<HWND> {
        top_level().into_iter().filter(|window| unsafe { IsWindowVisible(*window) }.as_bool() && unsafe { GetWindow(*window, GW_OWNER) }.is_ok_and(|owner| owner == self.0)).collect()
    }
}

impl Drop for ExplorerWindow {
    fn drop(&mut self) {
        if !unsafe { IsWindow(Some(self.0)) }.as_bool() {
            return;
        }
        for dialog in self.owned_dialogs() {
            // Not through the helper: this runs after a failure too. IDNO is 7; BM_CLICK on the
            // second button is the same answer for a dialog that takes its buttons that way.
            let _ = unsafe { PostMessageW(Some(dialog), WM_COMMAND, WPARAM(7), LPARAM(0)) };
            if let Some(no) = visible_buttons(dialog).get(1) {
                let _ = unsafe { PostMessageW(Some(*no), BM_CLICK, WPARAM(0), LPARAM(0)) };
            }
        }
        let deadline = Instant::now() + Duration::from_secs(5);
        while !self.owned_dialogs().is_empty() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(100));
        }
        let _ = unsafe { PostMessageW(Some(self.0), WM_CLOSE, WPARAM(0), LPARAM(0)) };
        let deadline = Instant::now() + Duration::from_secs(5);
        while unsafe { IsWindow(Some(self.0)) }.as_bool() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(100));
        }
    }
}

fn hwnd_of(window_id: &str) -> HWND {
    HWND(window_id.parse::<isize>().expect("window id") as *mut core::ffi::c_void)
}

/// Whether the window `window_id` still exists and is visible.
fn is_open(window_id: &str) -> bool {
    let window = hwnd_of(window_id);
    unsafe { IsWindow(Some(window)).as_bool() && IsWindowVisible(window).as_bool() }
}

/// The top-level File Explorer windows (`CabinetWClass`), visible or not.
fn cabinet_windows() -> Vec<HWND> {
    top_level().into_iter().filter(|window| class_name(*window) == "CabinetWClass").collect()
}

/// Whether a window title names the folder `name`: it is the name, or the name followed by a
/// character that is not a letter or digit (so `deskpass-t09-1234` is not `deskpass-t09-12344`).
fn title_names_folder(title: &str, name: &str) -> bool {
    title.strip_prefix(name).is_some_and(|rest| rest.chars().next().is_none_or(|next| !next.is_alphanumeric()))
}

/// Whether a new Explorer window (one that was not open before this run started explorer.exe) is
/// this run's window for the folder `name`: visible, with a title that names the folder
/// (`title_names_folder`). The one test both for taking it and, on the timeout, for closing it.
fn is_this_runs_window(visible: bool, title: &str, name: &str) -> bool {
    visible && title_names_folder(title, name)
}

/// The failure when no new Explorer window for the folder `name` was found in time; `shown_in_old`
/// says a window that was open before now has the folder's name in its title.
fn no_window_message(name: &str, shown_in_old: bool) -> String {
    let seen = if shown_in_old { " (a window that was open before this run now shows it)" } else { "" };
    format!(
        "no new Explorer window for {name} within 15 s. File Explorer may have opened the folder as a tab of a window that was already open{seen}:          the test touches only windows it opened, so that window was left alone and keeps the tab (close it by hand).          Nothing else was resized or closed; a new window was closed only when its title named the folder."
    )
}

/// Set-value-trust ticket 10: on the timeout a new window is closed only when its title names the
/// folder as on accept (`title_names_folder`), and the failure names the case where Explorer opened
/// the folder as a tab of a window that was already open, which the test leaves alone.
#[test]
fn the_timeout_closes_only_a_window_accept_would_take_and_names_the_tab_case() {
    let name = "deskpass-t09-1234";
    assert!(is_this_runs_window(true, "deskpass-t09-1234 - File Explorer", name));
    assert!(!is_this_runs_window(true, "Search Results in deskpass-t09-1234", name), "a title that only contains the name");
    assert!(!is_this_runs_window(true, "deskpass-t09-12345", name), "another folder whose name starts the same");
    assert!(!is_this_runs_window(false, "deskpass-t09-1234", name), "a hidden window, which accept does not take");
    for shown_in_old in [false, true] {
        let message = no_window_message(name, shown_in_old);
        assert!(message.contains(name) && message.contains("tab of a window that was already open"), "{message}");
        assert_eq!(message.contains("now shows it"), shown_in_old, "{message}");
    }
}

#[test]
fn a_title_names_a_folder_only_at_a_whole_name() {
    assert!(title_names_folder("deskpass-t09-1234", "deskpass-t09-1234"));
    assert!(title_names_folder("deskpass-t09-1234 - File Explorer", "deskpass-t09-1234"));
    assert!(!title_names_folder("deskpass-t09-12344", "deskpass-t09-1234"));
    assert!(!title_names_folder("Documents", "deskpass-t09-1234"));
    assert!(!title_names_folder("", "deskpass-t09-1234"));
}

fn top_level() -> Vec<HWND> {
    unsafe extern "system" fn collect(window: HWND, list: LPARAM) -> BOOL {
        // SAFETY: `list` is the address of the vector below, which outlives the enumeration.
        unsafe { &mut *(list.0 as *mut Vec<HWND>) }.push(window);
        BOOL::from(true)
    }
    let mut windows: Vec<HWND> = Vec::new();
    let _ = unsafe { EnumWindows(Some(collect), LPARAM(&mut windows as *mut Vec<HWND> as isize)) };
    windows
}

/// The visible `Button` windows among the children of `dialog` that have text, in z-order, as the
/// helper lists them.
fn visible_buttons(dialog: HWND) -> Vec<HWND> {
    unsafe extern "system" fn collect(child: HWND, list: LPARAM) -> BOOL {
        // SAFETY: `list` is the address of the vector below, which outlives the enumeration.
        let buttons = unsafe { &mut *(list.0 as *mut Vec<HWND>) };
        if class_name(child).eq_ignore_ascii_case("Button") && unsafe { IsWindowVisible(child) }.as_bool() && !window_text(child).is_empty() {
            buttons.push(child);
        }
        BOOL::from(true)
    }
    let mut buttons: Vec<HWND> = Vec::new();
    let _ = unsafe { EnumChildWindows(Some(dialog), Some(collect), LPARAM(&mut buttons as *mut Vec<HWND> as isize)) };
    buttons
}

fn class_name(window: HWND) -> String {
    let mut class = [0u16; 128];
    let length = unsafe { GetClassNameW(window, &mut class) }.max(0) as usize;
    String::from_utf16_lossy(&class[..length])
}

fn window_text(window: HWND) -> String {
    let mut text = [0u16; 512];
    let length = unsafe { GetWindowTextW(window, &mut text) }.max(0) as usize;
    String::from_utf16_lossy(&text[..length])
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

/// `deskpass-t09-<pid>` under the temp folder, removed with everything in it when dropped.
struct TempDir(PathBuf);
impl TempDir {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!("deskpass-t09-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&path);
        std::fs::create_dir_all(&path).expect("temp folder");
        Self(path)
    }
}
impl Drop for TempDir {
    fn drop(&mut self) {
        // The window that showed it may take a moment to let go.
        for _ in 0..20 {
            if std::fs::remove_dir_all(&self.0).is_ok() || !self.0.exists() {
                return;
            }
            std::thread::sleep(Duration::from_millis(200));
        }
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
            let value = self.incoming.recv_timeout(Duration::from_secs(20)).expect("response");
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
