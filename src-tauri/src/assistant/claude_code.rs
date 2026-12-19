//! Claude Code as the assistant's engine: the assistant runs on the person's own Claude plan
//! (Pro, Max, Team…) through the Claude Code app installed on this computer, signed in with its
//! own `/login`. Reevz Editz never sees that sign-in: it starts `claude` and reads what it says.
//!
//! Each message from the person starts `claude -p` once, carrying on the same conversation with
//! `--resume`. Claude Code gets no tools of its own (no commands, no files), none of the person's
//! own Claude Code settings, hooks, plugins or MCP servers: only the editor's tools, from the
//! server in `mcp.rs`. What it prints (one JSON message per line) goes to the UI as it comes.

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, State};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

use super::mcp;
use crate::engine::ffmpeg::{collect_stderr, command, summarize_stderr};
use crate::error::{AppError, AppResult};
use crate::jobs::Jobs;

/// How long a tool may take before Claude Code gives up on it. A plan waits for the person, so
/// this is long; the default (a minute) would end a plan before most people read it.
const TOOL_TIMEOUT_MS: &str = "86400000";
/// The longest tool result Claude Code takes, in tokens. A long transcript can be large.
const MAX_TOOL_OUTPUT: &str = "60000";

/// Where Claude Code is: the `claude.exe` that the `claude` command runs.
pub fn find() -> Option<PathBuf> {
    if let Some(path) = std::env::var_os("REEVZ_CLAUDE").map(PathBuf::from).filter(|p| p.is_file()) {
        return Some(path);
    }
    let mut places = Vec::new();
    if let Some(path) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path) {
            places.push(dir.join("claude.exe"));
            // Installed with npm: `claude.cmd` there runs this.
            places.push(dir.join("node_modules").join("@anthropic-ai").join("claude-code").join("bin").join("claude.exe"));
        }
    }
    if let Some(home) = std::env::var_os("USERPROFILE").map(PathBuf::from) {
        places.push(home.join(".local").join("bin").join("claude.exe"));
    }
    if let Some(roaming) = std::env::var_os("APPDATA").map(PathBuf::from) {
        places.push(roaming.join("npm").join("node_modules").join("@anthropic-ai").join("claude-code").join("bin").join("claude.exe"));
    }
    places.into_iter().find(|p| p.is_file())
}

/// Claude Code with the environment the assistant needs: no API key or token from this app's
/// environment, so it uses its own sign-in (the person's plan).
fn claude(exe: &Path) -> tokio::process::Command {
    let mut cmd = command(exe);
    cmd.env_remove("ANTHROPIC_API_KEY")
        .env_remove("ANTHROPIC_AUTH_TOKEN")
        .env("MCP_TOOL_TIMEOUT", TOOL_TIMEOUT_MS)
        .env("MAX_MCP_OUTPUT_TOKENS", MAX_TOOL_OUTPUT)
        .env("DISABLE_AUTOUPDATER", "1");
    cmd
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub installed: bool,
    pub version: Option<String>,
    pub logged_in: bool,
    /// How it is signed in, as Claude Code says: "claude.ai" for a plan, else a Console account or key.
    pub auth_method: Option<String>,
    /// The plan, such as "team" or "max".
    pub plan: Option<String>,
    pub problem: Option<String>,
}

async fn output(cmd: &mut tokio::process::Command) -> Result<std::process::Output, String> {
    cmd.stdout(Stdio::piped()).stderr(Stdio::piped());
    match tokio::time::timeout(Duration::from_secs(30), cmd.output()).await {
        Err(_) => Err("Claude Code took too long to answer".into()),
        Ok(Err(e)) => Err(format!("Claude Code didn't start: {e}")),
        Ok(Ok(out)) => Ok(out),
    }
}

