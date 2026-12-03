use serde::Serialize;
use serde_json::{json, Value};

#[derive(Debug, serde::Deserialize)]
pub struct Request {
    pub id: u64,
    pub method: String,
    #[serde(default)]
    #[allow(dead_code)]
    pub params: Value,
}

#[derive(Debug, Serialize)]
pub struct Response {
    pub id: u64,
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<ErrorBody>,
}

#[derive(Debug, Serialize)]
pub struct ErrorBody {
    pub code: String,
    pub message: String,
    /// Structured facts about the failure, e.g. the dialog behind `dialog_open`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub data: Option<Value>,
}

/// A failed request whose error may carry structured `data`. Plain `(code, message)` errors
/// convert into it, so `?` keeps working on them.
#[derive(Debug)]
pub struct Failure {
    pub code: String,
    pub message: String,
    pub data: Option<Value>,
}

impl From<(String, String)> for Failure {
    fn from((code, message): (String, String)) -> Self {
        Self { code, message, data: None }
    }
}

impl Failure {
    /// Ticket 87: marks whether the request sent its input before it failed, as `data.input_sent`
    /// (the server's batch `sent`). A mark already there is kept: the code nearest the input knows
    /// best. Where it is not known, no mark is set.
    pub fn with_input_sent(mut self, sent: bool) -> Self {
        let data = self.data.get_or_insert_with(|| json!({}));
        if let Value::Object(fields) = data {
            fields.entry("input_sent").or_insert(Value::Bool(sent));
        }
        self
    }

    /// Action-id ticket 01: marks a failure after only part of the request's input was sent
    /// (`data.input_sent: true` and `data.input_partial: true`): a pointer or key sequence cut short
    /// where `done` of its units went out. With nothing sent (`done == 0`) it marks
    /// `input_sent: false` instead, as `with_input_sent` does. The server labels the first
    /// `outcome: partial` and the second `not_performed`.
    pub fn with_progress(self, done: u64) -> Self {
        if done == 0 {
            return self.with_input_sent(false);
        }
        let mut marked = self.with_input_sent(true);
        if let Some(Value::Object(fields)) = marked.data.as_mut() {
            // A mark already there wins (it says nothing was sent): then nothing is partial either.
            if fields.get("input_sent") == Some(&Value::Bool(true)) {
                fields.entry("input_partial").or_insert(Value::Bool(true));
            }
        }
        marked
    }

    pub fn into_response(self, id: u64) -> Response {
        Response {
            id,
            ok: false,
            result: None,
            error: Some(ErrorBody { code: self.code, message: self.message, data: self.data }),
        }
    }
}

pub fn ok(id: u64, result: Value) -> Response {
    Response { id, ok: true, result: Some(result), error: None }
}

pub fn err(id: u64, code: &str, message: impl Into<String>) -> Response {
    Response {
        id,
        ok: false,
        result: None,
        error: Some(ErrorBody { code: code.to_string(), message: message.into(), data: None }),
    }
}

#[allow(dead_code)]
pub fn event(name: &str, data: Option<Value>) -> Value {
    match data {
        Some(data) => json!({ "event": name, "data": data }),
        None => json!({ "event": name }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn failure() -> Failure {
        Failure::from(("input_failed".to_string(), "failed".to_string()))
    }

    fn marks(failure: &Failure) -> (Option<bool>, Option<bool>) {
        let data = failure.data.as_ref();
        let flag = |name: &str| data.and_then(|data| data.get(name)).and_then(|value| value.as_bool());
        (flag("input_sent"), flag("input_partial"))
    }

    #[test]
    fn progress_marks_a_failure_after_part_of_the_input_as_sent_and_partial() {
        assert_eq!(marks(&failure().with_progress(3)), (Some(true), Some(true)));
        assert_eq!(marks(&failure().with_progress(1)), (Some(true), Some(true)));
    }

    #[test]
    fn progress_of_nothing_is_the_not_sent_mark_without_a_partial_one() {
        assert_eq!(marks(&failure().with_progress(0)), (Some(false), None));
    }

    #[test]
    fn progress_keeps_a_mark_that_is_already_there_and_the_failures_other_data() {
        let marked = Failure { data: Some(json!({ "window_id": "7", "input_sent": false })), ..failure() }.with_progress(2);
        let data = marked.data.expect("data");
        assert_eq!(data["window_id"], "7");
        assert_eq!(data["input_sent"], false);
        assert!(data.get("input_partial").is_none());
    }

    #[test]
    fn a_failure_without_marks_stays_without_them() {
        assert_eq!(marks(&failure()), (None, None));
    }
}
