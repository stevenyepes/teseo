//! The GitHub PR poller in `teseo sync` (V2.12, contract "Pull requests" in `docs/TASKS-v2.md`).
//!
//! After events upload, sync lists the recent PRs of every GitHub project, keeps the ones on
//! Steven's branches, and upserts `pull_requests` plus the `pr_events` of their history. Ids
//! are UUID v5 of stable names, so two machines (or a retried poll) write the same rows.
//!
//! Which PRs: updated in the last 14 days, and either on a branch that already has a feature
//! (agent work linked it) or open and authored by the token's user (a cloud agent that never
//! ran a hook). Other people's open PRs, such as dependency bots, are left out.
//!
//! When it reads: the timeline of a PR whose `updated_at` changed since the stored row, and of
//! every open PR, since a check run finishing doesn't change `updated_at`. A changed PR is also
//! read once from `/pulls/{n}` for its size, `merge_commit_sha` and the PR it reverts (I.6).
//! Bodies are read for the revert rule and never stored.
//!
//! Merged work moves on by itself (V2.20): see `finish_merged`.

use std::collections::{BTreeMap, BTreeSet};

use anyhow::{Context, Result};
use serde::Deserialize;
use serde_json::{Value, json};
use time::format_description::well_known::Rfc3339;
use time::{Duration, OffsetDateTime};
use uuid::Uuid;

use crate::github::GitHub;
use crate::link::{self, LinkStore, NAMESPACE};

/// PRs not updated for this long are not polled.
const RECENT: Duration = Duration::days(14);
/// A head commit with no check runs this long after the push counts as passed.
const NO_CHECKS_GRACE: Duration = Duration::minutes(10);
const PAGE_SIZE: usize = 50;
const MAX_PAGES: usize = 10;

pub fn pull_request_id(project_id: &str, number: i64) -> Uuid {
    Uuid::new_v5(&NAMESPACE, format!("pr:{project_id}:{number}").as_bytes())
}

