//! `process_ancestors` (terminal-unlock ticket 05): a process and the processes it runs under, from
//! one Toolhelp process snapshot, for the server's check of the Windows Terminal its AI client runs
//! in (spec: 承載 AI client 的終端機, 甲方案). Reads the process list only; sends no input.

use std::collections::{HashMap, HashSet};

use serde_json::{json, Value};
use windows::Win32::Foundation::CloseHandle;
use windows::Win32::System::Diagnostics::ToolHelp::{CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS};

use crate::{identity, windows_list};

/// More links than any real chain has; reaching it means the walk was cut short (`complete: false`).
const MAX_CHAIN: usize = 64;

/// `{ pid }` → `{ chain: [{ pid, path, started_ms, package_family_name }], complete }`: the process
/// first, then its parent, and so on. `path` (its executable), `started_ms` (Unix milliseconds, as
/// `process_info` reports it) and `package_family_name` are null where they cannot be read (a
/// process of another user, a protected one, or not packaged). The chain ends, `complete`, at a
/// process whose parent is gone: no parent (pid 0), a parent no longer running, or one that started
/// after it or already appears in the chain (its pid was reused since). It ends `complete: false`
/// only when cut at `MAX_CHAIN` links. Errors: `invalid_params`, `snapshot_failed`, and
/// `process_not_found` for a pid no running process has.
pub fn process_ancestors(params: &Value) -> Result<Value, (String, String)> {
    let pid = params
        .get("pid")
        .and_then(Value::as_u64)
        .filter(|pid| *pid > 0)
        .and_then(|pid| u32::try_from(pid).ok())
        .ok_or_else(|| ("invalid_params".to_string(), "pid must be a positive whole number.".to_string()))?;
    let parents = parents().map_err(|error| ("snapshot_failed".to_string(), format!("The process snapshot could not be taken: {error}")))?;
    if !parents.contains_key(&pid) {
        return Err(("process_not_found".to_string(), "No running process has that pid.".to_string()));
    }
    let mut chain = Vec::new();
    let mut seen = HashSet::new();
    let mut current = pid;
    let mut started = windows_list::process_started_ms(current);
    let complete = loop {
        seen.insert(current);
        chain.push(json!({
            "pid": current,
            "path": windows_list::process_path(current),
            "started_ms": started,
            "package_family_name": identity::package_family_of(current),
        }));
        let parent = parents.get(&current).copied().unwrap_or(0);
        if parent == 0 || !parents.contains_key(&parent) || seen.contains(&parent) {
            break true;
        }
        let parent_started = windows_list::process_started_ms(parent);
        if matches!((parent_started, started), (Some(parent_started), Some(child_started)) if parent_started > child_started) {
            break true;
        }
        if chain.len() >= MAX_CHAIN {
            break false;
        }
        current = parent;
        started = parent_started;
    };
    Ok(json!({ "chain": chain, "complete": complete }))
}

/// Every running process's parent pid, by pid, from one snapshot.
fn parents() -> windows::core::Result<HashMap<u32, u32>> {
    let mut parents = HashMap::new();
    unsafe {
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0)?;
        let mut entry = PROCESSENTRY32W { dwSize: size_of::<PROCESSENTRY32W>() as u32, ..Default::default() };
        let mut read = Process32FirstW(snapshot, &mut entry);
        while read.is_ok() {
            parents.insert(entry.th32ProcessID, entry.th32ParentProcessID);
            read = Process32NextW(snapshot, &mut entry);
        }
        let _ = CloseHandle(snapshot);
        // The list ends with ERROR_NO_MORE_FILES; any other failure leaves it partial.
        if let Err(error) = read {
            if error.code() != windows::Win32::Foundation::ERROR_NO_MORE_FILES.to_hresult() {
                return Err(error);
            }
        }
    }
    Ok(parents)
}
