//! `process_ancestors` (terminal-unlock ticket 05): a process and the processes it runs under, for
//! the server's check of the Windows Terminal its AI client runs in. Not interactive: it reads the
//! process list only and sends no input.

use std::io::{BufRead, BufReader, Write};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde_json::{json, Value};

#[test]
fn process_ancestors_reports_the_chain_up_from_a_process_with_paths_and_start_times() {
    let mut helper = Helper::spawn(std::process::id());
    let before_ms = unix_ms(SystemTime::now());
    let child = Helper::spawn(std::process::id());
    let after_ms = unix_ms(SystemTime::now());

    let reply = helper.request("process_ancestors", json!({ "pid": child.child.id() }));
    assert_eq!(reply["ok"], true, "{reply}");
    assert_eq!(reply["result"]["complete"], true, "the chain of a running process reads to its end: {reply}");
    let chain = reply["result"]["chain"].as_array().unwrap_or_else(|| panic!("no chain: {reply}"));
    assert!(chain.len() >= 2, "the child and this test process at least: {reply}");

    // The process itself first, then its parent: this test process.
    assert_eq!(chain[0]["pid"], child.child.id(), "{reply}");
    let helper_exe = std::fs::canonicalize(env!("CARGO_BIN_EXE_deskpass-helper")).expect("helper path");
    assert_same_file(&chain[0]["path"], &helper_exe);
    let child_start = chain[0]["started_ms"].as_i64().unwrap_or_else(|| panic!("no start time for the child: {reply}"));
    assert!(child_start >= before_ms - 50 && child_start <= after_ms + 50, "child started at {child_start}, spawned between {before_ms} and {after_ms}");

    assert_eq!(chain[1]["pid"], std::process::id(), "{reply}");
    assert_same_file(&chain[1]["path"], &std::env::current_exe().expect("test exe"));
    let own_start = chain[1]["started_ms"].as_i64().unwrap_or_else(|| panic!("no start time for this test process: {reply}"));
    assert!(own_start <= child_start, "a parent starts before its child: {own_start} > {child_start}");

    // The same start time process_info reports, so the server can compare the two.
    let info = helper.request("process_info", json!({ "pid": child.child.id() }));
    assert_eq!(info["result"]["started_ms"], chain[0]["started_ms"], "{info}");

    for entry in chain {
        let fields = entry.as_object().unwrap_or_else(|| panic!("an entry is an object: {entry}"));
        let mut names: Vec<&str> = fields.keys().map(String::as_str).collect();
        names.sort_unstable();
        assert_eq!(names, ["package_family_name", "path", "pid", "started_ms"], "{entry}");
        assert!(entry["pid"].as_u64().is_some_and(|pid| pid > 0), "{entry}");
    }
    // Neither this test nor the helper is a packaged app.
    assert_eq!(chain[0]["package_family_name"], Value::Null, "{reply}");
    assert_eq!(chain[1]["package_family_name"], Value::Null, "{reply}");
    // Every pid once: a pid that was reused further up does not loop back.
    let mut pids: Vec<u64> = chain.iter().filter_map(|entry| entry["pid"].as_u64()).collect();
    pids.sort_unstable();
    pids.dedup();
    assert_eq!(pids.len(), chain.len(), "{reply}");
}

#[test]
fn process_ancestors_refuses_a_missing_process_and_a_bad_pid() {
    let mut helper = Helper::spawn(std::process::id());

    let missing = helper.request("process_ancestors", json!({ "pid": 4294967292u32 }));
    assert_eq!(missing["ok"], false, "{missing}");
    assert_eq!(missing["error"]["code"], "process_not_found", "{missing}");

    for pid in [json!(0), json!(-1), json!("12"), json!(1.5), json!(4294967296u64), Value::Null] {
        let refused = helper.request("process_ancestors", json!({ "pid": pid }));
        assert_eq!(refused["error"]["code"], "invalid_params", "pid {pid}: {refused}");
    }
}

fn assert_same_file(reported: &Value, expected: &std::path::Path) {
    let path = reported.as_str().unwrap_or_else(|| panic!("no path: {reported}"));
    let canonical = std::fs::canonicalize(path).unwrap_or_else(|error| panic!("{path}: {error}"));
    assert_eq!(canonical, std::fs::canonicalize(expected).expect("expected path"), "{path}");
}

fn unix_ms(time: SystemTime) -> i64 {
    time.duration_since(UNIX_EPOCH).expect("clock").as_millis() as i64
}

struct Helper {
    child: Child,
    reader: BufReader<std::process::ChildStdout>,
    next_id: u64,
}

impl Helper {
    fn spawn(server_pid: u32) -> Self {
        let mut child = Command::new(env!("CARGO_BIN_EXE_deskpass-helper"))
            .args(["--server-pid", &server_pid.to_string()])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .expect("helper");
        let mut reader = BufReader::new(child.stdout.take().expect("stdout"));
        let deadline = Instant::now() + Duration::from_secs(5);
        let mut line = String::new();
        reader.read_line(&mut line).expect("ready");
        assert!(line.contains("ready") && Instant::now() < deadline, "{line}");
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
