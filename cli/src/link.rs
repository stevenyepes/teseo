//! Automatic linking during `teseo sync` (V2.4, `docs/TASKS-v2.md`).
//!
//! Before events upload, sync makes sure every repo they came from has a project and
//! every feature branch has a feature, so a new repo and branch show up on the board
//! with no clicks. Ids are UUID v5 of stable names, so two machines (or two syncs)
//! creating the same row write the same id and the insert ignores the duplicate.
//!
//! Rules, per the v2 spec "Auto-linking rules":
//! - A repo key with no project adopts a v1 project of the same folder name that has
//!   no key yet, or creates one (`auto_created`).
//! - Events of hidden projects are dropped before upload.
//! - `main`, `master`, `develop`, `release/*`, the default branch and detached HEAD
//!   stay unassigned.
//! - The branch of a helper agent's own worktree (`worktree-agent-<hex>`) gets nothing:
//!   its work belongs to the session that started it (engine: `linkSessions.ts`).
//! - Otherwise a branch keeps its existing link, takes over a `teseo start` link
//!   (`features.repo_path` + `branch`), links to an Idea or Discovery feature with the
//!   same slug (moving it to Orchestrating), or gets a new Orchestrating feature.

use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::process::Command;

use anyhow::Result;
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;

use crate::event::AgentEvent;

/// The Teseo namespace for deterministic ids (contract "Deterministic ids").
pub const NAMESPACE: Uuid = Uuid::from_u128(0x4e3e4b57_a4b6_48bb_9970_d49066e63acb);

pub fn project_id(owner_id: &str, repo_key: &str) -> Uuid {
    Uuid::new_v5(
        &NAMESPACE,
        format!("project:{owner_id}:{repo_key}").as_bytes(),
    )
}

pub fn feature_id(project_id: &str, branch: &str) -> Uuid {
    Uuid::new_v5(
        &NAMESPACE,
        format!("feature:{project_id}:{branch}").as_bytes(),
    )
}

