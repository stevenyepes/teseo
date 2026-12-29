//! A small PostgREST client for the rows `teseo start` and `teseo test` read and write.
//!
//! The app writes the same tables through PowerSync; RLS on Supabase checks
//! `owner_id`, which defaults to `auth.uid()`, so rows never name the user.

use std::time::Duration;

use anyhow::{Context, Result, bail};
use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use ureq::Agent;

use crate::config::Config;
use crate::features::{Feature, Project, Store, TestingSession};
use crate::link::{LinkBranch, LinkFeature, LinkProject, LinkStore};
use crate::prs::{PrStore, StoredPr};

pub struct Rest {
    base: String,
    anon_key: String,
    access_token: String,
    agent: Agent,
}

impl Rest {
    pub fn new(config: &Config, access_token: String) -> Self {
        let agent: Agent = Agent::config_builder()
            .http_status_as_error(false)
            .timeout_global(Some(Duration::from_secs(20)))
            .build()
            .into();
        Self {
            base: format!("{}/rest/v1", config.supabase_url.trim_end_matches('/')),
            anon_key: config.anon_key.clone(),
            access_token,
            agent,
        }
    }

    fn get<T: DeserializeOwned>(&self, table: &str, query: &[(&str, &str)]) -> Result<Vec<T>> {
        let response = self
            .agent
            .get(format!("{}/{table}", self.base))
            .query_pairs(query.iter().copied())
            .header("apikey", &self.anon_key)
            .header("Authorization", &format!("Bearer {}", self.access_token))
            .call()
            .map_err(offline)?;
        let body = read(response, table)?;
        serde_json::from_str(&body).with_context(|| format!("unexpected {table} response"))
    }

    fn insert(&self, table: &str, row: &Value) -> Result<()> {
        let response = self
            .agent
            .post(format!("{}/{table}", self.base))
            .header("apikey", &self.anon_key)
            .header("Authorization", &format!("Bearer {}", self.access_token))
            .header("Prefer", "return=minimal")
            .send_json(row)
            .map_err(offline)?;
        read(response, table).map(drop)
    }

    fn patch(&self, table: &str, query: &[(&str, &str)], changes: &Value) -> Result<()> {
        let response = self
            .agent
            .patch(format!("{}/{table}", self.base))
            .query_pairs(query.iter().copied())
            .header("apikey", &self.anon_key)
            .header("Authorization", &format!("Bearer {}", self.access_token))
            .header("Prefer", "return=minimal")
            .send_json(changes)
            .map_err(offline)?;
        read(response, table).map(drop)
    }
}

fn offline(err: ureq::Error) -> anyhow::Error {
    anyhow::Error::new(err).context("could not reach Supabase; check your network and try again")
}

fn read(response: ureq::http::Response<ureq::Body>, table: &str) -> Result<String> {
    let status = response.status().as_u16();
    let body = response.into_body().read_to_string().unwrap_or_default();
    if (200..300).contains(&status) {
        return Ok(body);
    }
    bail!("{}", rest_error(table, status, &body));
}

fn rest_error(table: &str, status: u16, body: &str) -> String {
    let json: Value = serde_json::from_str(body).unwrap_or(Value::Null);
    let message = ["message", "msg", "error"]
        .iter()
        .find_map(|key| json.get(key).and_then(Value::as_str))
        .unwrap_or("request failed");
    if status == 401 {
        return format!("Supabase rejected the session: {message} (HTTP 401); run `teseo login`");
    }
    format!("Supabase rejected the {table} request: {message} (HTTP {status})")
}

const FEATURE_COLUMNS: &str =
    "id,project_id,title,slug,stage,repo_path,branch,created_at,stage_changed_at";

#[derive(Deserialize)]
struct Id {
    id: String,
}

impl Store for Rest {
    fn projects_for_repo(&mut self, repo_name: &str) -> Result<Vec<Project>> {
        let filter = format!("eq.{repo_name}");
        self.get(
            "projects",
            &[
                ("select", "id,name,repo_name"),
                ("repo_name", &filter),
                ("archived_at", "is.null"),
            ],
        )
    }

    fn projects(&mut self) -> Result<Vec<Project>> {
        self.get(
            "projects",
            &[
                ("select", "id,name,repo_name"),
                ("archived_at", "is.null"),
                ("order", "name.asc"),
            ],
        )
    }

    fn features(&mut self, project_ids: &[String]) -> Result<Vec<Feature>> {
        if project_ids.is_empty() {
            return Ok(Vec::new());
        }
        let filter = format!("in.({})", project_ids.join(","));
        self.get(
            "features",
            &[
                ("select", FEATURE_COLUMNS),
                ("project_id", &filter),
                ("order", "stage_changed_at.desc"),
            ],
        )
    }

    fn update_feature(&mut self, id: &str, changes: &Value) -> Result<()> {
        let filter = format!("eq.{id}");
        self.patch("features", &[("id", &filter)], changes)
    }

    fn insert(&mut self, table: &str, row: &Value) -> Result<()> {
        Rest::insert(self, table, row)
    }

