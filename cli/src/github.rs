//! Read-only GitHub access for the PR poller (V2.12).
//!
//! The token comes from `gh auth token` when the GitHub CLI is installed and signed in, else
//! from `teseo login --github`, which keeps it in the private config file. Teseo only reads.

use std::process::Command;
use std::time::Duration;

use anyhow::{Context, Result, bail};
use serde_json::Value;
use ureq::Agent;

use crate::config::Config;

const API: &str = "https://api.github.com";

/// GitHub's REST API, behind a trait so tests replay recorded responses.
pub trait GitHub {
    /// GETs `path` (with its query, e.g. `/repos/o/r/pulls?state=all`) and parses the JSON.
    /// Any status but 2xx is an error.
    fn get(&mut self, path: &str) -> Result<Value>;

    /// The login of the token's user.
    fn login(&mut self) -> Result<String> {
        let user = self.get("/user")?;
        user.get("login")
            .and_then(Value::as_str)
            .map(str::to_owned)
            .context("GitHub did not say who the token belongs to")
    }
}

pub struct Api {
    token: String,
    agent: Agent,
}

impl Api {
    pub fn new(token: String) -> Self {
        let agent: Agent = Agent::config_builder()
            .http_status_as_error(false)
            .timeout_global(Some(Duration::from_secs(20)))
            .build()
            .into();
        Self { token, agent }
    }
}

impl GitHub for Api {
    fn get(&mut self, path: &str) -> Result<Value> {
        let response = self
            .agent
            .get(format!("{API}{path}"))
            .header("Authorization", &format!("Bearer {}", self.token))
            .header("Accept", "application/vnd.github+json")
            .header("X-GitHub-Api-Version", "2022-11-28")
            .header("User-Agent", "teseo-cli")
            .call()
            .context("could not reach GitHub")?;
        let status = response.status().as_u16();
        let body = response
            .into_body()
            .read_to_string()
            .context("reading GitHub's answer")?;
        if !(200..300).contains(&status) {
            let message = serde_json::from_str::<Value>(&body)
                .ok()
                .and_then(|json| json.get("message")?.as_str().map(str::to_owned))
                .unwrap_or_default();
            // The path names only the repo and PR number, never the token.
            bail!("GitHub answered HTTP {status} for {path}: {message}");
        }
        serde_json::from_str(&body).with_context(|| format!("unexpected GitHub answer for {path}"))
    }
}

/// The token to poll with: `gh auth token`, else the one `teseo login --github` saved.
pub fn token(config: &Config) -> Option<String> {
    gh_token().or_else(|| config.github_token.clone().filter(|t| !t.is_empty()))
}

/// The GitHub CLI's token for github.com, when `gh` is installed and signed in.
pub fn gh_token() -> Option<String> {
    let output = Command::new("gh")
        .args(["auth", "token", "--hostname", "github.com"])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let token = String::from_utf8(output.stdout).ok()?.trim().to_owned();
    (!token.is_empty() && !token.contains(char::is_whitespace)).then_some(token)
}

#[cfg(test)]
pub mod tests {
    use std::collections::BTreeMap;

    use super::*;

    /// Replays responses by path; a path with no response is a 404.
    #[derive(Default)]
    pub struct Recorded {
        pub responses: BTreeMap<String, Value>,
        pub calls: Vec<String>,
    }

    impl Recorded {
        pub fn with(mut self, path: &str, response: Value) -> Self {
            self.responses.insert(path.to_owned(), response);
            self
        }
    }

    impl GitHub for Recorded {
        fn get(&mut self, path: &str) -> Result<Value> {
            self.calls.push(path.to_owned());
            match self.responses.get(path) {
                Some(response) => Ok(response.clone()),
                None => bail!("GitHub answered HTTP 404 for {path}: Not Found"),
            }
        }
    }

    pub fn fixture(name: &str) -> Value {
        let path = format!("{}/fixtures/github/{name}.json", env!("CARGO_MANIFEST_DIR"));
        serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
    }

    #[test]
    fn login_reads_the_user() {
        let mut github = Recorded::default().with("/user", serde_json::json!({ "login": "me" }));
        assert_eq!(github.login().unwrap(), "me");
        assert!(Recorded::default().login().is_err());
    }
}