/// Whether Claude Code is installed and signed in, and with what. Reads only those facts from
/// `claude auth status`, not the account's name or email.
#[tauri::command]
pub async fn claude_code_status() -> Status {
    let Some(exe) = find() else { return Status::default() };
    let mut status = Status { installed: true, ..Status::default() };
    if let Ok(out) = output(claude(&exe).arg("--version")).await {
        status.version = String::from_utf8_lossy(&out.stdout).split_whitespace().next().map(str::to_owned);
    }
    match output(claude(&exe).args(["auth", "status", "--json"])).await {
        Err(e) => status.problem = Some(e),
        Ok(out) => match serde_json::from_slice::<Value>(&out.stdout) {
            Ok(v) => {
                status.logged_in = v.get("loggedIn").and_then(Value::as_bool).unwrap_or(false);
                status.auth_method = v.get("authMethod").and_then(Value::as_str).map(str::to_owned);
                status.plan = v.get("subscriptionType").and_then(Value::as_str).map(str::to_owned);
            }
            Err(_) => status.problem = Some(summarize_stderr(&String::from_utf8_lossy(&out.stderr))),
        },
    }
    status
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunRequest {
    /// The message: the editor's state, then what the person wrote.
    pub prompt: String,
    pub system_prompt: String,
    /// The conversation to carry on, from Claude Code's first message.
    pub session_id: Option<String>,
    /// Carry it on as a new conversation of its own (`--fork-session`), leaving the one it came
    /// from as it was: a reopened project's chat does this once, so a copy of a project never
    /// writes into the original's conversation.
    #[serde(default)]
    pub fork: bool,
    /// A model alias or name; none for Claude Code's own choice.
    pub model: Option<String>,
    pub effort: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunEnd {
    pub exit_code: Option<i32>,
    /// The last lines Claude Code wrote about a problem, if it stopped with one.
    pub problem: Option<String>,
}

/// Only plain names pass: they go to Claude Code as separate arguments, but one starting with
/// `-` would still read as an option.
fn plain(value: &str) -> bool {
    !value.is_empty() && value.len() <= 100 && value.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '.' | '_' | '[' | ']')) && !value.starts_with('-')
}

/// Claude Code's arguments for one message.
pub fn args(request: &RunRequest, server: &str, token: &str, system_prompt_file: &Path) -> AppResult<Vec<String>> {
    let mcp = json!({ "mcpServers": { "reevz": { "type": "http", "url": server, "headers": { "Authorization": format!("Bearer {token}") } } } });
    let mut args: Vec<String> = [
        "-p",
        "--output-format",
        "stream-json",
        "--verbose",
        "--include-partial-messages",
        // No tools of its own: no commands, no files, no web.
        "--tools",
        "",
        // Only the editor's tools, and none of the person's own MCP servers.
        "--strict-mcp-config",
        "--allowedTools",
        "mcp__reevz",
        "--permission-prompts",
        "none",
        // None of the person's own settings, hooks or plugins, and no slash commands or skills.
        "--setting-sources",
        "",
        "--disable-slash-commands",
    ]
    .map(String::from)
    .to_vec();
    args.extend(["--mcp-config".into(), mcp.to_string()]);
    args.extend(["--system-prompt-file".into(), system_prompt_file.to_string_lossy().into_owned()]);
    if let Some(model) = request.model.as_deref().filter(|m| !m.is_empty()) {
        if !plain(model) {
            return Err(AppError::user(format!("\"{model}\" isn't a model name Claude Code knows.")));
        }
        args.extend(["--model".into(), model.to_owned()]);
    }
    if let Some(effort) = request.effort.as_deref() {
        if !["low", "medium", "high", "xhigh", "max"].contains(&effort) {
            return Err(AppError::user(format!("\"{effort}\" isn't an effort level.")));
        }
        args.extend(["--effort".into(), effort.to_owned()]);
    }
    if let Some(session) = request.session_id.as_deref() {
        if !(session.len() == 36 && session.chars().all(|c| c.is_ascii_hexdigit() || c == '-')) {
            return Err(AppError::user("That conversation can't be carried on. Start a new chat."));
        }
        args.extend(["--resume".into(), session.to_owned()]);
        if request.fork {
            args.push("--fork-session".into());
        }
    }
    Ok(args)
}