    fn open_testing(&mut self, feature_id: &str) -> Result<Vec<TestingSession>> {
        let filter = format!("eq.{feature_id}");
        self.get(
            "testing_sessions",
            &[
                ("select", "id,feature_id,started_at"),
                ("feature_id", &filter),
                ("ended_at", "is.null"),
                ("order", "started_at.asc"),
            ],
        )
    }

    fn end_testing(&mut self, feature_id: &str, at: &str) -> Result<()> {
        let filter = format!("eq.{feature_id}");
        self.patch(
            "testing_sessions",
            &[("feature_id", &filter), ("ended_at", "is.null")],
            &json!({ "ended_at": at }),
        )
    }

    fn unlink_others(&mut self, repo_path: &str, branch: &str, keep_id: &str) -> Result<()> {
        let repo = format!("eq.{repo_path}");
        let branch = format!("eq.{branch}");
        let keep = format!("neq.{keep_id}");
        // Only clear rows that exist, so an empty match sends no write the user can't see.
        let linked: Vec<Id> = self.get(
            "features",
            &[
                ("select", "id"),
                ("repo_path", &repo),
                ("branch", &branch),
                ("id", &keep),
            ],
        )?;
        for row in linked {
            self.update_feature(&row.id, &json!({ "branch": Value::Null }))?;
        }
        Ok(())
    }
}

impl Rest {
    /// Inserts rows, ignoring any whose id already exists (deterministic ids make
    /// a retried or concurrent sync harmless).
    fn post_rows(&self, table: &str, rows: &[Value]) -> Result<()> {
        self.post_rows_resolving(table, rows, "ignore-duplicates")
    }

    /// Inserts rows, updating the ones whose id already exists.
    pub fn merge_rows(&self, table: &str, rows: &[Value]) -> Result<()> {
        self.post_rows_resolving(table, rows, "merge-duplicates")
    }

    fn post_rows_resolving(&self, table: &str, rows: &[Value], resolution: &str) -> Result<()> {
        let response = self
            .agent
            .post(format!("{}/{table}?on_conflict=id", self.base))
            .header("apikey", &self.anon_key)
            .header("Authorization", &format!("Bearer {}", self.access_token))
            .header("Prefer", &format!("resolution={resolution},return=minimal"))
            .send_json(rows)
            .map_err(offline)?;
        read(response, table).map(|_| ())
    }
}

impl LinkStore for Rest {
    fn projects(&mut self) -> Result<Vec<LinkProject>> {
        self.get(
            "projects",
            &[
                ("select", "id,name,repo_name,repo_key,default_branch,hidden"),
                ("archived_at", "is.null"),
            ],
        )
    }

    fn features(&mut self, project_ids: &[String]) -> Result<Vec<LinkFeature>> {
        if project_ids.is_empty() {
            return Ok(Vec::new());
        }
        let filter = format!("in.({})", project_ids.join(","));
        self.get(
            "features",
            &[
                (
                    "select",
                    "id,project_id,slug,stage,repo_path,branch,title_generated,created_at,stage_changed_at,done_ref",
                ),
                ("project_id", &filter),
            ],
        )
    }

    fn branches(&mut self, project_ids: &[String]) -> Result<Vec<LinkBranch>> {
        if project_ids.is_empty() {
            return Ok(Vec::new());
        }
        let filter = format!("in.({})", project_ids.join(","));
        self.get(
            "feature_branches",
            &[
                ("select", "project_id,branch,feature_id"),
                ("project_id", &filter),
            ],
        )
    }

    fn upsert_rows(&mut self, table: &str, rows: &[Value]) -> Result<()> {
        self.post_rows(table, rows)
    }

    fn patch_row(&mut self, table: &str, id: &str, changes: &Value) -> Result<()> {
        let filter = format!("eq.{id}");
        Rest::patch(self, table, &[("id", &filter)], changes)
    }
}

impl PrStore for Rest {
    fn pull_requests(&mut self, project_ids: &[String]) -> Result<Vec<StoredPr>> {
        if project_ids.is_empty() {
            return Ok(Vec::new());
        }
        let filter = format!("in.({})", project_ids.join(","));
        self.get(
            "pull_requests",
            &[
                (
                    "select",
                    "id,updated_at,project_id,number,title,state,head_branch,merged_at,url",
                ),
                ("project_id", &filter),
            ],
        )
    }

    fn update_rows(&mut self, table: &str, rows: &[Value]) -> Result<()> {
        self.merge_rows(table, rows)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn explains_rest_errors() {
        let msg = rest_error("features", 401, r#"{"message":"JWT expired"}"#);
        assert!(msg.contains("JWT expired") && msg.contains("teseo login"));
        let msg = rest_error("features", 400, r#"{"message":"bad column"}"#);
        assert_eq!(
            msg,
            "Supabase rejected the features request: bad column (HTTP 400)"
        );
        assert!(rest_error("projects", 502, "<html>").contains("HTTP 502"));
    }
}
