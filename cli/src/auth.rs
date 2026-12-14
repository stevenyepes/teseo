//! Supabase Auth over HTTP: sign in with a password, refresh, look up the user, sign out.
//!
//! API: https://github.com/supabase/auth (`/token`, `/user`, `/logout`).

use std::path::Path;
use std::time::Duration;

use anyhow::{Context, Result, anyhow, bail};
use serde::Deserialize;
use serde_json::{Value, json};
use time::OffsetDateTime;
use ureq::Agent;

use crate::config::{self, Config};

pub struct AuthClient {
    base: String,
    anon_key: String,
    agent: Agent,
}

#[derive(Debug, Deserialize)]
pub struct TokenResponse {
    pub access_token: String,
    pub refresh_token: String,
    #[serde(default)]
    pub expires_in: Option<i64>,
    #[serde(default)]
    pub expires_at: Option<i64>,
    pub user: User,
}

#[derive(Debug, Deserialize)]
pub struct User {
    pub id: String,
    #[serde(default)]
    pub email: Option<String>,
}

impl TokenResponse {
    /// Unix seconds when the access token expires.
    fn expiry(&self, now: i64) -> i64 {
        self.expires_at
            .unwrap_or_else(|| now + self.expires_in.unwrap_or(3600))
    }
}

/// An HTTP error from Supabase Auth, kept typed so callers can tell a revoked
/// session (4xx) from a network or server problem.
#[derive(Debug)]
pub struct AuthError {
    pub status: u16,
    pub message: String,
}

impl std::fmt::Display for AuthError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{} (HTTP {})", self.message, self.status)
    }
}

impl std::error::Error for AuthError {}

/// Trims whitespace and a trailing slash, and checks the scheme.
pub fn normalize_url(url: &str) -> Result<String> {
    let url = url.trim().trim_end_matches('/');
    if !(url.starts_with("https://") || url.starts_with("http://")) {
        bail!("the Supabase URL must start with https:// or http://, got {url:?}");
    }
    Ok(url.to_owned())
}

impl AuthClient {
    pub fn new(supabase_url: &str, anon_key: &str) -> Self {
        let agent: Agent = Agent::config_builder()
            .http_status_as_error(false)
            .timeout_global(Some(Duration::from_secs(20)))
            .build()
            .into();
        Self {
            base: format!("{}/auth/v1", supabase_url.trim_end_matches('/')),
            anon_key: anon_key.to_owned(),
            agent,
        }
    }

    pub fn for_config(config: &Config) -> Self {
        Self::new(&config.supabase_url, &config.anon_key)
    }

    pub fn sign_in_with_password(&self, email: &str, password: &str) -> Result<TokenResponse> {
        let body = json!({ "email": email, "password": password });
        self.token("password", &body)
    }

    pub fn refresh(&self, refresh_token: &str) -> Result<TokenResponse> {
        self.token("refresh_token", &json!({ "refresh_token": refresh_token }))
    }

    fn token(&self, grant_type: &str, body: &Value) -> Result<TokenResponse> {
        let url = format!("{}/token?grant_type={grant_type}", self.base);
        let response = self
            .agent
            .post(&url)
            .header("apikey", &self.anon_key)
            .send_json(body)
            .with_context(|| format!("could not reach {}", self.base))?;
        parse(response)
    }

    pub fn user(&self, access_token: &str) -> Result<User> {
        let response = self
            .agent
            .get(format!("{}/user", self.base))
            .header("apikey", &self.anon_key)
            .header("Authorization", &format!("Bearer {access_token}"))
            .call()
            .with_context(|| format!("could not reach {}", self.base))?;
        parse(response)
    }

    /// Revokes this session's refresh token on the server.
    pub fn sign_out(&self, access_token: &str) -> Result<()> {
        let response = self
            .agent
            .post(format!("{}/logout?scope=local", self.base))
            .header("apikey", &self.anon_key)
            .header("Authorization", &format!("Bearer {access_token}"))
            .send_empty()
            .with_context(|| format!("could not reach {}", self.base))?;
        let status = response.status().as_u16();
        if (200..300).contains(&status) {
            return Ok(());
        }
        let body = response.into_body().read_to_string().unwrap_or_default();
        Err(error_from_body(status, &body).into())
    }
}

fn parse<T: serde::de::DeserializeOwned>(response: ureq::http::Response<ureq::Body>) -> Result<T> {
    let status = response.status().as_u16();
    let body = response
        .into_body()
        .read_to_string()
        .context("reading the Supabase Auth response")?;
    if !(200..300).contains(&status) {
        return Err(error_from_body(status, &body).into());
    }
    serde_json::from_str(&body).context("unexpected Supabase Auth response")
}

