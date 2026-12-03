//! `unlock_floor` (terminal-unlock review fix, rollback): the lowest `generation` of unlocks.json
//! the server may accept, kept in the current user's registry, out of reach of anything that can
//! only write files in the data folder. A copy of an older unlocks.json put back there (an unlock
//! the user has since locked again) is signed with the same key and verifies, so the file alone
//! cannot tell it is old; its generation below this floor can. The server decides what the floor
//! means (src/unlocks.ts); this module only keeps the number, and never lowers it.
//!
//! One floor per data folder: `HKCU\Software\Deskpass\UnlockFloor\<folder>`, value `generation`
//! (REG_QWORD), where `<folder>` is the SHA-256 (64 lower-case hex digits) of the `--grants-dir` the
//! helper was started with, lower case and without a trailing backslash. A test's own folder so
//! never shares the floor of the user's. No request names the key or the folder.
//!
//! `{}` reads the floor, `{ raise_to }` raises it to at least `raise_to` (a whole number up to
//! 2^53 - 1, what the server's JSON numbers hold exactly); both answer `{ floor }`, the floor now. A
//! missing key or value is 0. Raises of all helper processes go one at a time (a named mutex), so
//! two raises at once never leave the lower one. Errors: `invalid_params`; `internal` when the
//! folder is unknown or its hash cannot be made, the value is not a REG_QWORD, or the registry
//! cannot be read or written: the server then treats unlocks.json as not unlocking anything.

use serde_json::{json, Value};
use windows::core::{w, HSTRING, PCWSTR};
use windows::Win32::Foundation::{CloseHandle, ERROR_FILE_NOT_FOUND, ERROR_SUCCESS, WAIT_ABANDONED, WAIT_OBJECT_0};
use windows::Win32::Security::Cryptography::{BCryptHash, BCRYPT_SHA256_ALG_HANDLE};
use windows::Win32::System::Registry::{
    RegCloseKey, RegCreateKeyExW, RegGetValueW, RegSetValueExW, HKEY, HKEY_CURRENT_USER, KEY_SET_VALUE, REG_OPTION_NON_VOLATILE, REG_QWORD, RRF_RT_REG_QWORD,
};
use windows::Win32::System::Threading::{CreateMutexW, ReleaseMutex, WaitForSingleObject};

use crate::grants;

/// The key the floors of all data folders are under, in HKCU.
pub const FLOOR_ROOT: &str = r"Software\Deskpass\UnlockFloor";
/// The largest floor: the largest whole number a JSON number holds exactly in the server.
const MAX_FLOOR: u64 = (1 << 53) - 1;
/// How long a raise waits for another helper's raise to finish.
const LOCK_WAIT_MS: u32 = 5_000;

pub fn unlock_floor(params: &Value) -> Result<Value, (String, String)> {
    let invalid = || ("invalid_params".to_string(), "params must be {} or { raise_to: a whole number from 0 to 2^53 - 1 }.".to_string());
    let fields = params.as_object().ok_or_else(invalid)?;
    let raise_to = match (fields.len(), fields.get("raise_to")) {
        (0, None) => None,
        (1, Some(value)) => Some(value.as_u64().filter(|value| *value <= MAX_FLOOR).ok_or_else(invalid)?),
        _ => return Err(invalid()),
    };
    let subkey = floor_key(&grants::grants_dir()?.to_string_lossy())?;
    let floor = match raise_to {
        None => read(&subkey)?,
        Some(target) => {
            let _lock = RaiseLock::take()?;
            let current = read(&subkey)?;
            if target > current {
                write(&subkey, target)?;
            }
            current.max(target)
        }
    };
    Ok(json!({ "floor": floor }))
}

/// The registry key (under HKCU) of the folder `dir`'s floor; `internal` when the hash fails, since
/// the digest left unwritten (all zeros) would be one key shared by every folder.
pub fn floor_key(dir: &str) -> Result<String, (String, String)> {
    let normalized = dir.trim_end_matches(['\\', '/']).to_lowercase();
    let mut digest = [0u8; 32];
    unsafe { BCryptHash(BCRYPT_SHA256_ALG_HANDLE, None, normalized.as_bytes(), &mut digest) }
        .ok()
        .map_err(|error| internal(&format!("The unlock floor's key could not be named: {error}")))?;
    let name: String = digest.iter().map(|byte| format!("{byte:02x}")).collect();
    Ok(format!(r"{FLOOR_ROOT}\{name}"))
}

fn internal(message: &str) -> (String, String) {
    ("internal".to_string(), message.to_string())
}

/// The floor in `subkey`: 0 when there is none.
fn read(subkey: &str) -> Result<u64, (String, String)> {
    let mut value = 0u64;
    let mut size = size_of::<u64>() as u32;
    let result = unsafe {
        RegGetValueW(HKEY_CURRENT_USER, &HSTRING::from(subkey), w!("generation"), RRF_RT_REG_QWORD, None, Some((&mut value as *mut u64).cast()), Some(&mut size))
    };
    if result == ERROR_FILE_NOT_FOUND {
        return Ok(0);
    }
    if result != ERROR_SUCCESS {
        return Err(internal(&format!("The unlock floor could not be read ({:#010x}).", result.0)));
    }
    Ok(value)
}

fn write(subkey: &str, floor: u64) -> Result<(), (String, String)> {
    let mut key = HKEY::default();
    let created = unsafe { RegCreateKeyExW(HKEY_CURRENT_USER, &HSTRING::from(subkey), None, PCWSTR::null(), REG_OPTION_NON_VOLATILE, KEY_SET_VALUE, None, &mut key, None) };
    if created != ERROR_SUCCESS {
        return Err(internal(&format!("The unlock floor's key could not be made ({:#010x}).", created.0)));
    }
    let set = unsafe { RegSetValueExW(key, w!("generation"), None, REG_QWORD, Some(&floor.to_le_bytes())) };
    unsafe {
        let _ = RegCloseKey(key);
    }
    if set != ERROR_SUCCESS {
        return Err(internal(&format!("The unlock floor could not be written ({:#010x}).", set.0)));
    }
    Ok(())
}

/// The named mutex every helper of this session takes around a raise (read, compare, write).
struct RaiseLock(windows::Win32::Foundation::HANDLE);

impl RaiseLock {
    fn take() -> Result<Self, (String, String)> {
        let handle = unsafe { CreateMutexW(None, false, w!("Local\\deskpass-unlock-floor")) }.map_err(|error| internal(&format!("The unlock floor's lock could not be made: {error}")))?;
        let waited = unsafe { WaitForSingleObject(handle, LOCK_WAIT_MS) };
        // An abandoned lock (its holder exited) is still this helper's now.
        if waited != WAIT_OBJECT_0 && waited != WAIT_ABANDONED {
            unsafe {
                let _ = CloseHandle(handle);
            }
            return Err(internal("Another helper held the unlock floor's lock too long."));
        }
        Ok(Self(handle))
    }
}

impl Drop for RaiseLock {
    fn drop(&mut self) {
        unsafe {
            let _ = ReleaseMutex(self.0);
            let _ = CloseHandle(self.0);
        }
    }
}
