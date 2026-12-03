//! Terminal-unlock review fix (rollback): `unlock_floor` keeps the lowest generation of unlocks.json
//! the server may accept in HKCU, one floor per data folder (`--grants-dir`), and never lowers it.
//! Not interactive: no window, no input. Each test uses temp folders of its own, so it never touches
//! the user's floor, and removes its own floor key (the shared parent keys stay).

use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};

use serde_json::{json, Value};
use windows::core::{w, HSTRING};
use windows::Win32::Foundation::ERROR_SUCCESS;
use windows::Win32::Security::Cryptography::{BCryptHash, BCRYPT_SHA256_ALG_HANDLE};
use windows::Win32::System::Registry::{RegDeleteKeyW, RegGetValueW, RegSetKeyValueW, HKEY_CURRENT_USER, REG_SZ, RRF_RT_REG_QWORD};

#[test]
fn the_floor_starts_at_zero_only_rises_and_is_kept_per_data_folder() {
    let dir = FloorDir::new("rise");
    let other = FloorDir::new("other");
    let mut helper = Helper::spawn(Some(dir.path()));
    assert_eq!(helper.request("unlock_floor", json!({})), json!({ "id": 1, "ok": true, "result": { "floor": 0 } }));
    assert_eq!(floor_of(&helper.request("unlock_floor", json!({ "raise_to": 5 }))), 5);
    assert_eq!(floor_of(&helper.request("unlock_floor", json!({ "raise_to": 3 }))), 5, "a lower raise leaves the floor");
    assert_eq!(floor_of(&helper.request("unlock_floor", json!({}))), 5);
    assert_eq!(floor_of(&helper.request("unlock_floor", json!({ "raise_to": 9_007_199_254_740_991u64 }))), 9_007_199_254_740_991);

    // Where it lands: HKCU\Software\Deskpass\UnlockFloor\<sha256 of the folder, lower case>, value `generation`.
    assert_eq!(registry_floor(&dir.key), Some(9_007_199_254_740_991));
    // The same folder written another way (case, a trailing backslash) is the same floor.
    let mut same = Helper::spawn(Some(&PathBuf::from(format!("{}\\", dir.path().to_string_lossy().to_uppercase()))));
    assert_eq!(floor_of(&same.request("unlock_floor", json!({}))), 9_007_199_254_740_991);
    // Another folder has a floor of its own.
    let mut elsewhere = Helper::spawn(Some(other.path()));
    assert_eq!(floor_of(&elsewhere.request("unlock_floor", json!({}))), 0);
    assert_eq!(registry_floor(&other.key), None, "a read writes nothing");
}

#[test]
fn unlock_floor_refuses_bad_params_a_missing_folder_and_a_value_that_is_not_a_number() {
    let dir = FloorDir::new("bad");
    let mut helper = Helper::spawn(Some(dir.path()));
    for params in [json!({ "raise_to": -1 }), json!({ "raise_to": "3" }), json!({ "raise_to": 1.5 }), json!({ "raise_to": 9_007_199_254_740_992u64 }), json!({ "raise_to": 1, "x": 2 }), json!({ "x": 2 }), json!([])] {
        let refused = helper.request("unlock_floor", params.clone());
        assert_eq!(refused["error"]["code"], "invalid_params", "{params}: {refused}");
    }
    assert_eq!(registry_floor(&dir.key), None, "nothing was written");

    let mut without = Helper::spawn(None);
    assert_eq!(without.request("unlock_floor", json!({}))["error"]["code"], "internal", "a helper without --grants-dir has no folder to keep a floor for");

    // A value of another type (written by hand) is not read as a floor of 0: it fails, and the server unlocks nothing.
    let text = HSTRING::from("7");
    let written = unsafe { RegSetKeyValueW(HKEY_CURRENT_USER, &HSTRING::from(dir.key.as_str()), w!("generation"), REG_SZ.0, Some(text.as_ptr().cast()), (text.len() as u32 + 1) * 2) };
    assert_eq!(written, ERROR_SUCCESS);
    assert_eq!(helper.request("unlock_floor", json!({}))["error"]["code"], "internal");
    assert_eq!(helper.request("unlock_floor", json!({ "raise_to": 9 }))["error"]["code"], "internal");
}

fn floor_of(reply: &Value) -> u64 {
    reply["result"]["floor"].as_u64().unwrap_or_else(|| panic!("no floor: {reply}"))
}

fn registry_floor(key: &str) -> Option<u64> {
    let mut value = 0u64;
    let mut size = 8u32;
    let result = unsafe { RegGetValueW(HKEY_CURRENT_USER, &HSTRING::from(key), w!("generation"), RRF_RT_REG_QWORD, None, Some((&mut value as *mut u64).cast()), Some(&mut size)) };
    (result == ERROR_SUCCESS).then_some(value)
}

/// A temp data folder and the registry key of its floor, both removed when dropped.
struct FloorDir {
    path: PathBuf,
    key: String,
}

impl FloorDir {
    fn new(name: &str) -> Self {
        let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let path = std::env::temp_dir().join(format!("cu-floor-{name}-{}-{nanos}", std::process::id()));
        std::fs::create_dir_all(&path).expect("temp dir");
        let normalized = path.to_string_lossy().trim_end_matches(['\\', '/']).to_lowercase();
        let mut digest = [0u8; 32];
        unsafe { BCryptHash(BCRYPT_SHA256_ALG_HANDLE, None, normalized.as_bytes(), &mut digest) }.ok().expect("sha256");
        let key = format!(r"Software\Deskpass\UnlockFloor\{}", digest.iter().map(|byte| format!("{byte:02x}")).collect::<String>());
        Self { path, key }
    }

    fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for FloorDir {
    fn drop(&mut self) {
        unsafe {
            // Only this test's own key: the shared parents stay, since a test running at the same
            // time may be making its key under them.
            let _ = RegDeleteKeyW(HKEY_CURRENT_USER, &HSTRING::from(self.key.as_str()));
        }
        let _ = std::fs::remove_dir_all(&self.path);
    }
}

struct Helper {
    child: Child,
    reader: BufReader<std::process::ChildStdout>,
    next_id: u64,
}

impl Helper {
    fn spawn(grants_dir: Option<&Path>) -> Self {
        let mut command = Command::new(env!("CARGO_BIN_EXE_deskpass-helper"));
        command.args(["--server-pid", &std::process::id().to_string()]);
        if let Some(dir) = grants_dir {
            command.arg("--grants-dir").arg(dir);
        }
        let mut child = command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn().expect("helper");
        let mut reader = BufReader::new(child.stdout.take().expect("stdout"));
        let mut line = String::new();
        reader.read_line(&mut line).expect("ready");
        assert!(line.contains("ready"), "{line}");
        Self { child, reader, next_id: 1 }
    }

    fn request(&mut self, method: &str, params: Value) -> Value {
        let id = self.next_id;
        self.next_id += 1;
        writeln!(self.child.stdin.as_ref().unwrap(), "{}", json!({ "id": id, "method": method, "params": params })).unwrap();
        self.child.stdin.as_ref().unwrap().flush().unwrap();
        loop {
            let mut line = String::new();
            self.reader.read_line(&mut line).unwrap();
            let value: Value = serde_json::from_str(&line).unwrap_or_else(|_| json!({ "raw": line }));
            if value.get("event").is_some() {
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
