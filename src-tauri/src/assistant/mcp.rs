//! The editor's tools, offered to Claude Code as an MCP server (Streamable HTTP, answering with
//! plain JSON). Claude Code connects to it when the assistant runs on the person's Claude plan
//! (see `claude_code.rs`).
//!
//! The tools themselves run in the UI, where the edit is: a call comes in here, goes to the UI
//! on a channel, and the request waits until the UI hands back the result. Waiting can be long:
//! a plan waits for the person to approve it.
//!
//! It listens on 127.0.0.1 only, on a port picked at random, and answers only requests that
//! carry the password made for this run of the app. Requests from a web page (they carry an
//! Origin header) are refused.

use std::collections::HashMap;
use std::convert::Infallible;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use http_body_util::{BodyExt, Full, Limited};
use hyper::body::{Bytes, Incoming};
use hyper::header::{HeaderValue, ALLOW, AUTHORIZATION, CONTENT_TYPE, ORIGIN};
use hyper::server::conn::http1;
use hyper::service::service_fn;
use hyper::{Method, Request, Response, StatusCode};
use hyper_util::rt::TokioIo;
use serde::Serialize;
use serde_json::{json, Value};
use tauri::ipc::Channel;
use tokio::net::TcpListener;
use tokio::sync::{oneshot, OnceCell};

use crate::error::{AppError, AppResult};

/// The MCP version answered when the client asks for none.
const PROTOCOL: &str = "2025-06-18";
/// The largest request read. Tool inputs are small; this only stops a runaway one.
const MAX_BODY: usize = 4 << 20;

/// A tool call, as the UI receives it.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolCall {
    pub call: u64,
    pub name: String,
    pub arguments: Value,
}

pub struct Shared {
    token: String,
    /// The tools as MCP lists them: name, description, inputSchema.
    tools: Mutex<Vec<Value>>,
    /// Where calls go: the UI, once it has said it is ready.
    editor: Mutex<Option<Channel<ToolCall>>>,
    pending: Mutex<HashMap<u64, oneshot::Sender<Value>>>,
    next: AtomicU64,
}

pub struct Server {
    pub url: String,
    pub token: String,
    shared: Arc<Shared>,
}

static SERVER: OnceCell<Server> = OnceCell::const_new();

/// The server, started the first time it is needed.
pub async fn server() -> AppResult<&'static Server> {
    SERVER.get_or_try_init(start).await
}

async fn start() -> AppResult<Server> {
    let listener = TcpListener::bind(("127.0.0.1", 0)).await?;
    let port = listener.local_addr()?.port();
    let shared = Arc::new(Shared::new(new_token()?));
    let serving = shared.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            let Ok((stream, _)) = listener.accept().await else { continue };
            let shared = serving.clone();
            tauri::async_runtime::spawn(async move {
                let service = service_fn(move |req| answer(shared.clone(), req));
                let _ = http1::Builder::new().serve_connection(TokioIo::new(stream), service).await;
            });
        }
    });
    Ok(Server { url: format!("http://127.0.0.1:{port}/mcp"), token: shared.token.clone(), shared })
}

fn new_token() -> AppResult<String> {
    let mut bytes = [0u8; 24];
    getrandom::fill(&mut bytes).map_err(|e| AppError::user(format!("Couldn't make a password for the assistant's tools: {e}")))?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

impl Shared {
    fn new(token: String) -> Self {
        Self {
            token,
            tools: Mutex::new(Vec::new()),
            editor: Mutex::new(None),
            pending: Mutex::new(HashMap::new()),
            next: AtomicU64::new(1),
        }
    }
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|p| p.into_inner())
}

/// Says which tools there are and where their calls go. Called by the UI before each request.
#[tauri::command]
pub async fn assistant_tools_serve(tools: Vec<Value>, on_call: Channel<ToolCall>) -> AppResult<()> {
    let server = server().await?;
    *lock(&server.shared.tools) = tools;
    *lock(&server.shared.editor) = Some(on_call);
    Ok(())
}

/// The UI's result for call `call`: an MCP tool result (`content`, `isError`).
#[tauri::command]
pub fn assistant_tool_done(call: u64, result: Value) {
    if let Some(server) = SERVER.get() {
        if let Some(waiting) = lock(&server.shared.pending).remove(&call) {
            let _ = waiting.send(result);
        }
    }
}

type Answer = Response<Full<Bytes>>;

fn empty(status: StatusCode) -> Answer {
    let mut res = Response::new(Full::new(Bytes::new()));
    *res.status_mut() = status;
    res
}

fn json_answer(value: &Value) -> Answer {
    let mut res = Response::new(Full::new(Bytes::from(value.to_string())));
    res.headers_mut().insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
    res
}

/// Whether `given` is the Authorization header for `token`, compared in constant time.
fn authorized(given: Option<&HeaderValue>, token: &str) -> bool {
    let Some(given) = given.map(HeaderValue::as_bytes) else { return false };
    let want = format!("Bearer {token}");
    given.len() == want.len() && given.iter().zip(want.as_bytes()).fold(0u8, |d, (a, b)| d | (a ^ b)) == 0
}