/// Supabase Auth reports errors as `msg`, `error_description` or `message`
/// depending on the version and endpoint.
fn error_from_body(status: u16, body: &str) -> AuthError {
    let json: Value = serde_json::from_str(body).unwrap_or(Value::Null);
    let message = ["msg", "error_description", "message", "error"]
        .iter()
        .find_map(|key| json.get(key).and_then(Value::as_str))
        .map(str::to_owned)
        .unwrap_or_else(|| format!("Supabase Auth returned HTTP {status}"));
    AuthError { status, message }
}

pub fn now() -> i64 {
    OffsetDateTime::now_utc().unix_timestamp()
}

/// Copies a fresh token response into the config.
pub fn apply_tokens(config: &mut Config, tokens: &TokenResponse, now: i64) {
    config.refresh_token = tokens.refresh_token.clone();
    config.access_token = Some(tokens.access_token.clone());
    config.expires_at = Some(tokens.expiry(now));
    config.user_id = tokens.user.id.clone();
    if let Some(email) = &tokens.user.email {
        config.email = email.clone();
    }
}

/// Builds the config for a new sign-in.
pub fn config_from_sign_in(
    supabase_url: &str,
    anon_key: &str,
    tokens: &TokenResponse,
    email: &str,
    now: i64,
) -> Config {
    let mut config = Config {
        supabase_url: supabase_url.to_owned(),
        anon_key: anon_key.to_owned(),
        user_id: String::new(),
        email: email.to_owned(),
        refresh_token: String::new(),
        access_token: None,
        expires_at: None,
        github_token: None,
    };
    apply_tokens(&mut config, tokens, now);
    config
}

/// Returns a valid access token, refreshing it and saving the rotated refresh
/// token when it is missing or about to expire. Other commands (sync, start,
/// test) call this so they never deal with expiry themselves.
pub fn access_token(path: &Path, config: &mut Config) -> Result<String> {
    let now = now();
    if let Some(token) = config.usable_access_token(now) {
        return Ok(token.to_owned());
    }
    let tokens = match AuthClient::for_config(config).refresh(&config.refresh_token) {
        Ok(tokens) => tokens,
        Err(err) => {
            if let Some(auth) = err.downcast_ref::<AuthError>()
                && (400..500).contains(&auth.status)
            {
                return Err(anyhow!(
                    "your Teseo session has expired or was revoked ({auth}); run `teseo login`"
                ));
            }
            return Err(err.context("refreshing the Teseo session"));
        }
    };
    apply_tokens(config, &tokens, now);
    config::save(path, config)?;
    Ok(tokens.access_token)
}

#[cfg(test)]
mod tests {
    use super::*;

    const TOKEN_JSON: &str = r#"{
        "access_token": "a1",
        "token_type": "bearer",
        "expires_in": 3600,
        "expires_at": 1700003600,
        "refresh_token": "r1",
        "user": { "id": "u1", "email": "me@example.com", "aud": "authenticated" }
    }"#;

    #[test]
    fn parses_a_token_response() {
        let tokens: TokenResponse = serde_json::from_str(TOKEN_JSON).unwrap();
        let config = config_from_sign_in("http://x", "k", &tokens, "typed@example.com", 0);
        assert_eq!(config.access_token.as_deref(), Some("a1"));
        assert_eq!(config.refresh_token, "r1");
        assert_eq!(config.expires_at, Some(1_700_003_600));
        assert_eq!(config.user_id, "u1");
        assert_eq!(config.email, "me@example.com");
    }

    #[test]
    fn falls_back_to_expires_in() {
        let mut json: Value = serde_json::from_str(TOKEN_JSON).unwrap();
        json.as_object_mut().unwrap().remove("expires_at");
        let tokens: TokenResponse = serde_json::from_value(json).unwrap();
        assert_eq!(tokens.expiry(100), 3700);
    }

    #[test]
    fn reads_error_messages_from_any_auth_version() {
        let new = error_from_body(
            400,
            r#"{"code":400,"error_code":"invalid_credentials","msg":"Invalid login credentials"}"#,
        );
        assert_eq!(new.message, "Invalid login credentials");
        let old = error_from_body(
            400,
            r#"{"error":"invalid_grant","error_description":"Invalid Refresh Token"}"#,
        );
        assert_eq!(old.message, "Invalid Refresh Token");
        let html = error_from_body(502, "<html>bad gateway</html>");
        assert_eq!(html.message, "Supabase Auth returned HTTP 502");
    }

    #[test]
    fn normalizes_urls() {
        assert_eq!(
            normalize_url(" https://abc.supabase.co/ ").unwrap(),
            "https://abc.supabase.co"
        );
        assert!(normalize_url("abc.supabase.co").is_err());
    }
}
