//! Where the assistant's Claude API credential comes from. It never goes to the UI: requests are
//! made in `proxy.rs`, which adds it.
//!
//! Looked for in this order, first found wins:
//! 1. a key saved from Settings, kept in Windows Credential Manager;
//! 2. the `ANTHROPIC_API_KEY` environment variable;
//! 3. the `ANTHROPIC_AUTH_TOKEN` environment variable (a sign-in token);
//! 4. a sign-in made with Anthropic's `ant auth login`, read with `ant auth print-credentials`.

use std::{
    process::Stdio,
    sync::Mutex,
    time::{Duration, Instant},
};

use serde::Serialize;

use crate::error::{AppError, AppResult};

const SERVICE: &str = "Reevz Editz";
const ACCOUNT: &str = "Claude API key";
/// How long a sign-in token read from `ant` is used before asking for it again. `ant` renews it
/// when it is about to run out.
const TOKEN_REUSE: Duration = Duration::from_secs(4 * 60);

/// What to send with a request.
#[derive(Clone)]
pub enum Credential {
    /// Sent as `x-api-key`.
    ApiKey(String),
    /// A sign-in token, sent as `Authorization: Bearer`.
    Token { value: String, from_ant: bool },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Source {
    Saved,
    EnvKey,
    EnvToken,
    Ant,
    None,
}

/// What Settings shows: where the credential comes from, never the credential itself.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub source: Source,
    /// The last characters of a saved key, to tell keys apart.
    pub key_ending: Option<String>,
    /// Why `ant` couldn't be used, when it is installed but gave no token.
    pub ant_problem: Option<String>,
}

fn entry() -> AppResult<keyring::Entry> {
    keyring::Entry::new(SERVICE, ACCOUNT).map_err(|e| AppError::user(format!("Can't open Windows Credential Manager: {e}")))
}

fn saved_key() -> Option<String> {
    let key = entry().ok()?.get_password().ok()?;
    let key = key.trim().to_owned();
    (!key.is_empty()).then_some(key)
}

/// Keeps `key` in Windows Credential Manager, replacing any key saved before.
pub fn save_key(key: &str) -> AppResult<()> {
    let key = clean_key(key)?;
    entry()?
        .set_password(&key)
        .map_err(|e| AppError::user(format!("Couldn't save the key in Windows Credential Manager: {e}")))
}

/// Removes the saved key, if there is one.
pub fn clear_key() -> AppResult<()> {
    match entry()?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(AppError::user(format!("Couldn't remove the key from Windows Credential Manager: {e}"))),
    }
}

/// A pasted key, trimmed; refused when it can't be a key.
fn clean_key(key: &str) -> AppResult<String> {
    let key = key.trim();
    if key.is_empty() {
        return Err(AppError::user("Paste a Claude API key first."));
    }
    if key.chars().any(|c| c.is_whitespace() || c.is_control()) || key.len() > 400 {
        return Err(AppError::user("That doesn't look like an API key: it has spaces or line breaks in it."));
    }
    Ok(key.to_owned())
}

fn env_value(name: &str) -> Option<String> {
    let value = std::env::var(name).ok()?;
    let value = value.trim().to_owned();
    (!value.is_empty()).then_some(value)
}

static ANT_TOKEN: Mutex<Option<(String, Instant)>> = Mutex::new(None);

/// Forgets the token read from `ant`, so the next request asks for a fresh one (after a 401).
pub fn forget_ant_token() {
    *ANT_TOKEN.lock().unwrap_or_else(|p| p.into_inner()) = None;
}

/// The sign-in token from `ant auth print-credentials --access-token`, or why there is none.
async fn ant_token() -> Result<String, String> {
    if let Some((token, at)) = ANT_TOKEN.lock().unwrap_or_else(|p| p.into_inner()).clone() {
        if at.elapsed() < TOKEN_REUSE {
            return Ok(token);
        }
    }
    let mut cmd = tokio::process::Command::new("ant");
    cmd.args(["auth", "print-credentials", "--access-token"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let out = match tokio::time::timeout(Duration::from_secs(20), cmd.output()).await {
        Err(_) => return Err("`ant` took too long to answer".into()),
        Ok(Err(e)) if e.kind() == std::io::ErrorKind::NotFound => {
            return Err("the `ant` command isn't installed (github.com/anthropics/anthropic-cli)".into())
        }
        Ok(Err(e)) => return Err(format!("`ant` didn't start: {e}")),
        Ok(Ok(out)) => out,
    };
    let token = String::from_utf8_lossy(&out.stdout).trim().to_owned();
    if !out.status.success() || !looks_like_token(&token) {
        let why = String::from_utf8_lossy(&out.stderr).lines().find(|l| !l.trim().is_empty()).unwrap_or("").trim().to_owned();
        return Err(if why.is_empty() { "run `ant auth login` to sign in".into() } else { why });
    }
    *ANT_TOKEN.lock().unwrap_or_else(|p| p.into_inner()) = Some((token.clone(), Instant::now()));
    Ok(token)
}

/// One line with no spaces: `print-credentials` without `--access-token` prints JSON instead.
fn looks_like_token(text: &str) -> bool {
    !text.is_empty() && !text.starts_with('{') && !text.chars().any(char::is_whitespace)
}

/// The credential for the next request.
pub async fn resolve() -> AppResult<Credential> {
    if let Some(key) = saved_key() {
        return Ok(Credential::ApiKey(key));
    }
    if let Some(key) = env_value("ANTHROPIC_API_KEY") {
        return Ok(Credential::ApiKey(key));
    }
    if let Some(token) = env_value("ANTHROPIC_AUTH_TOKEN") {
        return Ok(Credential::Token { value: token, from_ant: false });
    }
    match ant_token().await {
        Ok(token) => Ok(Credential::Token { value: token, from_ant: true }),
        Err(_) => Err(AppError::NoCredentials),
    }
}

/// Where the next request's credential would come from.
pub async fn status() -> Status {
    let none = Status { source: Source::None, key_ending: None, ant_problem: None };
    if let Some(key) = saved_key() {
        let ending: String = key.chars().rev().take(4).collect::<Vec<_>>().into_iter().rev().collect();
        return Status { source: Source::Saved, key_ending: Some(ending), ..none };
    }
    if env_value("ANTHROPIC_API_KEY").is_some() {
        return Status { source: Source::EnvKey, ..none };
    }
    if env_value("ANTHROPIC_AUTH_TOKEN").is_some() {
        return Status { source: Source::EnvToken, ..none };
    }
    match ant_token().await {
        Ok(_) => Status { source: Source::Ant, ..none },
        Err(why) => Status { ant_problem: (!why.is_empty()).then_some(why), ..none },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pasted_keys_are_trimmed_and_checked() {
        assert_eq!(clean_key("  sk-ant-abc123\n").unwrap(), "sk-ant-abc123");
        assert!(clean_key("   ").is_err());
        assert!(clean_key("sk-ant one").is_err());
    }

    #[test]
    fn only_a_bare_token_is_used() {
        assert!(looks_like_token("sk-ant-oat01-abc"));
        assert!(!looks_like_token(""));
        assert!(!looks_like_token("{\"access_token\": \"x\"}"));
        assert!(!looks_like_token("two words"));
    }
}