async fn answer(shared: Arc<Shared>, req: Request<Incoming>) -> Result<Answer, Infallible> {
    if req.headers().contains_key(ORIGIN) {
        return Ok(empty(StatusCode::FORBIDDEN));
    }
    if !authorized(req.headers().get(AUTHORIZATION), &shared.token) {
        return Ok(empty(StatusCode::UNAUTHORIZED));
    }
    if req.uri().path() != "/mcp" {
        return Ok(empty(StatusCode::NOT_FOUND));
    }
    if req.method() != Method::POST {
        // No stream of messages from the server: everything is an answer to a request.
        let mut res = empty(StatusCode::METHOD_NOT_ALLOWED);
        res.headers_mut().insert(ALLOW, HeaderValue::from_static("POST"));
        return Ok(res);
    }
    let body = match Limited::new(req.into_body(), MAX_BODY).collect().await {
        Ok(body) => body.to_bytes(),
        Err(_) => return Ok(empty(StatusCode::PAYLOAD_TOO_LARGE)),
    };
    let Ok(message) = serde_json::from_slice::<Value>(&body) else {
        let mut res = json_answer(&json!({ "jsonrpc": "2.0", "id": null, "error": { "code": -32700, "message": "Parse error" } }));
        *res.status_mut() = StatusCode::BAD_REQUEST;
        return Ok(res);
    };
    Ok(match reply(&shared, message).await {
        Some(value) => json_answer(&value),
        None => empty(StatusCode::ACCEPTED),
    })
}

/// The answer to one JSON-RPC message, or None for a notification (or a response) that needs none.
pub async fn reply(shared: &Arc<Shared>, message: Value) -> Option<Value> {
    let id = message.get("id").cloned().filter(|id| !id.is_null())?;
    let method = message.get("method").and_then(Value::as_str)?;
    let params = message.get("params").cloned().unwrap_or(Value::Null);
    let result = match method {
        "initialize" => Ok(json!({
            "protocolVersion": params.get("protocolVersion").and_then(Value::as_str).unwrap_or(PROTOCOL),
            "capabilities": { "tools": {} },
            "serverInfo": { "name": "reevz-editz", "version": env!("CARGO_PKG_VERSION") },
        })),
        "ping" => Ok(json!({})),
        "tools/list" => Ok(json!({ "tools": lock(&shared.tools).clone() })),
        "tools/call" => Ok(call_tool(shared, params).await),
        _ => Err(json!({ "code": -32601, "message": format!("Method not found: {method}") })),
    };
    Some(match result {
        Ok(result) => json!({ "jsonrpc": "2.0", "id": id, "result": result }),
        Err(error) => json!({ "jsonrpc": "2.0", "id": id, "error": error }),
    })
}

fn failed(text: &str) -> Value {
    json!({ "content": [{ "type": "text", "text": text }], "isError": true })
}

/// Forgets a call when its request goes away (Claude Code was stopped) before the UI answers.
struct Forget<'a>(&'a Shared, u64);

impl Drop for Forget<'_> {
    fn drop(&mut self) {
        lock(&self.0.pending).remove(&self.1);
    }
}

async fn call_tool(shared: &Arc<Shared>, params: Value) -> Value {
    let name = params.get("name").and_then(Value::as_str).unwrap_or_default().to_owned();
    let arguments = params.get("arguments").cloned().filter(Value::is_object).unwrap_or_else(|| json!({}));
    let call = shared.next.fetch_add(1, Ordering::Relaxed);
    let (done, result) = oneshot::channel();
    lock(&shared.pending).insert(call, done);
    let _forget = Forget(shared, call);
    let sent = match lock(&shared.editor).as_ref() {
        Some(editor) => editor.send(ToolCall { call, name, arguments }).is_ok(),
        None => false,
    };
    if !sent {
        return failed("The editor isn't ready for tools. Ask the user to open Edit video and send the request again.");
    }
    result.await.unwrap_or_else(|_| failed("The editor stopped before the tool finished."))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn shared() -> Arc<Shared> {
        let s = Arc::new(Shared::new("secret".into()));
        *lock(&s.tools) = vec![json!({ "name": "get_timeline", "description": "Read the edit", "inputSchema": { "type": "object" } })];
        s
    }

    fn run(f: impl std::future::Future<Output = Option<Value>>) -> Option<Value> {
        tokio::runtime::Builder::new_current_thread().build().unwrap().block_on(f)
    }

    #[test]
    fn introduces_itself_and_lists_the_tools() {
        let s = shared();
        let init = run(reply(&s, json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": { "protocolVersion": "2025-11-25" } }))).unwrap();
        assert_eq!(init["result"]["protocolVersion"], "2025-11-25");
        assert!(init["result"]["capabilities"]["tools"].is_object());
        let list = run(reply(&s, json!({ "jsonrpc": "2.0", "id": "a", "method": "tools/list" }))).unwrap();
        assert_eq!(list["id"], "a");
        assert_eq!(list["result"]["tools"][0]["name"], "get_timeline");
    }

    #[test]
    fn notifications_get_no_answer_and_unknown_methods_an_error() {
        let s = shared();
        assert!(run(reply(&s, json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }))).is_none());
        let unknown = run(reply(&s, json!({ "jsonrpc": "2.0", "id": 2, "method": "resources/list" }))).unwrap();
        assert_eq!(unknown["error"]["code"], -32601);
    }

    #[test]
    fn a_call_with_no_editor_fails_plainly() {
        let s = shared();
        let out = run(reply(&s, json!({ "jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": { "name": "get_timeline", "arguments": {} } }))).unwrap();
        assert_eq!(out["result"]["isError"], true);
        assert!(lock(&s.pending).is_empty(), "the call is forgotten");
    }

    #[test]
    fn only_the_right_password_gets_in() {
        let ok = HeaderValue::from_static("Bearer secret");
        assert!(authorized(Some(&ok), "secret"));
        assert!(!authorized(Some(&HeaderValue::from_static("Bearer secreT")), "secret"));
        assert!(!authorized(Some(&HeaderValue::from_static("Bearer secret2")), "secret"));
        assert!(!authorized(None, "secret"));
    }

    #[test]
    fn passwords_are_long_and_differ() {
        let a = new_token().unwrap();
        assert_eq!(a.len(), 48);
        assert_ne!(a, new_token().unwrap());
    }
}
