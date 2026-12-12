//! The assistant's requests to the Claude API. The UI runs Anthropic's SDK and hands each request
//! here (its `fetch` is `assistantFetch` in `src/lib/agent/transport.ts`); this adds the
//! credential, sends it to api.anthropic.com and streams the answer back as it arrives.
//!
//! Only paths under `/v1/` of the Claude API can be reached, and only the SDK's own headers are
//! passed on, so the UI can't use the credential for anything else.

use std::{sync::OnceLock, time::Duration};

use serde::Serialize;
use tauri::{ipc::Channel, State};

use super::credentials::{self, Credential};
use crate::{
    error::{AppError, AppResult},
    jobs::Jobs,
};

const API: &str = "https://api.anthropic.com";

/// What the UI receives while a request runs: the answer's status and headers, then its body in
/// pieces of text. The command returns once the body has ended.
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum ProxyEvent {
    Head { status: u16, headers: Vec<(String, String)> },
    Chunk { text: String },
}

fn client() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(30))
            // A streamed answer can take minutes, but the API sends something every few seconds.
            .read_timeout(Duration::from_secs(5 * 60))
            .user_agent(concat!("ReevzEditz/", env!("CARGO_PKG_VERSION")))
            .build()
            .expect("the HTTP client builds")
    })
}

/// Sends one request to the Claude API. `request_id` lets `cancel_job` stop it.
#[tauri::command]
pub async fn assistant_fetch(
    jobs: State<'_, Jobs>,
    request_id: String,
    method: String,
    path: String,
    headers: Vec<(String, String)>,
    body: Option<String>,
    on_event: Channel<ProxyEvent>,
) -> AppResult<()> {
    if !path.starts_with("/v1/") || path.contains("..") {
        return Err(AppError::user("The assistant can only reach the Claude API."));
    }
    let watch = jobs.watch(&request_id);
    tokio::select! {
        result = send(&method, &path, headers, body, &on_event) => result,
        _ = watch.token.cancelled() => Err(AppError::Cancelled),
    }
}

async fn send(
    method: &str,
    path: &str,
    headers: Vec<(String, String)>,
    body: Option<String>,
    on_event: &Channel<ProxyEvent>,
) -> AppResult<()> {
    let credential = credentials::resolve().await?;
    let method = reqwest::Method::from_bytes(method.as_bytes()).map_err(|_| AppError::user("Bad request method."))?;
    let mut request = client().request(method, format!("{API}{path}"));
    for (name, value) in headers {
        if passes_on(&name) {
            request = request.header(name, value);
        }
    }
    let from_ant = matches!(credential, Credential::Token { from_ant: true, .. });
    request = match credential {
        Credential::ApiKey(key) => request.header("x-api-key", key),
        Credential::Token { value, .. } => request.bearer_auth(value),
    };
    if let Some(body) = body {
        request = request.body(body);
    }

    let mut response = request.send().await.map_err(|e| AppError::user(format!("Couldn't reach Claude: {}", plain(&e))))?;
    if response.status() == reqwest::StatusCode::UNAUTHORIZED && from_ant {
        credentials::forget_ant_token();
    }
    let headers = response
        .headers()
        .iter()
        .filter_map(|(name, value)| Some((name.as_str().to_owned(), value.to_str().ok()?.to_owned())))
        .collect();
    let _ = on_event.send(ProxyEvent::Head { status: response.status().as_u16(), headers });

    let mut pending = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|e| AppError::user(format!("The answer from Claude broke off: {}", plain(&e))))? {
        pending.extend_from_slice(&chunk);
        let text = take_utf8(&mut pending);
        if !text.is_empty() {
            let _ = on_event.send(ProxyEvent::Chunk { text });
        }
    }
    if !pending.is_empty() {
        let _ = on_event.send(ProxyEvent::Chunk { text: String::from_utf8_lossy(&pending).into_owned() });
    }
    Ok(())
}

/// Headers the SDK sets that go on to the API. The credential is added here, never taken from the UI.
fn passes_on(name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    if name == "anthropic-dangerous-direct-browser-access" {
        return false;
    }
    name.starts_with("anthropic-")
        || name.starts_with("x-stainless-")
        || matches!(name.as_str(), "content-type" | "accept" | "idempotency-key")
}

/// Takes the longest start of `buf` that is whole UTF-8, leaving a character cut in two by the
/// network for the next piece.
fn take_utf8(buf: &mut Vec<u8>) -> String {
    let whole = match std::str::from_utf8(buf) {
        Ok(_) => buf.len(),
        // An invalid byte (not just a cut-off one) is passed on as a replacement character.
        Err(e) if e.error_len().is_some() => buf.len(),
        Err(e) => e.valid_up_to(),
    };
    let rest = buf.split_off(whole);
    let text = String::from_utf8_lossy(buf).into_owned();
    *buf = rest;
    text
}

/// A network error without reqwest's chain of wrappers.
fn plain(e: &reqwest::Error) -> String {
    let mut text = e.to_string();
    let mut source = std::error::Error::source(e);
    while let Some(inner) = source {
        text = inner.to_string();
        source = inner.source();
    }
    text
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_characters_cut_between_pieces() {
        let snowman = "☃".as_bytes();
        let mut buf = b"ab".to_vec();
        buf.push(snowman[0]);
        assert_eq!(take_utf8(&mut buf), "ab");
        assert_eq!(buf, vec![snowman[0]]);
        buf.extend_from_slice(&snowman[1..]);
        assert_eq!(take_utf8(&mut buf), "☃");
        assert!(buf.is_empty());
    }

    #[test]
    fn passes_on_bad_bytes_as_replacements() {
        let mut buf = vec![b'a', 0xff, b'b'];
        assert_eq!(take_utf8(&mut buf), "a\u{fffd}b");
        assert!(buf.is_empty());
    }

    #[test]
    fn never_passes_on_credentials() {
        assert!(passes_on("anthropic-version"));
        assert!(passes_on("Anthropic-Beta"));
        assert!(passes_on("content-type"));
        assert!(passes_on("x-stainless-retry-count"));
        assert!(!passes_on("x-api-key"));
        assert!(!passes_on("authorization"));
        assert!(!passes_on("anthropic-dangerous-direct-browser-access"));
        assert!(!passes_on("host"));
    }
}