/// Works on one message from the person with Claude Code, sending each line it prints to
/// `on_line`, until it finishes or the job is cancelled (Stop).
#[tauri::command]
pub async fn claude_code_run(
    app: AppHandle,
    jobs: State<'_, Jobs>,
    job_id: String,
    request: RunRequest,
    on_line: Channel<String>,
) -> AppResult<RunEnd> {
    let watch = jobs.watch(&job_id);
    let exe = find().ok_or_else(|| AppError::user("Claude Code isn't installed. Install it from claude.com/claude-code, sign in, then try again."))?;
    let server = mcp::server().await?;

    // Its own folder, so no project files or CLAUDE.md of the person's are picked up, and its
    // conversations are kept apart from theirs.
    let dir = app.path().app_local_data_dir().map_err(|e| AppError::user(e.to_string()))?.join("assistant");
    std::fs::create_dir_all(&dir)?;
    let system_prompt_file = dir.join("system-prompt.md");
    std::fs::write(&system_prompt_file, &request.system_prompt)?;

    let mut child = claude(&exe)
        .args(args(&request, &server.url, &server.token, &system_prompt_file)?)
        .current_dir(&dir)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    let stderr = collect_stderr(&mut child);
    // The message goes in on stdin: a long one could pass Windows' limit for a command line. If
    // it can't be written, Claude Code has already stopped, and its exit says why.
    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin.write_all(request.prompt.as_bytes()).await;
        drop(stdin);
    }
    let stdout = child.stdout.take().expect("stdout is piped");
    let work = async {
        let mut lines = BufReader::new(stdout).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            if !line.trim().is_empty() && on_line.send(line).is_err() {
                // The window has gone: nobody is reading.
                let _ = child.start_kill();
                break;
            }
        }
        child.wait().await
    };
    let status = tokio::select! {
        status = work => status?,
        _ = watch.token.cancelled() => return Err(AppError::Cancelled),
    };
    let problem = if status.success() { None } else { Some(summarize_stderr(&stderr.await.unwrap_or_default())) };
    Ok(RunEnd { exit_code: status.code(), problem })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request() -> RunRequest {
        RunRequest { prompt: "hi".into(), system_prompt: "sys".into(), session_id: None, fork: false, model: None, effort: Some("medium".into()) }
    }

    fn after<'a>(a: &'a [String], flag: &str) -> Option<&'a str> {
        a.windows(2).find(|w| w[0] == flag).map(|w| w[1].as_str())
    }

    #[test]
    fn gives_it_only_the_editors_tools() {
        let a = args(&request(), "http://127.0.0.1:5000/mcp", "pw", Path::new(r"C:\x\system-prompt.md")).unwrap();
        assert_eq!(after(&a, "--tools"), Some(""));
        assert_eq!(after(&a, "--setting-sources"), Some(""));
        assert_eq!(after(&a, "--allowedTools"), Some("mcp__reevz"));
        assert!(a.contains(&"--strict-mcp-config".to_owned()));
        let mcp: Value = serde_json::from_str(after(&a, "--mcp-config").unwrap()).unwrap();
        assert_eq!(mcp["mcpServers"]["reevz"]["url"], "http://127.0.0.1:5000/mcp");
        assert_eq!(mcp["mcpServers"]["reevz"]["headers"]["Authorization"], "Bearer pw");
        assert_eq!(after(&a, "--effort"), Some("medium"));
        assert_eq!(after(&a, "--resume"), None);
    }

    #[test]
    fn carries_on_a_conversation_and_checks_what_it_passes() {
        let go_on = RunRequest { session_id: Some("0a76ffb2-c188-4bea-882c-8836d5670108".into()), model: Some("opus".into()), ..request() };
        let a = args(&go_on, "u", "t", Path::new("s.md")).unwrap();
        assert_eq!(after(&a, "--resume"), Some("0a76ffb2-c188-4bea-882c-8836d5670108"));
        assert_eq!(after(&a, "--model"), Some("opus"));
        assert!(!a.contains(&"--fork-session".to_owned()));
        let forked = args(&RunRequest { fork: true, ..go_on }, "u", "t", Path::new("s.md")).unwrap();
        assert!(forked.contains(&"--fork-session".to_owned()));
        assert!(!args(&RunRequest { fork: true, ..request() }, "u", "t", Path::new("s.md")).unwrap().contains(&"--fork-session".to_owned()));
        assert!(args(&RunRequest { session_id: Some("--dangerously-skip-permissions".into()), ..request() }, "u", "t", Path::new("s")).is_err());
        assert!(args(&RunRequest { model: Some("-x".into()), ..request() }, "u", "t", Path::new("s")).is_err());
        assert!(args(&RunRequest { effort: Some("ultra".into()), ..request() }, "u", "t", Path::new("s")).is_err());
        assert!(args(&RunRequest { model: Some("claude-opus-5-5[1m]".into()), ..request() }, "u", "t", Path::new("s")).is_ok());
    }
}