pub fn pr_event_id(pull_request_id: &str, kind: &str, occurred_at: &str) -> Uuid {
    Uuid::new_v5(
        &NAMESPACE,
        format!("pr_event:{pull_request_id}:{kind}:{occurred_at}").as_bytes(),
    )
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct StoredPr {
    pub id: String,
    pub updated_at: String,
    #[serde(default)]
    pub project_id: Option<String>,
    #[serde(default)]
    pub number: Option<i64>,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub state: Option<String>,
    #[serde(default)]
    pub head_branch: Option<String>,
    #[serde(default)]
    pub merged_at: Option<String>,
    #[serde(default)]
    pub url: Option<String>,
}

/// The linking tables plus `pull_requests`; `Rest` in production.
pub trait PrStore: LinkStore {
    fn pull_requests(&mut self, project_ids: &[String]) -> Result<Vec<StoredPr>>;
    /// Inserts rows, updating the ones whose id already exists.
    fn update_rows(&mut self, table: &str, rows: &[Value]) -> Result<()>;
}

#[derive(Debug, Default, PartialEq)]
pub struct PollReport {
    /// PR rows written (new or changed).
    pub pull_requests: usize,
    pub events: usize,
    /// Features created for PR branches that had none.
    pub features_created: usize,
    /// Features named after their branch that took their PR's title.
    pub renamed: usize,
    /// Features moved to Done because their pull request merged.
    pub finished: usize,
    /// Repos skipped because GitHub refused or failed, with the reason.
    pub skipped: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
struct Pull {
    html_url: String,
    number: i64,
    state: String,
    title: String,
    #[serde(default)]
    user: Option<User>,
    created_at: String,
    updated_at: String,
    #[serde(default)]
    closed_at: Option<String>,
    #[serde(default)]
    merged_at: Option<String>,
    #[serde(default)]
    draft: bool,
    head: Ref,
    base: Ref,
}

#[derive(Debug, Clone, Deserialize)]
struct User {
    login: String,
}

#[derive(Debug, Clone, Deserialize)]
struct Ref {
    #[serde(rename = "ref")]
    name: String,
    #[serde(default)]
    sha: Option<String>,
}

impl Pull {
    fn author(&self) -> Option<&str> {
        self.user.as_ref().map(|u| u.login.as_str())
    }

    fn state(&self) -> &'static str {
        if self.merged_at.is_some() {
            "merged"
        } else if self.state == "closed" {
            "closed"
        } else {
            "open"
        }
    }
}

/// The fields of `GET /repos/{owner}/{repo}/pulls/{n}` that the list leaves out.
#[derive(Debug, Clone, Default, Deserialize)]
struct PullDetail {
    /// Read for the revert rule, never stored.
    #[serde(default)]
    body: Option<String>,
    #[serde(default)]
    additions: Option<i64>,
    #[serde(default)]
    deletions: Option<i64>,
    #[serde(default)]
    changed_files: Option<i64>,
    #[serde(default)]
    commits: Option<i64>,
    #[serde(default)]
    review_comments: Option<i64>,
    #[serde(default)]
    merge_commit_sha: Option<String>,
}

/// One finished or running check on the head commit.
#[derive(Debug, Clone, PartialEq)]
struct Check {
    completed: bool,
    failed: bool,
    completed_at: Option<OffsetDateTime>,
}

/// One `pr_events` row before it gets its id.
#[derive(Debug, Clone, PartialEq)]
struct PrEvent {
    kind: &'static str,
    actor: Option<String>,
    occurred_at: String,
}

/// Polls every GitHub project. Errors for one repo are reported in `skipped` and never stop
/// the others; only a failure to read or write Teseo's own tables is an error.
pub fn poll(
    store: &mut impl PrStore,
    github: &mut impl GitHub,
    owner_id: &str,
    now: OffsetDateTime,
) -> Result<PollReport> {
    let mut report = PollReport::default();
    let projects: Vec<_> = store
        .projects()?
        .into_iter()
        .filter(|p| !p.hidden)
        .filter_map(|p| {
            let repo = p
                .repo_key
                .as_deref()?
                .strip_prefix("github.com/")?
                .to_owned();
            Some((p, repo))
        })
        .collect();
    if projects.is_empty() {
        return Ok(report);
    }
    let me = github
        .login()
        .context("asking GitHub who the token belongs to")?;
    let ids: Vec<String> = projects.iter().map(|(p, _)| p.id.clone()).collect();
    let features = store.features(&ids)?;
    let branches = store.branches(&ids)?;
    let stored_prs = store.pull_requests(&ids)?;
    let stored: BTreeMap<&str, &str> = stored_prs
        .iter()
        .map(|pr| (pr.id.as_str(), pr.updated_at.as_str()))
        .collect();
    let now_text = format_time(now);
    let cutoff = now - RECENT;

    // Changed PRs, with their size and revert, and unchanged open PRs, without: PostgREST wants
    // the same keys on every row of one request, and leaving the keys out keeps stored values.
    let mut rows = Vec::new();
    let mut refreshed = Vec::new();
    let mut events = Vec::new();
    // (project index, PR) for every PR kept, to link branches and rename features.
    let mut kept: Vec<(usize, Pull)> = Vec::new();
    for (index, (project, repo)) in projects.iter().enumerate() {
        let pulls = match list_pulls(github, repo, cutoff) {
            Ok(pulls) => pulls,
            Err(err) => {
                report.skipped.push(format!("{repo}: {err:#}"));
                continue;
            }
        };
        // Every PR title in the project, for the `Revert "<title>"` rule.
        let mut titles: BTreeMap<i64, &str> = stored_prs
            .iter()
            .filter(|pr| pr.project_id.as_deref() == Some(project.id.as_str()))
            .filter_map(|pr| Some((pr.number?, pr.title.as_deref()?)))
            .collect();
        titles.extend(pulls.iter().map(|p| (p.number, p.title.as_str())));
        let mut project_rows = Vec::new();
        for pull in &pulls {
            let branch = pull.head.name.as_str();
            let has_feature = branches
                .iter()
                .any(|b| b.project_id == project.id && b.branch == branch)
                || features
                    .iter()
                    .any(|f| f.project_id == project.id && f.branch.as_deref() == Some(branch));
            let mine_and_open = pull.state() == "open" && pull.author() == Some(me.as_str());
            if !has_feature && !mine_and_open {
                continue;
            }
            let id = pull_request_id(&project.id, pull.number).to_string();
            let changed = stored
                .get(id.as_str())
                .is_none_or(|at| parse_time(at) != parse_time(&pull.updated_at));
            if changed || pull.state() == "open" {
                let detail = if changed {
                    read_detail(github, repo, pull.number).map(Some)
                } else {
                    Ok(None)
                };
                match detail.and_then(|d| Ok((d, pull_events(github, repo, pull, now)?))) {
                    Ok((detail, history)) => {
                        events.extend(history.into_iter().map(|e| {
                            json!({
                                "id": pr_event_id(&id, e.kind, &e.occurred_at).to_string(),
                                "pull_request_id": id,
                                "kind": e.kind,
                                "actor": e.actor,
                                "occurred_at": e.occurred_at,
                            })
                        }));
                        let mut row = pull_request_row(&id, &project.id, pull, &now_text);
                        match detail {
                            Some(detail) => {
                                let reverts = reverts_number(repo, pull, &detail, &titles);
                                add_detail(&mut row, pull, &detail, reverts);
                                project_rows.push(row);
                            }
                            None => refreshed.push(row),
                        }
                    }
                    Err(err) => report
                        .skipped
                        .push(format!("{repo}#{}: {err:#}", pull.number)),
                }
            }
            kept.push((index, pull.clone()));
        }
        rows.extend(project_rows);
    }

    // PRs on branches no hook reported get a feature through the V2.4 rules.
    let unlinked: BTreeSet<(String, String)> = kept
        .iter()
        .filter(|(index, pull)| {
            let project = &projects[*index].0;
            !branches
                .iter()
                .any(|b| b.project_id == project.id && b.branch == pull.head.name)
        })
        .filter_map(|(index, pull)| {
            let key = projects[*index].0.repo_key.clone()?;
            Some((key, pull.head.name.clone()))
        })
        .collect();
    if !unlinked.is_empty() {
        let unlinked: Vec<_> = unlinked.into_iter().collect();
        let linked = link::link_branches(&unlinked, store, owner_id, &now_text)?;
        report.features_created = linked.features_created;
    }

    for batch in [&rows, &refreshed] {
        if !batch.is_empty() {
            store.update_rows("pull_requests", batch)?;
            report.pull_requests += batch.len();
        }
    }
    if !events.is_empty() {
        store.upsert_rows("pr_events", &events)?;
        report.events = events.len();
    }

    // A feature still named after its branch takes its newest PR's title.
    let features = store.features(&ids)?;
    let branches = store.branches(&ids)?;
    kept.sort_by_key(|(_, pull)| std::cmp::Reverse(parse_time(&pull.created_at)));
    let mut renamed = BTreeSet::new();
    for (index, pull) in &kept {
        let project = &projects[*index].0;
        let feature_id = branches
            .iter()
            .find(|b| b.project_id == project.id && b.branch == pull.head.name)
            .map(|b| b.feature_id.clone())
            .or_else(|| {
                features
                    .iter()
                    .find(|f| {
                        f.project_id == project.id && f.branch.as_deref() == Some(&pull.head.name)
                    })
                    .map(|f| f.id.clone())
            });
        let Some(feature) = feature_id.and_then(|id| features.iter().find(|f| f.id == id)) else {
            continue;
        };
        let title = feature_title(&pull.title);
        if feature.title_generated && !title.is_empty() && renamed.insert(feature.id.clone()) {
            store.patch_row(
                "features",
                &feature.id,
                &json!({ "title": title, "title_generated": false }),
            )?;
        }
    }
    report.renamed = renamed.len();
    report.finished = finish_merged(store, &ids, &features, &branches, owner_id)?;
    Ok(report)
}

/// Moves features whose pull request merged to Done, dated at the merge, and returns how many.
///
/// Only from Discovery or Orchestrating: a feature in Testing is being checked by hand, so it
/// stays until Steven finishes it. Not while another PR of the feature is open. And not when
/// its stage changed after the merge: that move, or undoing this one, was Steven's decision.
/// A feature still in the stage it was created in is the exception, because sync can create
/// it after its PR already merged; its move is dated at the creation, never before it.
fn finish_merged(
    store: &mut impl PrStore,
    project_ids: &[String],
    features: &[link::LinkFeature],
    branches: &[link::LinkBranch],
    owner_id: &str,
) -> Result<usize> {
    let time = |text: &Option<String>| text.as_deref().and_then(parse_time);
    let prs = store.pull_requests(project_ids)?;
    let mut finished = 0;
    for feature in features {
        if !matches!(feature.stage.as_str(), "discovery" | "orchestrating") {
            continue;
        }
        let own: Vec<&StoredPr> = prs
            .iter()
            .filter(|pr| {
                pr.project_id.as_deref() == Some(feature.project_id.as_str())
                    && pr.head_branch.as_deref().is_some_and(|head| {
                        // The same rule as the engine: a branch link wins over a v1 branch.
                        match branches
                            .iter()
                            .find(|b| b.project_id == feature.project_id && b.branch == head)
                        {
                            Some(link) => link.feature_id == feature.id,
                            None => feature.branch.as_deref() == Some(head),
                        }
                    })
            })
            .collect();
        if own.iter().any(|pr| pr.state.as_deref() == Some("open")) {
            continue;
        }
        let Some((merged_at, pr)) = own
            .iter()
            .filter(|pr| pr.state.as_deref() == Some("merged"))
            .filter_map(|pr| Some((time(&pr.merged_at)?, pr)))
            .max_by_key(|(at, _)| *at)
        else {
            continue;
        };
        let Some(changed_at) = time(&feature.stage_changed_at) else {
            continue;
        };
        let never_moved = time(&feature.created_at) == Some(changed_at);
        if changed_at > merged_at && !never_moved {
            continue;
        }
        let done_at = format_time(merged_at.max(changed_at));
        let id = Uuid::new_v5(
            &NAMESPACE,
            format!("stage:{owner_id}:{}:{}:done", feature.id, pr.id).as_bytes(),
        );
        // The history first: a retry after a failure here writes the same id again.
        store.upsert_rows(
            "feature_stage_changes",
            &[json!({
                "id": id.to_string(),
                "feature_id": feature.id,
                "from_stage": feature.stage,
                "to_stage": "done",
                "changed_at": done_at,
            })],
        )?;
        let mut changes = json!({ "stage": "done", "stage_changed_at": done_at });
        if feature.done_ref.is_none() {
            changes["done_ref"] = json!(pr.url);
        }
        store.patch_row("features", &feature.id, &changes)?;
        finished += 1;
    }
    Ok(finished)
}

/// A PR title as a feature title: without a conventional commit prefix (`feat(app): `), first
/// letter capitalised. "feat(cli): record agent tasks" is "Record agent tasks".
fn feature_title(pr_title: &str) -> String {
    let title = pr_title.trim();
    let rest = title
        .split_once(": ")
        .filter(|(prefix, rest)| {
            let kind = prefix.split('(').next().unwrap_or("").trim_end_matches('!');
            !rest.trim().is_empty()
                && !kind.is_empty()
                && kind.chars().all(|c| c.is_ascii_lowercase())
                && prefix.len() <= 30
                && !prefix.contains(' ')
        })
        .map_or(title, |(_, rest)| rest.trim());
    let mut chars = rest.chars();
    match chars.next() {
        Some(first) => first.to_uppercase().chain(chars).collect(),
        None => String::new(),
    }
}

/// The repo's PRs updated since `cutoff`, newest first.
fn list_pulls(github: &mut impl GitHub, repo: &str, cutoff: OffsetDateTime) -> Result<Vec<Pull>> {
    let mut pulls = Vec::new();
    for page in 1..=MAX_PAGES {
        let path = format!(
            "/repos/{repo}/pulls?state=all&sort=updated&direction=desc&per_page={PAGE_SIZE}&page={page}"
        );
        let batch: Vec<Pull> = serde_json::from_value(github.get(&path)?)
            .with_context(|| format!("unexpected answer for {path}"))?;
        let full = batch.len() == PAGE_SIZE;
        let mut reached_cutoff = false;
        for pull in batch {
            if parse_time(&pull.updated_at).is_none_or(|at| at < cutoff) {
                reached_cutoff = true;
                break;
            }
            pulls.push(pull);
        }
        if reached_cutoff || !full {
            break;
        }
    }
    Ok(pulls)
}

/// The PR itself, for what the list leaves out.
fn read_detail(github: &mut impl GitHub, repo: &str, number: i64) -> Result<PullDetail> {
    let path = format!("/repos/{repo}/pulls/{number}");
    serde_json::from_value(github.get(&path)?)
        .with_context(|| format!("unexpected answer for {path}"))
}

/// The number of the PR this one reverts: `Reverts {owner}/{repo}#N` in the body (GitHub's
/// revert button writes it), else a `Revert "<title>"` title when exactly one other PR in the
/// project has that title.
fn reverts_number(
    repo: &str,
    pull: &Pull,
    detail: &PullDetail,
    titles: &BTreeMap<i64, &str>,
) -> Option<i64> {
    if let Some(n) = detail
        .body
        .as_deref()
        .and_then(|body| reverts_from_body(repo, pull.number, body))
    {
        return Some(n);
    }
    let reverted = pull
        .title
        .trim()
        .strip_prefix("Revert \"")?
        .strip_suffix('"')?;
    let mut matches = titles
        .iter()
        .filter(|(n, title)| **n != pull.number && title.trim() == reverted)
        .map(|(n, _)| *n);
    match (matches.next(), matches.next()) {
        (Some(n), None) => Some(n),
        _ => None,
    }
}

/// `N` from the first `Reverts {repo}#N` in a body, ignoring case in the repo name.
fn reverts_from_body(repo: &str, number: i64, body: &str) -> Option<i64> {
    // ASCII lowercasing keeps byte offsets, so slices of `lower` line up with the needle.
    let lower = body.to_ascii_lowercase();
    let needle = format!("reverts {}#", repo.to_ascii_lowercase());
    lower.match_indices(&needle).find_map(|(start, found)| {
        let boundary = lower[..start]
            .chars()
            .next_back()
            .is_none_or(|c| !c.is_alphanumeric());
        let rest = &lower[start + found.len()..];
        let digits = &rest[..rest
            .find(|c: char| !c.is_ascii_digit())
            .unwrap_or(rest.len())];
        let followed = rest[digits.len()..]
            .chars()
            .next()
            .is_none_or(|c| !c.is_alphanumeric());
        let n: i64 = digits.parse().ok()?;
        (boundary && followed && n > 0 && n != number).then_some(n)
    })
}

/// Adds the size, merge commit and revert to a changed PR's row. Counts below zero and a
/// `merge_commit_sha` that is not 40 hex chars are left null; so is the sha of an unmerged PR,
/// which GitHub fills with a test merge that changes on every push.
fn add_detail(row: &mut Value, pull: &Pull, detail: &PullDetail, reverts: Option<i64>) {
    let count = |n: Option<i64>| n.filter(|n| *n >= 0);
    let sha = detail.merge_commit_sha.as_deref().filter(|sha| {
        pull.merged_at.is_some()
            && sha.len() == 40
            && sha.chars().all(|c| matches!(c, '0'..='9' | 'a'..='f'))
    });
    let Value::Object(row) = row else { return };
    row.insert("additions".into(), json!(count(detail.additions)));
    row.insert("deletions".into(), json!(count(detail.deletions)));
    row.insert("changed_files".into(), json!(count(detail.changed_files)));
    row.insert("commits".into(), json!(count(detail.commits)));
    row.insert(
        "review_comments".into(),
        json!(count(detail.review_comments)),
    );
    row.insert("merge_commit_sha".into(), json!(sha));
    row.insert("reverts_number".into(), json!(reverts));
}

/// A PR's history: its timeline and the state of its head commit's checks.
fn pull_events(
    github: &mut impl GitHub,
    repo: &str,
    pull: &Pull,
    now: OffsetDateTime,
) -> Result<Vec<PrEvent>> {
    let mut timeline = Vec::new();
    for page in 1..=MAX_PAGES {
        let path = format!(
            "/repos/{repo}/issues/{}/timeline?per_page=100&page={page}",
            pull.number
        );
        let Value::Array(items) = github.get(&path)? else {
            anyhow::bail!("unexpected answer for {path}");
        };
        let full = items.len() == 100;
        timeline.extend(items);
        if !full {
            break;
        }
    }
    let mut events = timeline_events(pull, &timeline);
    let checks = pull
        .head
        .sha
        .as_deref()
        .and_then(|sha| read_checks(github, repo, sha));
    if let Some(checks) = checks {
        let last_push = last_push(pull, &timeline);
        events.extend(checks_event(&checks, last_push, now));
    }
    Ok(events)
}

/// Contract kinds from GitHub's issue timeline, plus `opened` from the PR itself. Only
/// kinds, logins and times: comment and review bodies are never read.
fn timeline_events(pull: &Pull, timeline: &[Value]) -> Vec<PrEvent> {
    let mut events = Vec::new();
    if let Some(at) = normalise(&pull.created_at) {
        events.push(PrEvent {
            kind: "opened",
            actor: pull.author().map(str::to_owned),
            occurred_at: at,
        });
    }
    let login =
        |item: &Value, field: &str| item.get(field)?.get("login")?.as_str().map(str::to_owned);
    for item in timeline {
        let event = item.get("event").and_then(Value::as_str).unwrap_or("");
        let kind = match event {
            "ready_for_review" => "ready",
            "convert_to_draft" => "converted_to_draft",
            "review_requested" => "review_requested",
            "merged" => "merged",
            // A merge closes the PR too; the merge says it all.
            "closed" if pull.merged_at.is_some() => continue,
            "closed" => "closed",
            "reopened" => "reopened",
            "reviewed" => match item.get("state").and_then(Value::as_str) {
                Some("approved") => "approved",
                Some("changes_requested") => "changes_requested",
                Some("commented") => "commented",
                _ => continue,
            },
            _ => continue,
        };
        let (at, actor) = if event == "reviewed" {
            (item.get("submitted_at"), login(item, "user"))
        } else {
            (item.get("created_at"), login(item, "actor"))
        };
        let Some(at) = at.and_then(Value::as_str).and_then(normalise) else {
            continue;
        };
        events.push(PrEvent {
            kind,
            actor,
            occurred_at: at,
        });
    }
    events
}

/// When the head last moved: the newest commit or force push in the timeline.
fn last_push(pull: &Pull, timeline: &[Value]) -> Option<OffsetDateTime> {
    timeline
        .iter()
        .filter_map(|item| match item.get("event").and_then(Value::as_str) {
            Some("committed") => item.get("committer")?.get("date")?.as_str(),
            Some("head_ref_force_pushed") => item.get("created_at")?.as_str(),
            _ => None,
        })
        .filter_map(parse_time)
        .max()
        .or_else(|| parse_time(&pull.created_at))
}

/// The head commit's checks: check runs, else (for tokens that can't read checks, such as
/// fine-grained ones) GitHub Actions runs. `None` when neither can be read.
fn read_checks(github: &mut impl GitHub, repo: &str, sha: &str) -> Option<Vec<Check>> {
    let failed = |conclusion: Option<&str>| {
        matches!(
            conclusion,
            Some("failure" | "timed_out" | "cancelled" | "action_required" | "startup_failure")
        )
    };
    let read = |runs: &Value, finished_at: &str| -> Option<Vec<Check>> {
        Some(
            runs.as_array()?
                .iter()
                .map(|run| {
                    let completed = run.get("status").and_then(Value::as_str) == Some("completed");
                    Check {
                        completed,
                        failed: completed && failed(run.get("conclusion").and_then(Value::as_str)),
                        completed_at: run
                            .get(finished_at)
                            .and_then(Value::as_str)
                            .and_then(parse_time),
                    }
                })
                .collect(),
        )
    };
    if let Ok(answer) = github.get(&format!(
        "/repos/{repo}/commits/{sha}/check-runs?per_page=100"
    )) {
        return read(answer.get("check_runs")?, "completed_at");
    }
    let answer = github
        .get(&format!(
            "/repos/{repo}/actions/runs?head_sha={sha}&per_page=100"
        ))
        .ok()?;
    read(answer.get("workflow_runs")?, "updated_at")
}

/// `checks_failed` once one check failed, `checks_passed` once all finished cleanly, or once
/// [`NO_CHECKS_GRACE`] has passed since the last push with no checks at all.
fn checks_event(
    checks: &[Check],
    last_push: Option<OffsetDateTime>,
    now: OffsetDateTime,
) -> Option<PrEvent> {
    let latest =
        |checks: &mut dyn Iterator<Item = &Check>| checks.filter_map(|c| c.completed_at).max();
    let (kind, at) = if checks.is_empty() {
        let at = last_push? + NO_CHECKS_GRACE;
        if at > now {
            return None;
        }
        ("checks_passed", at)
    } else if checks.iter().any(|c| c.failed) {
        (
            "checks_failed",
            latest(&mut checks.iter().filter(|c| c.failed))?,
        )
    } else if checks.iter().all(|c| c.completed) {
        ("checks_passed", latest(&mut checks.iter())?)
    } else {
        return None;
    };
    Some(PrEvent {
        kind,
        actor: None,
        occurred_at: format_time(at),
    })
}

fn pull_request_row(id: &str, project_id: &str, pull: &Pull, now: &str) -> Value {
    json!({
        "id": id,
        "project_id": project_id,
        "provider": "github",
        "number": pull.number,
        "url": pull.html_url,
        "title": pull.title,
        "head_branch": pull.head.name,
        "base_branch": pull.base.name,
        "author": pull.author(),
        "state": pull.state(),
        "is_draft": pull.draft,
        "created_at": normalise(&pull.created_at),
        "updated_at": normalise(&pull.updated_at),
        "merged_at": pull.merged_at.as_deref().and_then(normalise),
        "closed_at": pull.closed_at.as_deref().and_then(normalise),
        "polled_at": now,
    })
}

fn parse_time(text: &str) -> Option<OffsetDateTime> {
    OffsetDateTime::parse(text, &Rfc3339).ok()
}

/// RFC 3339 UTC with whole seconds, the form the event ids are made from.
fn format_time(at: OffsetDateTime) -> String {
    at.to_offset(time::UtcOffset::UTC)
        .replace_nanosecond(0)
        .unwrap_or(at)
        .format(&Rfc3339)
        .unwrap_or_default()
}

fn normalise(text: &str) -> Option<String> {
    parse_time(text).map(format_time)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::github::tests::{Recorded, fixture};
    use crate::link::{LinkBranch, LinkFeature, LinkProject};

    const OWNER: &str = "00000000-0000-0000-0000-000000000001";
    const PROJECT: &str = "11111111-1111-4111-8111-111111111111";
    const REPO: &str = "stevenyepes/teseo";

    fn at(text: &str) -> OffsetDateTime {
        parse_time(text).unwrap()
    }

    /// An in-memory Supabase that applies writes, so later reads see them.
    #[derive(Default)]
    struct Memory {
        projects: Vec<LinkProject>,
        features: Vec<LinkFeature>,
        branches: Vec<LinkBranch>,
        prs: BTreeMap<String, Value>,
        pr_events: BTreeMap<String, Value>,
        patches: Vec<(String, String, Value)>,
        stage_changes: Vec<Value>,
    }

    impl LinkStore for Memory {
        fn projects(&mut self) -> Result<Vec<LinkProject>> {
            Ok(self.projects.clone())
        }
        fn features(&mut self, _: &[String]) -> Result<Vec<LinkFeature>> {
            Ok(self.features.clone())
        }
        fn branches(&mut self, _: &[String]) -> Result<Vec<LinkBranch>> {
            Ok(self.branches.clone())
        }
        fn upsert_rows(&mut self, table: &str, rows: &[Value]) -> Result<()> {
            for row in rows {
                let id = row["id"].as_str().unwrap().to_owned();
                match table {
                    "features" => self.features.push(serde_json::from_value(row.clone())?),
                    "feature_branches" => self.branches.push(serde_json::from_value(row.clone())?),
                    "feature_stage_changes" => self.stage_changes.push(row.clone()),
                    "pr_events" => {
                        self.pr_events.entry(id).or_insert_with(|| row.clone());
                    }
                    _ => {}
                }
            }
            Ok(())
        }
        fn patch_row(&mut self, table: &str, id: &str, changes: &Value) -> Result<()> {
            if let Some(f) = self.features.iter_mut().find(|f| f.id == id)
                && changes["title_generated"] == false
            {
                f.title_generated = false;
            }
            if let Some(f) = self.features.iter_mut().find(|f| f.id == id)
                && let Some(stage) = changes["stage"].as_str()
            {
                f.stage = stage.to_owned();
                f.stage_changed_at = changes["stage_changed_at"].as_str().map(str::to_owned);
            }
            self.patches
                .push((table.to_owned(), id.to_owned(), changes.clone()));
            Ok(())
        }
    }

    impl PrStore for Memory {
        fn pull_requests(&mut self, _: &[String]) -> Result<Vec<StoredPr>> {
            Ok(self
                .prs
                .values()
                .map(|row| serde_json::from_value(row.clone()).unwrap())
                .collect())
        }
        /// Like PostgREST's merge-duplicates: every row of a request has the same keys, and
        /// keys a row leaves out keep their stored values.
        fn update_rows(&mut self, table: &str, rows: &[Value]) -> Result<()> {
            assert_eq!(table, "pull_requests");
            let keys =
                |row: &Value| -> Vec<String> { row.as_object().unwrap().keys().cloned().collect() };
            for row in rows {
                assert_eq!(keys(row), keys(&rows[0]), "PostgREST wants matching keys");
                let id = row["id"].as_str().unwrap().to_owned();
                let stored = self.prs.entry(id).or_insert_with(|| json!({}));
                for (key, value) in row.as_object().unwrap() {
                    stored[key] = value.clone();
                }
            }
            Ok(())
        }
    }

    fn store() -> Memory {
        Memory {
            projects: vec![LinkProject {
                id: PROJECT.into(),
                name: "teseo".into(),
                repo_name: Some("teseo".into()),
                repo_key: Some("github.com/stevenyepes/teseo".into()),
                default_branch: Some("main".into()),
                hidden: false,
            }],
            ..Memory::default()
        }
    }

    fn feature(id: &str, branch: &str, title_generated: bool, store: &mut Memory) {
        store.features.push(LinkFeature {
            id: id.into(),
            project_id: PROJECT.into(),
            slug: None,
            stage: "orchestrating".into(),
            repo_path: None,
            branch: None,
            title_generated,
            created_at: None,
            stage_changed_at: None,
            done_ref: None,
        });
        store.branches.push(LinkBranch {
            project_id: PROJECT.into(),
            branch: branch.into(),
            feature_id: id.into(),
        });
    }

    fn pulls_path(page: usize) -> String {
        format!("/repos/{REPO}/pulls?state=all&sort=updated&direction=desc&per_page=50&page={page}")
    }

    fn timeline_path(n: i64) -> String {
        format!("/repos/{REPO}/issues/{n}/timeline?per_page=100&page=1")
    }

    fn detail_path(n: i64) -> String {
        format!("/repos/{REPO}/pulls/{n}")
    }

    /// A hand-made `/pulls/{n}` answer for an open PR.
    fn open_detail(n: i64) -> Value {
        json!({
            "number": n, "state": "open", "body": null,
            "merge_commit_sha": "5326cea64c4636983ce018423e6f274ecd1d36a6",
            "additions": 10, "deletions": 2, "changed_files": 3, "commits": 1, "review_comments": 0
        })
    }

    fn checks_path(sha: &str) -> String {
        format!("/repos/{REPO}/commits/{sha}/check-runs?per_page=100")
    }

    /// The recorded repo: PRs 35 to 39, with PR 36's real timeline and checks.
    fn recorded() -> Recorded {
        let mut github = Recorded::default()
            .with("/user", json!({ "login": "stevenyepes" }))
            .with(&pulls_path(1), fixture("pulls"))
            .with(&timeline_path(36), fixture("timeline_36"))
            .with(&detail_path(36), fixture("pull_36"))
            .with(&detail_path(38), open_detail(38))
            .with(&detail_path(39), open_detail(39))
            .with(
                &checks_path("01e59f711009c8c18f4061461a0dd69009faec17"),
                fixture("check_runs_36"),
            );
        for n in [35, 37, 38, 39] {
            github = github.with(&timeline_path(n), json!([]));
        }
        github
    }

    const NOW: &str = "2026-12-14T15:00:00Z";

    #[test]
    fn records_a_merged_pr_with_its_history() {
        let mut store = store();
        feature("f36", "claude/v2-6-e2e-docs-1797019668", false, &mut store);
        let mut github = recorded();
        let report = poll(&mut store, &mut github, OWNER, at(NOW)).unwrap();

        let id = pull_request_id(PROJECT, 36).to_string();
        let row = &store.prs[&id];
        assert_eq!(row["number"], 36);
        assert_eq!(row["state"], "merged");
        assert_eq!(row["is_draft"], false);
        assert_eq!(row["provider"], "github");
        assert_eq!(row["head_branch"], "claude/v2-6-e2e-docs-1797019668");
        assert_eq!(row["base_branch"], "main");
        assert_eq!(row["author"], "stevenyepes");
        assert_eq!(row["url"], "https://github.com/stevenyepes/teseo/pull/36");
        assert_eq!(row["merged_at"], "2026-12-12T00:29:49Z");
        assert_eq!(row["polled_at"], NOW);

        let mut history: Vec<(String, String)> = store
            .pr_events
            .values()
            .filter(|e| e["pull_request_id"] == id.as_str())
            .map(|e| {
                (
                    e["occurred_at"].as_str().unwrap().to_owned(),
                    e["kind"].as_str().unwrap().to_owned(),
                )
            })
            .collect();
        history.sort();
        let kinds: Vec<&str> = history.iter().map(|(_, k)| k.as_str()).collect();
        // The merge's own `closed` event is left out; checks passed when e2e finished.
        assert_eq!(kinds, ["opened", "checks_passed", "ready", "merged"]);
        assert_eq!(history[1].0, "2026-12-11T20:30:13Z");
        let merged = store
            .pr_events
            .values()
            .find(|e| e["kind"] == "merged")
            .unwrap();
        assert_eq!(
            merged["id"],
            pr_event_id(&id, "merged", "2026-12-12T00:29:49Z").to_string()
        );
        assert_eq!(merged["actor"], "stevenyepes");
        assert!(report.skipped.is_empty(), "{:?}", report.skipped);
    }

    #[test]
    fn keeps_linked_branches_and_my_open_prs_only() {
        let mut store = store();
        feature("f36", "claude/v2-6-e2e-docs-1797019668", false, &mut store);
        let mut github = recorded();
        poll(&mut store, &mut github, OWNER, at(NOW)).unwrap();
        let numbers: BTreeSet<i64> = store
            .prs
            .values()
            .map(|r| r["number"].as_i64().unwrap())
            .collect();
        // 36 has a feature; 38 and 39 are open and mine; 35 and 37 are merged with no feature.
        assert_eq!(numbers, BTreeSet::from([36, 38, 39]));
        assert!(!github.calls.contains(&timeline_path(35)));

        // Someone else's open PR is left out.
        let mut pulls = fixture("pulls");
        for pull in pulls.as_array_mut().unwrap() {
            if pull["number"] == 39 {
                pull["user"]["login"] = json!("dependabot[bot]");
            }
        }
        let mut store = store_with_feature_36();
        let mut github = recorded().with(&pulls_path(1), pulls);
        poll(&mut store, &mut github, OWNER, at(NOW)).unwrap();
        assert!(
            !store
                .prs
                .contains_key(&pull_request_id(PROJECT, 39).to_string())
        );
    }

    fn store_with_feature_36() -> Memory {
        let mut store = store();
        feature("f36", "claude/v2-6-e2e-docs-1797019668", false, &mut store);
        store
    }

    #[test]
    fn open_pr_without_a_feature_gets_one_named_after_it() {
        let mut store = store();
        let mut github = recorded();
        let report = poll(&mut store, &mut github, OWNER, at(NOW)).unwrap();
        assert_eq!(report.features_created, 2);
        let link = store
            .branches
            .iter()
            .find(|b| b.branch == "claude/v2-9-outcome-hooks-1797258663")
            .unwrap();
        // Created with the branch title, then renamed to the PR title.
        let rename = store
            .patches
            .iter()
            .find(|(_, id, _)| *id == link.feature_id)
            .unwrap();
        assert_eq!(
            rename.2,
            json!({
                "title": "Record how agent turns end, agent tasks and git markers (V2.9)",
                "title_generated": false
            })
        );
        assert_eq!(report.renamed, 2);

        // A second poll creates and renames nothing.
        let again = poll(&mut store, &mut github, OWNER, at(NOW)).unwrap();
        assert_eq!(again.features_created, 0);
        assert_eq!(again.renamed, 0);
    }

    #[test]
    fn named_features_keep_their_title() {
        let mut store = store();
        feature(
            "f39",
            "claude/v2-9-outcome-hooks-1797258663",
            false,
            &mut store,
        );
        feature(
            "f38",
            "claude/v2-10-agent-runs-1797258666",
            true,
            &mut store,
        );
        let mut github = recorded();
        let report = poll(&mut store, &mut github, OWNER, at(NOW)).unwrap();
        assert_eq!(report.renamed, 1);
        assert_eq!(store.patches.len(), 1);
        assert_eq!(store.patches[0].1, "f38");
    }

    #[test]
    fn unchanged_closed_prs_are_not_read_again() {
        let mut store = store_with_feature_36();
        let mut github = recorded();
        poll(&mut store, &mut github, OWNER, at(NOW)).unwrap();
        let mut github = recorded();
        let report = poll(&mut store, &mut github, OWNER, at(NOW)).unwrap();
        assert!(!github.calls.contains(&timeline_path(36)));
        // Open PRs are read every time, since checks can finish without an update.
        assert!(github.calls.contains(&timeline_path(39)));
        assert_eq!(report.pull_requests, 2);
        // Deterministic ids: nothing new on a re-poll.
        let before = store.pr_events.len();
        poll(&mut store, &mut github, OWNER, at(NOW)).unwrap();
        assert_eq!(store.pr_events.len(), before);
    }

    #[test]
    fn stops_listing_at_old_prs() {
        let mut store = store_with_feature_36();
        let mut github = recorded();
        // On 26 December, PR 36 (updated on the 12th) is more than 14 days old: the list
        // stops there, even though it has a feature.
        poll(&mut store, &mut github, OWNER, at("2026-12-26T15:00:00Z")).unwrap();
        assert!(!github.calls.contains(&timeline_path(36)));
        let numbers: BTreeSet<i64> = store
            .prs
            .values()
            .map(|r| r["number"].as_i64().unwrap())
            .collect();
        assert_eq!(numbers, BTreeSet::from([38, 39]));
    }

    fn pull(merged: bool) -> Pull {
        let mut value = fixture("pulls")
            .as_array()
            .unwrap()
            .iter()
            .find(|p| p["number"] == 36)
            .unwrap()
            .clone();
        if !merged {
            value["merged_at"] = Value::Null;
        }
        serde_json::from_value(value).unwrap()
    }

    #[test]
    fn maps_a_review_history() {
        let timeline = fixture("timeline_reviewed");
        let Value::Array(items) = timeline else {
            panic!()
        };
        let events = timeline_events(&pull(false), &items);
        let kinds: Vec<&str> = events.iter().map(|e| e.kind).collect();
        assert_eq!(
            kinds,
            [
                "opened",
                "converted_to_draft",
                "ready",
                "review_requested",
                "changes_requested",
                "commented",
                "approved",
                "closed",
                "reopened"
            ]
        );
        assert_eq!(events[4].actor.as_deref(), Some("reviewer"));
        assert_eq!(events[4].occurred_at, "2026-12-13T10:00:00Z");
        let all = format!("{events:?}");
        assert!(!all.contains("secret"));
        assert_eq!(
            last_push(&pull(false), &items),
            Some(at("2026-12-13T11:00:00Z"))
        );
    }

    fn checks(fixture_name: &str) -> Vec<Check> {
        let sha = "abc";
        let mut github = Recorded::default().with(&checks_path(sha), fixture(fixture_name));
        read_checks(&mut github, REPO, sha).unwrap()
    }

    #[test]
    fn check_outcomes() {
        let now = at(NOW);
        let passed = checks_event(&checks("check_runs_36"), None, now).unwrap();
        assert_eq!(
            (passed.kind, passed.occurred_at.as_str()),
            ("checks_passed", "2026-12-11T20:30:13Z")
        );
        // One failure is enough, even while another check still runs.
        let failed = checks_event(&checks("check_runs_failed"), None, now).unwrap();
        assert_eq!(
            (failed.kind, failed.occurred_at.as_str()),
            ("checks_failed", "2026-12-13T11:06:00Z")
        );
        // Still running, nothing failed: no event yet.
        let mut running = checks("check_runs_failed");
        running.retain(|c| !c.failed);
        assert_eq!(checks_event(&running, None, now), None);
        // No checks at all: passed ten minutes after the push, not before.
        let push = at("2026-12-14T14:55:00Z");
        assert_eq!(checks_event(&[], Some(push), now), None);
        let later = checks_event(&[], Some(push), at("2026-12-14T15:05:00Z")).unwrap();
        assert_eq!(later.occurred_at, "2026-12-14T15:05:00Z");
    }

    #[test]
    fn falls_back_to_actions_runs() {
        let mut github = Recorded::default().with(
            &format!("/repos/{REPO}/actions/runs?head_sha=abc&per_page=100"),
            json!({ "workflow_runs": [
                { "status": "completed", "conclusion": "success", "updated_at": "2026-12-13T11:03:00Z" },
                { "status": "completed", "conclusion": "skipped", "updated_at": "2026-12-13T11:04:00Z" }
            ]}),
        );
        let checks = read_checks(&mut github, REPO, "abc").unwrap();
        let event = checks_event(&checks, None, at(NOW)).unwrap();
        assert_eq!(event.kind, "checks_passed");
        assert_eq!(event.occurred_at, "2026-12-13T11:04:00Z");
        assert_eq!(read_checks(&mut Recorded::default(), REPO, "abc"), None);
    }

    #[test]
    fn github_errors_skip_the_repo_but_not_the_poll() {
        let mut store = store_with_feature_36();
        let mut github = Recorded::default().with("/user", json!({ "login": "stevenyepes" }));
        let report = poll(&mut store, &mut github, OWNER, at(NOW)).unwrap();
        assert_eq!(report.skipped.len(), 1);
        assert!(report.skipped[0].starts_with("stevenyepes/teseo: "));
        assert!(store.prs.is_empty());
    }

    const CREATED: &str = "2026-12-13T09:00:00+00:00";
    const MERGED: &str = "2026-12-13T12:00:00Z";

    /// Feature `f` in Orchestrating on `feat/x`, with one stored PR per (number, state).
    fn finishing(prs: &[(i64, &str)]) -> Memory {
        let mut store = store();
        feature("f", "feat/x", false, &mut store);
        store.features[0].created_at = Some(CREATED.into());
        store.features[0].stage_changed_at = Some(CREATED.into());
        for (number, state) in prs {
            let id = pull_request_id(PROJECT, *number).to_string();
            store.prs.insert(
                id.clone(),
                json!({
                    "id": id, "project_id": PROJECT, "number": number, "state": state,
                    "head_branch": "feat/x", "updated_at": MERGED, "url": format!("https://pr/{number}"),
                    "merged_at": (*state == "merged").then_some(MERGED),
                }),
            );
        }
        store
    }

    fn finish(store: &mut Memory) -> usize {
        let (features, branches) = (store.features.clone(), store.branches.clone());
        finish_merged(store, &[PROJECT.into()], &features, &branches, OWNER).unwrap()
    }

    #[test]
    fn a_merged_pr_finishes_its_feature_once() {
        let mut store = finishing(&[(1, "merged"), (2, "closed")]);
        assert_eq!(finish(&mut store), 1);
        let change = &store.stage_changes[0];
        assert_eq!(change["from_stage"], "orchestrating");
        assert_eq!(change["to_stage"], "done");
        assert_eq!(change["changed_at"], MERGED);
        assert_eq!(
            store.patches[0].2,
            json!({ "stage": "done", "stage_changed_at": MERGED, "done_ref": "https://pr/1" })
        );
        assert_eq!(finish(&mut store), 0);

        // Undone in the app, or moved back by hand: stays where Steven put it.
        store.features[0].stage = "orchestrating".into();
        store.features[0].stage_changed_at = Some("2026-12-13T13:00:00Z".into());
        assert_eq!(finish(&mut store), 0);
        assert_eq!(store.stage_changes.len(), 1);
    }

    #[test]
    fn an_open_pr_or_hand_testing_keeps_the_feature_going() {
        assert_eq!(finish(&mut finishing(&[(1, "merged"), (2, "open")])), 0);
        assert_eq!(finish(&mut finishing(&[(1, "closed")])), 0);
        for stage in ["idea", "testing", "done"] {
            let mut store = finishing(&[(1, "merged")]);
            store.features[0].stage = stage.into();
            assert_eq!(finish(&mut store), 0, "{stage}");
        }
        // The branch was linked to another feature since.
        let mut store = finishing(&[(1, "merged")]);
        store.features[0].branch = Some("feat/x".into());
        store.branches[0].feature_id = "other".into();
        assert_eq!(finish(&mut store), 0);
    }

    #[test]
    fn a_feature_created_after_its_merge_finishes_at_its_creation() {
        let mut store = finishing(&[(1, "merged")]);
        let late = "2026-12-13T18:00:00Z";
        store.features[0].created_at = Some(late.into());
        store.features[0].stage_changed_at = Some(late.into());
        assert_eq!(finish(&mut store), 1);
        assert_eq!(store.stage_changes[0]["changed_at"], late);
    }

    #[test]
    fn only_github_projects_are_polled() {
        let mut store = store();
        store.projects[0].repo_key = Some("gitlab.com/me/repo".into());
        let mut github = Recorded::default();
        let report = poll(&mut store, &mut github, OWNER, at(NOW)).unwrap();
        assert_eq!(report, PollReport::default());
        assert!(github.calls.is_empty());
        store.projects[0].repo_key = Some("github.com/me/repo".into());
        store.projects[0].hidden = true;
        poll(&mut store, &mut github, OWNER, at(NOW)).unwrap();
        assert!(github.calls.is_empty());
    }

    /// `gh api` as the GitHub client, for a check against a real repo:
    /// `TESEO_REAL_REPO=owner/name cargo test real_repo -- --ignored --nocapture`.
    struct GhCli;
    impl GitHub for GhCli {
        fn get(&mut self, path: &str) -> Result<Value> {
            let out = std::process::Command::new("gh")
                .args(["api", path.trim_start_matches('/')])
                .output()?;
            anyhow::ensure!(out.status.success(), "gh api {path} failed");
            Ok(serde_json::from_slice(&out.stdout)?)
        }
    }

    #[test]
    #[ignore = "needs gh signed in and network"]
    fn real_repo() {
        let repo = std::env::var("TESEO_REAL_REPO").unwrap_or_else(|_| REPO.into());
        let mut store = store();
        store.projects[0].repo_key = Some(format!("github.com/{repo}"));
        let report = poll(&mut store, &mut GhCli, OWNER, OffsetDateTime::now_utc()).unwrap();
        println!("{report:#?}");
        for row in store.prs.values() {
            println!("{}", serde_json::to_string(row).unwrap());
        }
        let mut events: Vec<&Value> = store.pr_events.values().collect();
        events.sort_by_key(|e| {
            (
                e["pull_request_id"].to_string(),
                e["occurred_at"].to_string(),
            )
        });
        for event in events {
            println!(
                "{} {} {} {}",
                event["pull_request_id"], event["occurred_at"], event["kind"], event["actor"]
            );
        }
        for (_, id, changes) in &store.patches {
            println!("rename {id} {changes}");
        }
        assert!(report.skipped.is_empty(), "{:?}", report.skipped);
    }

    /// The same, writing to the Supabase that `teseo login` points at (`TESEO_CONFIG`), which
    /// must already have the repo's project (run `teseo sync` from the repo first).
    #[test]
    #[ignore = "needs gh signed in, a signed-in teseo config and network"]
    fn real_repo_into_supabase() {
        let path = crate::config::config_path().unwrap();
        let mut config = crate::config::load(&path).unwrap().expect("signed in");
        let token = crate::auth::access_token(&path, &mut config).unwrap();
        let mut rest = crate::rest::Rest::new(&config, token);
        for _ in 0..2 {
            let report = poll(
                &mut rest,
                &mut GhCli,
                &config.user_id,
                OffsetDateTime::now_utc(),
            );
            println!("{report:#?}");
            assert!(report.unwrap().skipped.is_empty());
        }
    }

    #[test]
    fn records_size_and_merge_commit_of_a_changed_pr() {
        let mut store = store_with_feature_36();
        let mut github = recorded();
        poll(&mut store, &mut github, OWNER, at(NOW)).unwrap();
        let row = &store.prs[&pull_request_id(PROJECT, 36).to_string()];
        assert_eq!(row["additions"], 156);
        assert_eq!(row["deletions"], 8);
        assert_eq!(row["changed_files"], 6);
        assert_eq!(row["commits"], 1);
        assert_eq!(row["review_comments"], 0);
        assert_eq!(
            row["merge_commit_sha"],
            "b0328e68baa31757c9aa1f43f81d3d2b71e6ffcd"
        );
        assert_eq!(row["reverts_number"], Value::Null);
        assert!(row.get("body").is_none());
        // An open PR's sha is GitHub's test merge, not a merge commit.
        let open = &store.prs[&pull_request_id(PROJECT, 39).to_string()];
        assert_eq!(open["additions"], 10);
        assert_eq!(open["merge_commit_sha"], Value::Null);
    }

    #[test]
    fn reads_the_pr_once_per_update() {
        let mut store = store_with_feature_36();
        let mut github = recorded();
        poll(&mut store, &mut github, OWNER, at(NOW)).unwrap();
        assert!(github.calls.contains(&detail_path(36)));
        assert!(github.calls.contains(&detail_path(39)));

        // Nothing changed: the open PR's timeline is read again, the PR itself is not, and
        // its stored size survives the refresh.
        let mut github = recorded();
        poll(&mut store, &mut github, OWNER, at(NOW)).unwrap();
        assert!(!github.calls.iter().any(|c| c.starts_with(&detail_path(3))));
        assert!(github.calls.contains(&timeline_path(39)));
        let open = &store.prs[&pull_request_id(PROJECT, 39).to_string()];
        assert_eq!(open["additions"], 10);

        // An update reads it again.
        let mut pulls = fixture("pulls");
        for pull in pulls.as_array_mut().unwrap() {
            if pull["number"] == 39 {
                pull["updated_at"] = json!("2026-12-14T14:50:00Z");
            }
        }
        let mut github = recorded()
            .with(&pulls_path(1), pulls)
            .with(&detail_path(39), {
                let mut detail = open_detail(39);
                detail["additions"] = json!(25);
                detail
            });
        poll(&mut store, &mut github, OWNER, at(NOW)).unwrap();
        assert_eq!(
            github
                .calls
                .iter()
                .filter(|c| **c == detail_path(39))
                .count(),
            1
        );
        let open = &store.prs[&pull_request_id(PROJECT, 39).to_string()];
        assert_eq!(open["additions"], 25);
    }

    #[test]
    fn a_pr_that_cannot_be_read_is_retried_next_poll() {
        let mut store = store_with_feature_36();
        let mut github = recorded();
        github.responses.remove(&detail_path(36));
        let report = poll(&mut store, &mut github, OWNER, at(NOW)).unwrap();
        assert_eq!(report.skipped.len(), 1);
        assert!(report.skipped[0].starts_with("stevenyepes/teseo#36: "));
        assert!(
            !store
                .prs
                .contains_key(&pull_request_id(PROJECT, 36).to_string())
        );
        let mut github = recorded();
        poll(&mut store, &mut github, OWNER, at(NOW)).unwrap();
        let row = &store.prs[&pull_request_id(PROJECT, 36).to_string()];
        assert_eq!(row["additions"], 156);
    }

    #[test]
    fn records_a_revert_from_githubs_button() {
        let mut store = store_with_feature_36();
        feature(
            "f40",
            "revert-36-claude/v2-6-e2e-docs-1797019668",
            false,
            &mut store,
        );
        let mut pulls = fixture("pulls");
        let mut revert = pulls[3].clone();
        revert["number"] = json!(40);
        revert["html_url"] = json!("https://github.com/stevenyepes/teseo/pull/40");
        revert["title"] = fixture("pull_revert")["title"].clone();
        revert["created_at"] = json!("2026-12-14T15:50:00Z");
        revert["updated_at"] = json!("2026-12-14T16:00:00Z");
        revert["merged_at"] = json!("2026-12-14T16:00:00Z");
        revert["closed_at"] = json!("2026-12-14T16:00:00Z");
        revert["head"] = json!({ "ref": "revert-36-claude/v2-6-e2e-docs-1797019668" });
        pulls.as_array_mut().unwrap().insert(0, revert);
        let mut github = recorded()
            .with(&pulls_path(1), pulls)
            .with(&detail_path(40), fixture("pull_revert"))
            .with(&timeline_path(40), json!([]));
        poll(&mut store, &mut github, OWNER, at("2026-12-14T16:30:00Z")).unwrap();
        let row = &store.prs[&pull_request_id(PROJECT, 40).to_string()];
        assert_eq!(row["reverts_number"], 36);
        assert_eq!(row["review_comments"], 2);
        assert_eq!(
            row["merge_commit_sha"],
            "0123456789abcdef0123456789abcdef01234567"
        );
        let all = serde_json::to_string(&store.prs).unwrap();
        assert!(!all.contains("secret"), "a PR body was stored");
    }

    fn titled(number: i64, title: &str) -> Pull {
        let mut pull = pull(true);
        pull.number = number;
        pull.title = title.into();
        pull
    }

    #[test]
    fn reverts_from_the_body() {
        let detail = |body: &str| PullDetail {
            body: Some(body.into()),
            ..PullDetail::default()
        };
        let pull = titled(50, "Undo the inbox");
        let none = BTreeMap::new();
        let reverts = |body: &str| reverts_number(REPO, &pull, &detail(body), &none);
        assert_eq!(reverts("Reverts stevenyepes/teseo#36"), Some(36));
        assert_eq!(
            reverts("Context.\n\nreverts StevenYepes/Teseo#7, sorry"),
            Some(7)
        );
        // Another repo, a longer token, its own number or no number: not a revert.
        assert_eq!(reverts("Reverts someone/teseo#36"), None);
        assert_eq!(reverts("Reverts stevenyepes/teseo-app#36"), None);
        assert_eq!(reverts("Reverts stevenyepes/teseo#36abc"), None);
        assert_eq!(reverts("Unreverts stevenyepes/teseo#36"), None);
        assert_eq!(reverts("Reverts stevenyepes/teseo#50"), None);
        assert_eq!(reverts("Reverts stevenyepes/teseo#"), None);
        assert_eq!(reverts("Reverts #36"), None);
        // The body wins over the title.
        let pull = titled(50, "Revert \"Add the inbox\"");
        let titles = BTreeMap::from([(12, "Add the inbox")]);
        assert_eq!(
            reverts_number(
                REPO,
                &pull,
                &detail("Reverts stevenyepes/teseo#11"),
                &titles
            ),
            Some(11)
        );
    }

    #[test]
    fn reverts_from_the_title() {
        let none = PullDetail::default();
        let pull = titled(50, "Revert \"feat(app): add the inbox\"");
        let titles = BTreeMap::from([
            (12, "feat(app): add the inbox"),
            (13, "feat(app): add the board"),
            (50, "Revert \"feat(app): add the inbox\""),
        ]);
        assert_eq!(reverts_number(REPO, &pull, &none, &titles), Some(12));
        // Two PRs with the title: ambiguous.
        let mut twice = titles.clone();
        twice.insert(14, "feat(app): add the inbox");
        assert_eq!(reverts_number(REPO, &pull, &none, &twice), None);
        // No PR with the title, or not a revert title.
        assert_eq!(reverts_number(REPO, &pull, &none, &BTreeMap::new()), None);
        let plain = titled(50, "Revert the inbox");
        assert_eq!(reverts_number(REPO, &plain, &none, &titles), None);
        // A revert of a revert names the revert.
        let again = titled(51, "Revert \"Revert \"feat(app): add the inbox\"\"");
        assert_eq!(reverts_number(REPO, &again, &none, &titles), Some(50));
    }

    #[test]
    fn stored_prs_count_for_the_title_rule() {
        // PR 36 is past the 14-day list but stored; its revert, by title only, finds it.
        let mut store = store();
        feature("f40", "revert-36", false, &mut store);
        store.prs.insert(
            pull_request_id(PROJECT, 36).to_string(),
            json!({
                "id": pull_request_id(PROJECT, 36).to_string(),
                "project_id": PROJECT,
                "number": 36,
                "title": "test(e2e): check automatic linking end to end and document phase 1",
                "updated_at": "2026-12-12T00:29:49Z",
            }),
        );
        let mut revert = fixture("pulls")[3].clone();
        revert["number"] = json!(40);
        revert["title"] = fixture("pull_revert")["title"].clone();
        revert["updated_at"] = json!("2026-12-30T10:00:00Z");
        revert["head"] = json!({ "ref": "revert-36" });
        let mut detail = fixture("pull_revert");
        detail["body"] = json!("Put it back.");
        let mut github = Recorded::default()
            .with("/user", json!({ "login": "stevenyepes" }))
            .with(&pulls_path(1), json!([revert]))
            .with(&detail_path(40), detail)
            .with(&timeline_path(40), json!([]));
        poll(&mut store, &mut github, OWNER, at("2026-12-30T11:00:00Z")).unwrap();
        let row = &store.prs[&pull_request_id(PROJECT, 40).to_string()];
        assert_eq!(row["reverts_number"], 36);
    }

    #[test]
    fn bad_counts_and_shas_are_left_null() {
        let mut row = json!({});
        let detail = PullDetail {
            additions: Some(-1),
            deletions: Some(3),
            merge_commit_sha: Some("B0328E68".into()),
            ..PullDetail::default()
        };
        add_detail(&mut row, &pull(true), &detail, None);
        assert_eq!(row["additions"], Value::Null);
        assert_eq!(row["deletions"], 3);
        assert_eq!(row["commits"], Value::Null);
        assert_eq!(row["merge_commit_sha"], Value::Null);
    }

    #[test]
    fn feature_titles_drop_conventional_prefixes() {
        for (pr, feature) in [
            ("feat(cli): record agent tasks", "Record agent tasks"),
            ("fix!: crash on start", "Crash on start"),
            ("Add the inbox", "Add the inbox"),
            ("Note: this is a title", "Note: this is a title"),
            ("feat: ", "Feat:"),
            ("  ", ""),
        ] {
            assert_eq!(feature_title(pr), feature, "{pr}");
        }
    }

    #[test]
    fn ids_are_deterministic() {
        let id = pull_request_id(PROJECT, 36);
        assert_eq!(id.get_version_num(), 5);
        assert_eq!(id, pull_request_id(PROJECT, 36));
        assert_ne!(id, pull_request_id(PROJECT, 37));
        assert_eq!(
            format_time(at("2026-12-11T20:30:13.456+02:00")),
            "2026-12-11T18:30:13Z"
        );
    }
}