pub fn branch_link_id(project_id: &str, branch: &str) -> Uuid {
    Uuid::new_v5(
        &NAMESPACE,
        format!("branch:{project_id}:{branch}").as_bytes(),
    )
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct LinkProject {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub repo_name: Option<String>,
    #[serde(default)]
    pub repo_key: Option<String>,
    #[serde(default)]
    pub default_branch: Option<String>,
    #[serde(default)]
    pub hidden: bool,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct LinkFeature {
    pub id: String,
    pub project_id: String,
    #[serde(default)]
    pub slug: Option<String>,
    pub stage: String,
    #[serde(default)]
    pub repo_path: Option<String>,
    #[serde(default)]
    pub branch: Option<String>,
    /// True while the title is the one made from the branch.
    #[serde(default)]
    pub title_generated: bool,
    #[serde(default)]
    pub created_at: Option<String>,
    #[serde(default)]
    pub stage_changed_at: Option<String>,
    #[serde(default)]
    pub done_ref: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct LinkBranch {
    pub project_id: String,
    pub branch: String,
    #[serde(default)]
    pub feature_id: String,
}

/// What the server already has.
#[derive(Debug, Default, Clone)]
pub struct Snapshot {
    pub projects: Vec<LinkProject>,
    pub features: Vec<LinkFeature>,
    pub branches: Vec<LinkBranch>,
}

/// Reads and writes the linking tables; `Rest` in production, a fake in tests.
pub trait LinkStore {
    /// Non-archived projects.
    fn projects(&mut self) -> Result<Vec<LinkProject>>;
    fn features(&mut self, project_ids: &[String]) -> Result<Vec<LinkFeature>>;
    fn branches(&mut self, project_ids: &[String]) -> Result<Vec<LinkBranch>>;
    /// Inserts rows, ignoring ones whose id already exists.
    fn upsert_rows(&mut self, table: &str, rows: &[Value]) -> Result<()>;
    fn patch_row(&mut self, table: &str, id: &str, changes: &Value) -> Result<()>;
}

/// Facts about a repo on this machine, read only when a project is created or adopted.
pub trait RepoInfo {
    fn remote_url(&self, repo_path: &str) -> Option<String>;
    fn default_branch(&self, repo_path: &str) -> Option<String>;
}

pub struct Git;

impl RepoInfo for Git {
    fn remote_url(&self, repo_path: &str) -> Option<String> {
        git(repo_path, &["remote", "get-url", "origin"])
    }

    fn default_branch(&self, repo_path: &str) -> Option<String> {
        git(
            repo_path,
            &["symbolic-ref", "--short", "refs/remotes/origin/HEAD"],
        )
        .map(|r| r.strip_prefix("origin/").unwrap_or(&r).to_owned())
    }
}

fn git(dir: &str, args: &[&str]) -> Option<String> {
    let output = Command::new("git")
        .arg("-C")
        .arg(dir)
        .args(args)
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout).trim().to_owned();
    (!text.is_empty()).then_some(text)
}

/// The writes one sync makes, in the order they must run.
#[derive(Debug, Default, PartialEq)]
pub struct Plan {
    pub new_projects: Vec<Value>,
    /// (project id, changes) for v1 projects that gain a repo key.
    pub adopted_projects: Vec<(String, Value)>,
    pub new_features: Vec<Value>,
    /// (feature id, changes) for ideas moved to Orchestrating.
    pub moved_features: Vec<(String, Value)>,
    pub stage_changes: Vec<Value>,
    pub new_branches: Vec<Value>,
    /// Repo keys whose events are not uploaded.
    pub hidden_keys: BTreeSet<String>,
}

impl Plan {
    pub fn is_empty(&self) -> bool {
        self.new_projects.is_empty()
            && self.adopted_projects.is_empty()
            && self.new_features.is_empty()
            && self.moved_features.is_empty()
            && self.new_branches.is_empty()
    }
}

/// Counts for the sync report.
#[derive(Debug, Default, PartialEq)]
pub struct Linked {
    pub projects_created: usize,
    pub features_created: usize,
    pub branches_linked: usize,
    pub hidden_keys: BTreeSet<String>,
}

/// Works out the writes for `events` against what the server has. Pure: no I/O but
/// `repo` for remote facts of repos that need a project.
pub fn plan(
    events: &[AgentEvent],
    snapshot: &Snapshot,
    owner_id: &str,
    now: &str,
    repo: &impl RepoInfo,
) -> Plan {
    let mut plan = Plan::default();

    // Each repo key once, with a checkout path to ask git about, and its branches.
    let mut repos: BTreeMap<&str, (&str, BTreeSet<&str>)> = BTreeMap::new();
    for event in events {
        let Some(key) = event.repo_key.as_deref().filter(|k| !k.is_empty()) else {
            continue;
        };
        let path = event.repo_path.as_deref().unwrap_or("");
        let entry = repos.entry(key).or_insert((path, BTreeSet::new()));
        if entry.0.is_empty() {
            entry.0 = path;
        }
        if let Some(branch) = event.branch.as_deref().filter(|b| !b.is_empty()) {
            entry.1.insert(branch);
        }
    }

    let mut linked_branches: HashSet<(String, String)> = snapshot
        .branches
        .iter()
        .map(|b| (b.project_id.clone(), b.branch.clone()))
        .collect();
    let mut claimed_ideas: HashSet<String> = HashSet::new();
    let mut adopted: HashSet<String> = HashSet::new();

    for (key, (path, branches)) in repos {
        let existing = snapshot
            .projects
            .iter()
            .find(|p| p.repo_key.as_deref() == Some(key));
        let (project_id, default_branch) = match existing {
            Some(project) => {
                if project.hidden {
                    plan.hidden_keys.insert(key.to_owned());
                    continue;
                }
                (project.id.clone(), project.default_branch.clone())
            }
            None => {
                let folder = folder_name(path);
                let remote = (!path.is_empty()).then(|| repo.remote_url(path)).flatten();
                let default_branch = (!path.is_empty())
                    .then(|| repo.default_branch(path))
                    .flatten();
                let facts = json!({
                    "repo_key": key,
                    "remote_url": remote,
                    "provider": provider(key),
                    "default_branch": default_branch,
                });
                let v1 = snapshot.projects.iter().find(|p| {
                    p.repo_key.is_none()
                        && !adopted.contains(&p.id)
                        && !folder.is_empty()
                        && p.repo_name.as_deref() == Some(folder)
                });
                match v1 {
                    Some(project) => {
                        if project.hidden {
                            plan.hidden_keys.insert(key.to_owned());
                        }
                        adopted.insert(project.id.clone());
                        plan.adopted_projects.push((project.id.clone(), facts));
                        if project.hidden {
                            continue;
                        }
                        (project.id.clone(), default_branch)
                    }
                    None => {
                        let id = project_id(owner_id, key).to_string();
                        let mut row = facts;
                        row["id"] = json!(id);
                        row["name"] = json!(project_name(key));
                        row["repo_name"] = json!((!folder.is_empty()).then_some(folder));
                        row["auto_created"] = json!(true);
                        row["created_at"] = json!(now);
                        plan.new_projects.push(row);
                        (id, default_branch)
                    }
                }
            }
        };

        for branch in branches {
            if stays_unassigned(branch, default_branch.as_deref()) || is_helper_branch(branch) {
                continue;
            }
            if !linked_branches.insert((project_id.clone(), branch.to_owned())) {
                continue;
            }
            let link = |feature_id: &str, origin: &str| {
                json!({
                    "id": branch_link_id(&project_id, branch).to_string(),
                    "feature_id": feature_id,
                    "project_id": project_id,
                    "branch": branch,
                    "origin": origin,
                    "created_at": now,
                })
            };

            // A `teseo start` link on this checkout and branch (v1 columns). A branch
            // no hook reported (a PR's head) has no checkout, so the branch decides.
            let started = snapshot.features.iter().find(|f| {
                f.project_id == project_id
                    && f.branch.as_deref() == Some(branch)
                    && f.repo_path
                        .as_deref()
                        .is_some_and(|p| path.is_empty() || same_path(p, path))
            });
            if let Some(feature) = started {
                plan.new_branches.push(link(&feature.id, "start"));
                continue;
            }

            let slug = slugify(strip_prefix(branch));
            let idea = (!slug.is_empty())
                .then(|| {
                    snapshot.features.iter().find(|f| {
                        f.project_id == project_id
                            && matches!(f.stage.as_str(), "idea" | "discovery")
                            && f.slug.as_deref() == Some(slug.as_str())
                            && !claimed_ideas.contains(&f.id)
                    })
                })
                .flatten();
            if let Some(feature) = idea {
                claimed_ideas.insert(feature.id.clone());
                plan.moved_features.push((
                    feature.id.clone(),
                    json!({ "stage": "orchestrating", "stage_changed_at": now }),
                ));
                plan.stage_changes.push(stage_change(
                    &feature.id,
                    Some(&feature.stage),
                    owner_id,
                    now,
                ));
                plan.new_branches.push(link(&feature.id, "idea_match"));
                continue;
            }

            let id = feature_id(&project_id, branch).to_string();
            plan.new_features.push(json!({
                "id": id,
                "project_id": project_id,
                "title": title_from_branch(branch),
                "slug": slug,
                "stage": "orchestrating",
                "origin": "auto_branch",
                "title_generated": true,
                "created_at": now,
                "stage_changed_at": now,
            }));
            plan.stage_changes
                .push(stage_change(&id, None, owner_id, now));
            plan.new_branches.push(link(&id, "auto_branch"));
        }
    }
    plan
}

fn stage_change(feature_id: &str, from: Option<&str>, owner_id: &str, now: &str) -> Value {
    // Deterministic too (no timestamp in it), so a sync retried after a partial
    // failure doesn't record the same automatic move twice.
    let id = Uuid::new_v5(
        &NAMESPACE,
        format!(
            "stage:{owner_id}:{feature_id}:{}:orchestrating",
            from.unwrap_or("")
        )
        .as_bytes(),
    );
    json!({
        "id": id.to_string(),
        "feature_id": feature_id,
        "from_stage": from,
        "to_stage": "orchestrating",
        "changed_at": now,
    })
}

/// Loads what the server has for these events, plans, and writes the plan.
pub fn link(
    events: &[AgentEvent],
    store: &mut impl LinkStore,
    owner_id: &str,
    now: &str,
    repo: &impl RepoInfo,
) -> Result<Linked> {
    if events.iter().all(|e| e.repo_key.is_none()) {
        return Ok(Linked::default());
    }
    let projects = store.projects()?;
    let ids: Vec<String> = projects.iter().map(|p| p.id.clone()).collect();
    let snapshot = Snapshot {
        features: store.features(&ids)?,
        branches: store.branches(&ids)?,
        projects,
    };
    let plan = plan(events, &snapshot, owner_id, now, repo);
    if plan.is_empty() {
        return Ok(Linked {
            hidden_keys: plan.hidden_keys,
            ..Linked::default()
        });
    }
    if !plan.new_projects.is_empty() {
        store.upsert_rows("projects", &plan.new_projects)?;
    }
    for (id, changes) in &plan.adopted_projects {
        store.patch_row("projects", id, changes)?;
    }
    if !plan.new_features.is_empty() {
        store.upsert_rows("features", &plan.new_features)?;
    }
    for (id, changes) in &plan.moved_features {
        store.patch_row("features", id, changes)?;
    }
    if !plan.stage_changes.is_empty() {
        store.upsert_rows("feature_stage_changes", &plan.stage_changes)?;
    }
    if !plan.new_branches.is_empty() {
        store.upsert_rows("feature_branches", &plan.new_branches)?;
    }
    Ok(Linked {
        projects_created: plan.new_projects.len(),
        features_created: plan.new_features.len(),
        branches_linked: plan.new_branches.len(),
        hidden_keys: plan.hidden_keys,
    })
}

/// Links branches that no hook reported, such as the head branch of a PR a cloud agent
/// opened: the same rules as for events, for repos that already have a project.
pub fn link_branches(
    branches: &[(String, String)],
    store: &mut impl LinkStore,
    owner_id: &str,
    now: &str,
) -> Result<Linked> {
    let events: Vec<AgentEvent> = branches
        .iter()
        .map(|(repo_key, branch)| AgentEvent {
            id: Uuid::nil(),
            tool: "github".into(),
            kind: "pr".into(),
            session_id: String::new(),
            repo_path: None,
            repo_key: Some(repo_key.clone()),
            worktree_path: None,
            branch: Some(branch.clone()),
            machine: None,
            machine_id: None,
            agent_id: None,
            agent_type: None,
            model: None,
            detail: None,
            label: None,
            in_flight: None,
            permission_mode: None,
            effort: None,
            occurred_at: now.to_owned(),
        })
        .collect();
    link(&events, store, owner_id, now, &NoCheckout)
}

/// No checkout on this machine to ask git about.
struct NoCheckout;

impl RepoInfo for NoCheckout {
    fn remote_url(&self, _: &str) -> Option<String> {
        None
    }
    fn default_branch(&self, _: &str) -> Option<String> {
        None
    }
}

/// Contract "Branches that stay unassigned".
pub fn stays_unassigned(branch: &str, default_branch: Option<&str>) -> bool {
    matches!(branch, "main" | "master" | "develop" | "HEAD")
        || branch.starts_with("release/")
        || default_branch == Some(branch)
}

/// The branch Claude Code gives a subagent that works in a worktree of its own. Same rule as
/// `isHelperBranch` in the app (`apps/app/src/timeline/helperBranch.ts`).
pub fn is_helper_branch(branch: &str) -> bool {
    branch.strip_prefix("worktree-agent-").is_some_and(|id| {
        id.len() >= 8
            && id
                .bytes()
                .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
    })
}

const PREFIXES: &[&str] = &[
    "feat/",
    "feature/",
    "fix/",
    "chore/",
    "refactor/",
    "docs/",
    "claude/",
    "codex/",
    "worktree-",
];

fn strip_prefix(branch: &str) -> &str {
    PREFIXES
        .iter()
        .find_map(|p| branch.strip_prefix(p))
        .filter(|rest| !rest.is_empty())
        .unwrap_or(branch)
}

/// Contract "Titles from branches": `feat/idea-inbox` is "Idea inbox".
pub fn title_from_branch(branch: &str) -> String {
    let words: String = strip_prefix(branch)
        .chars()
        .map(|c| if matches!(c, '-' | '_' | '/') { ' ' } else { c })
        .collect();
    let words = words.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut chars = words.chars();
    match chars.next() {
        Some(first) => first.to_uppercase().chain(chars).collect(),
        None => branch.to_owned(),
    }
}

/// Same as the app's `slugify` (`apps/app/src/features/board/actions.ts`), so a branch
/// named after an idea matches the slug the app gave it.
pub fn slugify(text: &str) -> String {
    let mut out = String::new();
    for c in text.to_lowercase().chars() {
        if c.is_ascii_alphanumeric() {
            out.push(c);
        } else if !out.ends_with('-') {
            out.push('-');
        }
    }
    let out = out.trim_matches('-');
    out.chars()
        .take(40)
        .collect::<String>()
        .trim_end_matches('-')
        .to_owned()
}

fn provider(repo_key: &str) -> &'static str {
    let host = repo_key.split('/').next().unwrap_or("");
    if host == "github.com" {
        "github"
    } else if host.contains("gitlab") {
        "gitlab"
    } else {
        "other"
    }
}

/// The repo's own name: the last part of the key (`github.com/owner/teseo` is "teseo").
fn project_name(repo_key: &str) -> &str {
    repo_key.rsplit('/').next().unwrap_or(repo_key)
}

fn folder_name(path: &str) -> &str {
    let trimmed = path.trim_end_matches(['/', '\\']);
    trimmed.rsplit(['/', '\\']).next().unwrap_or(trimmed)
}

fn same_path(a: &str, b: &str) -> bool {
    a.trim_end_matches(['/', '\\']) == b.trim_end_matches(['/', '\\'])
}

#[cfg(test)]
mod tests {
    use super::*;

    const OWNER: &str = "00000000-0000-0000-0000-000000000001";
    const NOW: &str = "2026-12-11T20:00:00Z";

    struct FakeRepo;
    impl RepoInfo for FakeRepo {
        fn remote_url(&self, _: &str) -> Option<String> {
            Some("git@github.com:stevenyepes/teseo.git".into())
        }
        fn default_branch(&self, _: &str) -> Option<String> {
            Some("trunk".into())
        }
    }

    fn event(key: Option<&str>, branch: Option<&str>) -> AgentEvent {
        AgentEvent {
            id: Uuid::new_v4(),
            tool: "claude-code".into(),
            kind: "session_start".into(),
            session_id: "s1".into(),
            repo_path: Some("/home/s/Projects/teseo".into()),
            repo_key: key.map(Into::into),
            worktree_path: None,
            branch: branch.map(Into::into),
            machine: None,
            machine_id: None,
            agent_id: None,
            agent_type: None,
            model: None,
            detail: None,
            label: None,
            in_flight: None,
            permission_mode: None,
            effort: None,
            occurred_at: NOW.into(),
        }
    }

    const KEY: &str = "github.com/stevenyepes/teseo";

    fn project(id: &str, key: Option<&str>, repo_name: Option<&str>) -> LinkProject {
        LinkProject {
            id: id.into(),
            name: "teseo".into(),
            repo_name: repo_name.map(Into::into),
            repo_key: key.map(Into::into),
            default_branch: Some("main".into()),
            hidden: false,
        }
    }

    fn feature(id: &str, project: &str, slug: &str, stage: &str) -> LinkFeature {
        LinkFeature {
            id: id.into(),
            project_id: project.into(),
            slug: Some(slug.into()),
            stage: stage.into(),
            repo_path: None,
            branch: None,
            title_generated: false,
            created_at: None,
            stage_changed_at: None,
            done_ref: None,
        }
    }

    #[test]
    fn ids_are_deterministic_v5() {
        let a = project_id(OWNER, KEY);
        assert_eq!(a, project_id(OWNER, KEY));
        assert_eq!(a.get_version_num(), 5);
        assert_ne!(a, project_id(OWNER, "github.com/stevenyepes/other"));
        let p = a.to_string();
        assert_ne!(feature_id(&p, "feat/x"), branch_link_id(&p, "feat/x"));
    }

    #[test]
    fn new_repo_and_branch_create_project_feature_and_link() {
        let events = [event(Some(KEY), Some("feat/idea-inbox"))];
        let plan = plan(&events, &Snapshot::default(), OWNER, NOW, &FakeRepo);

        let pid = project_id(OWNER, KEY).to_string();
        assert_eq!(plan.new_projects.len(), 1);
        let p = &plan.new_projects[0];
        assert_eq!(p["id"], pid);
        assert_eq!(p["name"], "teseo");
        assert_eq!(p["repo_name"], "teseo");
        assert_eq!(p["provider"], "github");
        assert_eq!(p["remote_url"], "git@github.com:stevenyepes/teseo.git");
        assert_eq!(p["default_branch"], "trunk");
        assert_eq!(p["auto_created"], true);

        let fid = feature_id(&pid, "feat/idea-inbox").to_string();
        let f = &plan.new_features[0];
        assert_eq!(f["id"], fid);
        assert_eq!(f["title"], "Idea inbox");
        assert_eq!(f["slug"], "idea-inbox");
        assert_eq!(f["stage"], "orchestrating");
        assert_eq!(f["origin"], "auto_branch");
        assert_eq!(f["title_generated"], true);
        assert_eq!(plan.stage_changes[0]["from_stage"], Value::Null);
        assert_eq!(plan.new_branches[0]["feature_id"], fid);
        assert_eq!(plan.new_branches[0]["origin"], "auto_branch");
    }

    #[test]
    fn rerun_against_the_result_plans_nothing() {
        let events = [event(Some(KEY), Some("feat/idea-inbox"))];
        let pid = project_id(OWNER, KEY).to_string();
        let snapshot = Snapshot {
            projects: vec![project(&pid, Some(KEY), Some("teseo"))],
            features: vec![],
            branches: vec![LinkBranch {
                project_id: pid,
                branch: "feat/idea-inbox".into(),
                feature_id: "f1".into(),
            }],
        };
        assert!(plan(&events, &snapshot, OWNER, NOW, &FakeRepo).is_empty());
    }

    #[test]
    fn unassigned_branches_and_non_git_events_create_no_feature() {
        let events = [
            event(Some(KEY), Some("main")),
            event(Some(KEY), Some("master")),
            event(Some(KEY), Some("develop")),
            event(Some(KEY), Some("release/1.2")),
            event(Some(KEY), Some("trunk")),
            event(Some(KEY), None),
            event(None, Some("feat/elsewhere")),
        ];
        let plan = plan(&events, &Snapshot::default(), OWNER, NOW, &FakeRepo);
        assert_eq!(plan.new_projects.len(), 1);
        assert!(plan.new_features.is_empty());
        assert!(plan.new_branches.is_empty());
    }

    #[test]
    fn adopts_a_v1_project_with_the_same_folder() {
        let events = [event(Some(KEY), Some("main"))];
        let snapshot = Snapshot {
            projects: vec![project("p-old", None, Some("teseo"))],
            ..Snapshot::default()
        };
        let plan = plan(&events, &snapshot, OWNER, NOW, &FakeRepo);
        assert!(plan.new_projects.is_empty());
        assert_eq!(plan.adopted_projects.len(), 1);
        assert_eq!(plan.adopted_projects[0].0, "p-old");
        assert_eq!(plan.adopted_projects[0].1["repo_key"], KEY);
    }

    #[test]
    fn links_to_a_matching_idea_and_moves_it() {
        let events = [event(Some(KEY), Some("feat/idea-inbox"))];
        let snapshot = Snapshot {
            projects: vec![project("p", Some(KEY), Some("teseo"))],
            features: vec![feature("f-idea", "p", "idea-inbox", "idea")],
            branches: vec![],
        };
        let plan = plan(&events, &snapshot, OWNER, NOW, &FakeRepo);
        assert!(plan.new_features.is_empty());
        assert_eq!(plan.moved_features[0].0, "f-idea");
        assert_eq!(plan.moved_features[0].1["stage"], "orchestrating");
        assert_eq!(plan.stage_changes[0]["from_stage"], "idea");
        assert_eq!(plan.new_branches[0]["feature_id"], "f-idea");
        assert_eq!(plan.new_branches[0]["origin"], "idea_match");
    }

    #[test]
    fn ideas_past_discovery_are_not_matched() {
        let events = [event(Some(KEY), Some("feat/idea-inbox"))];
        let snapshot = Snapshot {
            projects: vec![project("p", Some(KEY), Some("teseo"))],
            features: vec![feature("f-done", "p", "idea-inbox", "done")],
            branches: vec![],
        };
        let plan = plan(&events, &snapshot, OWNER, NOW, &FakeRepo);
        assert_eq!(plan.new_features.len(), 1);
    }

    #[test]
    fn keeps_a_teseo_start_link() {
        let events = [event(Some(KEY), Some("feat/whatever"))];
        let mut started = feature("f-start", "p", "other", "discovery");
        started.repo_path = Some("/home/s/Projects/teseo/".into());
        started.branch = Some("feat/whatever".into());
        let snapshot = Snapshot {
            projects: vec![project("p", Some(KEY), Some("teseo"))],
            features: vec![started],
            branches: vec![],
        };
        let plan = plan(&events, &snapshot, OWNER, NOW, &FakeRepo);
        assert!(plan.new_features.is_empty());
        assert!(plan.moved_features.is_empty());
        assert_eq!(plan.new_branches[0]["feature_id"], "f-start");
        assert_eq!(plan.new_branches[0]["origin"], "start");
    }

    #[test]
    fn hidden_projects_are_reported_and_skipped() {
        let events = [event(Some(KEY), Some("feat/x"))];
        let mut hidden = project("p", Some(KEY), Some("teseo"));
        hidden.hidden = true;
        let snapshot = Snapshot {
            projects: vec![hidden],
            ..Snapshot::default()
        };
        let plan = plan(&events, &snapshot, OWNER, NOW, &FakeRepo);
        assert!(plan.is_empty());
        assert!(plan.hidden_keys.contains(KEY));
    }

    #[test]
    fn one_branch_seen_many_times_is_planned_once() {
        let events = [
            event(Some(KEY), Some("fix/sync-race")),
            event(Some(KEY), Some("fix/sync-race")),
        ];
        let plan = plan(&events, &Snapshot::default(), OWNER, NOW, &FakeRepo);
        assert_eq!(plan.new_features.len(), 1);
        assert_eq!(plan.new_features[0]["title"], "Sync race");
        assert_eq!(plan.new_branches.len(), 1);
    }

    #[test]
    fn titles_and_slugs_follow_the_contract() {
        assert_eq!(title_from_branch("feat/idea-inbox"), "Idea inbox");
        assert_eq!(title_from_branch("worktree-bold_oak"), "Bold oak");
        assert_eq!(
            title_from_branch("claude/project-thread-9emzgf"),
            "Project thread 9emzgf"
        );
        assert_eq!(title_from_branch("spike/a-b"), "Spike a b");
        assert_eq!(title_from_branch("feat/"), "Feat");
        assert_eq!(slugify("Idea Inbox!"), "idea-inbox");
        assert_eq!(slugify("--Crème brûlée--"), "cr-me-br-l-e");
        assert_eq!(slugify(&"x".repeat(50)).len(), 40);
    }

    #[test]
    fn local_repos_get_provider_other() {
        assert_eq!(provider("local/scratch"), "other");
        assert_eq!(provider("gitlab.example.com/a/b"), "gitlab");
        assert_eq!(project_name("local/scratch"), "scratch");
    }

    struct FakeStore {
        snapshot: Snapshot,
        writes: Vec<String>,
    }

    impl LinkStore for FakeStore {
        fn projects(&mut self) -> Result<Vec<LinkProject>> {
            Ok(self.snapshot.projects.clone())
        }
        fn features(&mut self, _: &[String]) -> Result<Vec<LinkFeature>> {
            Ok(self.snapshot.features.clone())
        }
        fn branches(&mut self, _: &[String]) -> Result<Vec<LinkBranch>> {
            Ok(self.snapshot.branches.clone())
        }
        fn upsert_rows(&mut self, table: &str, rows: &[Value]) -> Result<()> {
            self.writes.push(format!("upsert {table} {}", rows.len()));
            Ok(())
        }
        fn patch_row(&mut self, table: &str, id: &str, _: &Value) -> Result<()> {
            self.writes.push(format!("patch {table} {id}"));
            Ok(())
        }
    }

    #[test]
    fn writes_parents_before_children() {
        let mut store = FakeStore {
            snapshot: Snapshot::default(),
            writes: vec![],
        };
        let events = [event(Some(KEY), Some("feat/a"))];
        let linked = link(&events, &mut store, OWNER, NOW, &FakeRepo).unwrap();
        assert_eq!(
            store.writes,
            [
                "upsert projects 1",
                "upsert features 1",
                "upsert feature_stage_changes 1",
                "upsert feature_branches 1"
            ]
        );
        assert_eq!(linked.projects_created, 1);
        assert_eq!(linked.features_created, 1);
    }

    #[test]
    fn skips_the_server_when_no_event_is_in_git() {
        let mut store = FakeStore {
            snapshot: Snapshot::default(),
            writes: vec![],
        };
        let linked = link(&[event(None, None)], &mut store, OWNER, NOW, &FakeRepo).unwrap();
        assert_eq!(linked, Linked::default());
        assert!(store.writes.is_empty());
    }

    #[test]
    fn helper_agent_worktrees_create_no_feature() {
        let snapshot = Snapshot {
            projects: vec![project("p", Some(KEY), Some("teseo"))],
            ..Snapshot::default()
        };
        let events = [event(Some(KEY), Some("worktree-agent-a2ad66611349c88af"))];
        let plan = plan(&events, &snapshot, OWNER, NOW, &NoCheckout);
        assert!(plan.is_empty(), "{plan:?}");
        for own in [
            "worktree-agent-inbox",
            "worktree-agent-abc",
            "worktree-bold_oak",
            "feat/worktree-agent-a2ad66611349c88af",
        ] {
            assert!(!is_helper_branch(own), "{own}");
        }
    }
}
