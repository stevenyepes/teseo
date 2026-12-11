//! `teseo start` and `teseo test`: link the current repo and branch to a
//! feature, and toggle testing from the terminal (J2, J4).
//!
//! These mirror the app's board actions (`apps/app/src/features/board/actions.ts`):
//! every stage move writes a `feature_stage_changes` row, leaving Testing ends
//! the open testing session, and a bug found while testing moves the feature
//! back to Orchestrating (a bounce-back). They talk to Supabase directly, so
//! they need the network; hooks never call them.

use anyhow::{Result, bail};
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Project {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub repo_name: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Feature {
    pub id: String,
    pub project_id: String,
    pub title: String,
    #[serde(default)]
    pub slug: Option<String>,
    pub stage: String,
    #[serde(default)]
    pub repo_path: Option<String>,
    #[serde(default)]
    pub branch: Option<String>,
    #[serde(default)]
    pub stage_changed_at: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct TestingSession {
    pub id: String,
    pub feature_id: String,
    pub started_at: String,
}

/// The rows these commands read and write, behind a trait so tests run without Supabase.
pub trait Store {
    /// Projects (not archived) whose `repo_name` is the repo folder name.
    fn projects_for_repo(&mut self, repo_name: &str) -> Result<Vec<Project>>;
    /// All projects that are not archived, for error messages.
    fn projects(&mut self) -> Result<Vec<Project>>;
    /// Features of these projects, most recently moved first.
    fn features(&mut self, project_ids: &[String]) -> Result<Vec<Feature>>;
    fn update_feature(&mut self, id: &str, changes: &Value) -> Result<()>;
    fn insert(&mut self, table: &str, row: &Value) -> Result<()>;
    /// Testing sessions of the feature that have not ended.
    fn open_testing(&mut self, feature_id: &str) -> Result<Vec<TestingSession>>;
    fn end_testing(&mut self, feature_id: &str, at: &str) -> Result<()>;
    /// Clears `branch` on other features linked to this repo and branch.
    fn unlink_others(&mut self, repo_path: &str, branch: &str, keep_id: &str) -> Result<()>;
}

/// Where the command runs: the main checkout (as hooks record it, shared by every worktree)
/// and the branch checked out here.
#[derive(Debug, Clone, PartialEq)]
pub struct Place {
    pub repo_path: String,
    pub branch: String,
}

impl Place {
    /// The repo folder name, matched against `projects.repo_name`.
    pub fn folder(&self) -> &str {
        self.repo_path
            .trim_end_matches('/')
            .rsplit('/')
            .next()
            .unwrap_or("")
    }
}

/// Finds the repo and branch of `cwd` with git, like the hooks do.
pub fn current_place(cwd: &str) -> Result<Place> {
    use crate::event::{Context, SystemContext};
    let Some(workspace) = SystemContext.workspace(cwd) else {
        bail!("not inside a git repository; run this from the feature's repo");
    };
    let Some(branch) = SystemContext.branch(workspace.checkout()) else {
        bail!(
            "HEAD is detached in {}; check out the feature's branch first",
            workspace.checkout()
        );
    };
    Ok(Place {
        repo_path: workspace.repo_path,
        branch,
    })
}

fn stage_label(stage: &str) -> &str {
    match stage {
        "idea" => "Idea",
        "discovery" => "Discovery",
        "orchestrating" => "Orchestrating",
        "testing" => "Testing",
        "done" => "Done",
        other => other,
    }
}

/// The projects for this repo and their features that are not Done.
fn open_features(store: &mut impl Store, place: &Place) -> Result<Vec<Feature>> {
    let folder = place.folder();
    let projects = store.projects_for_repo(folder)?;
    if projects.is_empty() {
        let others = store.projects().unwrap_or_default();
        bail!("{}", no_project_message(folder, &others));
    }
    let ids: Vec<String> = projects.into_iter().map(|p| p.id).collect();
    let mut features = store.features(&ids)?;
    features.retain(|f| f.stage != "done");
    Ok(features)
}

/// Explains that no project matches this folder, listing the repo names that
/// would, and how to fix it in the app.
fn no_project_message(folder: &str, projects: &[Project]) -> String {
    let mut out = format!("no Teseo project has the repo name {folder:?} (this folder's name).");
    if !projects.is_empty() {
        out.push_str("\nProjects and the repo folder each one expects:");
        for p in projects {
            let repo = p.repo_name.as_deref().unwrap_or("-");
            out.push_str(&format!("\n  {}  ({repo})", p.name));
        }
    }
    out.push_str(&format!(
        "\nIn the app, open a feature of the project you want and set its repo folder to {folder:?}, \
         or create a project named after this folder."
    ));
    out
}

/// Lists the features `teseo start` can pick in this repo, most recently moved first.
pub fn startable(store: &mut impl Store, place: &Place) -> Result<Vec<Feature>> {
    open_features(store, place)
}

/// One line per feature for lists and errors.
pub fn describe(feature: &Feature) -> String {
    let slug = feature.slug.as_deref().unwrap_or("-");
    format!(
        "{}  ({slug}, {})",
        feature.title,
        stage_label(&feature.stage)
    )
}

/// Same rules as the app's `slugify`, for ASCII text.
pub fn slugify(text: &str) -> String {
    let mut out = String::new();
    for c in text.to_lowercase().chars() {
        if c.is_ascii_alphanumeric() {
            out.push(c);
        } else if !out.is_empty() && !out.ends_with('-') {
            out.push('-');
        }
    }
    let out = out.trim_end_matches('-');
    out.chars().take(40).collect::<String>()
}

/// How well `query` matches a feature: lower is better, `None` is no match.
fn match_rank(feature: &Feature, query: &str) -> Option<u8> {
    let query = query.trim().to_lowercase();
    let query_slug = slugify(&query);
    let title = feature.title.to_lowercase();
    let slug = feature.slug.as_deref().unwrap_or("").to_lowercase();
    let fields = [title.as_str(), slug.as_str()];
    let any = |f: &dyn Fn(&str) -> bool| fields.iter().any(|field| !field.is_empty() && f(field));

    if any(&|f| f == query) || (!query_slug.is_empty() && slug == query_slug) {
        return Some(0);
    }
    if any(&|f| f.starts_with(&query)) {
        return Some(1);
    }
    if any(&|f| f.contains(&query)) || (!query_slug.is_empty() && slug.contains(&query_slug)) {
        return Some(2);
    }
    let words: Vec<&str> = query.split_whitespace().collect();
    if !words.is_empty() && words.iter().all(|w| title.contains(w) || slug.contains(w)) {
        return Some(3);
    }
    if any(&|f| is_subsequence(&query, f)) {
        return Some(4);
    }
    None
}

fn is_subsequence(needle: &str, haystack: &str) -> bool {
    let mut rest = haystack.chars();
    needle
        .chars()
        .filter(|c| !c.is_whitespace())
        .all(|c| rest.any(|h| h == c))
}

/// Fuzzy-matches a title or slug: exact, then prefix, then substring, then all
/// words, then the letters in order. Several features at the best level is an
/// error that lists them, so a vague query never picks the wrong one.
pub fn find_feature<'a>(features: &'a [Feature], query: &str) -> Result<&'a Feature> {
    if query.trim().is_empty() {
        bail!("give a feature title or slug");
    }
    let ranked: Vec<(u8, &Feature)> = features
        .iter()
        .filter_map(|f| match_rank(f, query).map(|rank| (rank, f)))
        .collect();
    let Some(best) = ranked.iter().map(|(rank, _)| *rank).min() else {
        bail!("no open feature matches {query:?}; run `teseo start` to list them");
    };
    let matches: Vec<&Feature> = ranked
        .into_iter()
        .filter(|(rank, _)| *rank == best)
        .map(|(_, f)| f)
        .collect();
    if let [only] = matches.as_slice() {
        return Ok(only);
    }
    let list: Vec<String> = matches
        .iter()
        .map(|f| format!("  {}", describe(f)))
        .collect();
    bail!(
        "{query:?} matches {} features; be more specific:\n{}",
        matches.len(),
        list.join("\n")
    );
}

fn record_change(
    store: &mut impl Store,
    feature_id: &str,
    from: &str,
    to: &str,
    at: &str,
) -> Result<()> {
    store.insert(
        "feature_stage_changes",
        &json!({
            "id": uuid::Uuid::new_v4(),
            "feature_id": feature_id,
            "from_stage": from,
            "to_stage": to,
            "changed_at": at,
        }),
    )
}

/// `teseo start <query>`: links this repo and branch to the feature and moves
/// it from Idea to Discovery. Returns the message to print.
pub fn start(store: &mut impl Store, place: &Place, query: &str, now: &str) -> Result<String> {
    let features = open_features(store, place)?;
    let feature = find_feature(&features, query)?.clone();
    start_feature(store, place, &feature, now)
}

/// Links this repo and branch to `feature` (one of [`startable`]) and moves it
/// from Idea to Discovery.
pub fn start_feature(
    store: &mut impl Store,
    place: &Place,
    feature: &Feature,
    now: &str,
) -> Result<String> {
    let already_linked = feature.repo_path.as_deref() == Some(&place.repo_path)
        && feature.branch.as_deref() == Some(&place.branch);
    let moves = feature.stage == "idea";

    // One branch belongs to one feature, so sessions on it link without doubt.
    store.unlink_others(&place.repo_path, &place.branch, &feature.id)?;
    let mut changes = json!({ "repo_path": place.repo_path, "branch": place.branch });
    if moves {
        changes["stage"] = json!("discovery");
        changes["stage_changed_at"] = json!(now);
    }
    if moves || !already_linked {
        store.update_feature(&feature.id, &changes)?;
    }
    if moves {
        record_change(store, &feature.id, "idea", "discovery", now)?;
    }

    let stage = if moves {
        "discovery"
    } else {
        feature.stage.as_str()
    };
    let verb = if already_linked {
        "Already on"
    } else {
        "Started"
    };
    Ok(format!(
        "{verb} {} on {} ({}).",
        feature.title,
        place.branch,
        stage_label(stage)
    ))
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum TestAction {
    /// Start testing (moving the feature to Testing if needed).
    Start,
    /// Stop the testing timer; the feature stays in Testing.
    Done,
    /// Found a bug: back to Orchestrating, counted as a bounce-back.
    Bug,
}

/// The feature on this branch: the `teseo start` link first, then a feature
/// whose slug is a word in the branch name, like the app's session linking.
fn linked_feature(store: &mut impl Store, place: &Place) -> Result<Feature> {
    let features = open_features(store, place)?;
    let repo = place.repo_path.trim_end_matches('/');
    if let Some(f) = features.iter().find(|f| {
        f.repo_path.as_deref().map(|p| p.trim_end_matches('/')) == Some(repo)
            && f.branch.as_deref() == Some(&place.branch)
    }) {
        return Ok(f.clone());
    }
    let branch = place.branch.to_lowercase();
    let mut by_slug: Vec<&Feature> = features
        .iter()
        .filter(|f| {
            f.slug
                .as_deref()
                .is_some_and(|s| !s.is_empty() && contains_word(&branch, &s.to_lowercase()))
        })
        .collect();
    // Longest slug wins, then the most recent move (features come newest first).
    by_slug.sort_by_key(|f| std::cmp::Reverse(f.slug.as_deref().map_or(0, str::len)));
    match by_slug.first() {
        Some(f) => Ok((*f).clone()),
        None => bail!(
            "no open feature is linked to {}; run `teseo start <feature>` first",
            place.branch
        ),
    }
}

fn contains_word(haystack: &str, word: &str) -> bool {
    let is_word = |c: Option<char>| c.is_some_and(|c| c.is_ascii_alphanumeric());
    haystack.match_indices(word).any(|(at, _)| {
        !is_word(haystack[..at].chars().next_back())
            && !is_word(haystack[at + word.len()..].chars().next())
    })
}

/// `teseo test`, `teseo test --done` and `teseo test --bug`. Returns the message to print.
pub fn test(
    store: &mut impl Store,
    place: &Place,
    action: TestAction,
    now: &str,
) -> Result<String> {
    let feature = linked_feature(store, place)?;
    let open = store.open_testing(&feature.id)?;
    match action {
        TestAction::Start => {
            if let Some(session) = open.first() {
                return Ok(format!(
                    "Already testing {} since {}.",
                    feature.title, session.started_at
                ));
            }
            if feature.stage != "testing" {
                store.update_feature(
                    &feature.id,
                    &json!({ "stage": "testing", "stage_changed_at": now }),
                )?;
                record_change(store, &feature.id, &feature.stage, "testing", now)?;
            }
            store.insert(
                "testing_sessions",
                &json!({ "id": uuid::Uuid::new_v4(), "feature_id": feature.id, "started_at": now }),
            )?;
            Ok(format!(
                "Testing {}. Run `teseo test --done` when it works, or `teseo test --bug` if it doesn't.",
                feature.title
            ))
        }
        TestAction::Done => {
            if open.is_empty() {
                bail!(
                    "{} is not being tested; run `teseo test` to start",
                    feature.title
                );
            }
            store.end_testing(&feature.id, now)?;
            Ok(format!(
                "Stopped testing {}. It stays in Testing until you move it to Done in the app.",
                feature.title
            ))
        }
        TestAction::Bug => {
            if feature.stage != "testing" {
                bail!(
                    "{} is in {}, not Testing, so there is nothing to bounce back",
                    feature.title,
                    stage_label(&feature.stage)
                );
            }
            store.update_feature(
                &feature.id,
                &json!({ "stage": "orchestrating", "stage_changed_at": now }),
            )?;
            record_change(store, &feature.id, "testing", "orchestrating", now)?;
            // Leaving Testing always stops the testing timer.
            store.end_testing(&feature.id, now)?;
            Ok(format!("Bounced {} back to Orchestrating.", feature.title))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const REPO: &str = "/home/me/teseo";
    const NOW: &str = "2026-12-11T10:00:00Z";

    #[derive(Default)]
    struct Fake {
        projects: Vec<Project>,
        features: Vec<Feature>,
        testing: Vec<(TestingSession, Option<String>)>,
        changes: Vec<Value>,
    }

    impl Fake {
        fn feature(&self, id: &str) -> &Feature {
            self.features.iter().find(|f| f.id == id).unwrap()
        }
    }

    impl Store for Fake {
        fn projects_for_repo(&mut self, repo_name: &str) -> Result<Vec<Project>> {
            Ok(self
                .projects
                .iter()
                .filter(|p| p.repo_name.as_deref() == Some(repo_name))
                .cloned()
                .collect())
        }

        fn projects(&mut self) -> Result<Vec<Project>> {
            Ok(self.projects.clone())
        }

        fn features(&mut self, project_ids: &[String]) -> Result<Vec<Feature>> {
            Ok(self
                .features
                .iter()
                .filter(|f| project_ids.contains(&f.project_id))
                .cloned()
                .collect())
        }

        fn update_feature(&mut self, id: &str, changes: &Value) -> Result<()> {
            let f = self.features.iter_mut().find(|f| f.id == id).unwrap();
            for (key, value) in changes.as_object().unwrap() {
                let text = value.as_str().map(str::to_owned);
                match key.as_str() {
                    "stage" => f.stage = text.unwrap(),
                    "stage_changed_at" => f.stage_changed_at = text,
                    "repo_path" => f.repo_path = text,
                    "branch" => f.branch = text,
                    other => panic!("unexpected column {other}"),
                }
            }
            Ok(())
        }

        fn insert(&mut self, table: &str, row: &Value) -> Result<()> {
            match table {
                "feature_stage_changes" => self.changes.push(row.clone()),
                "testing_sessions" => self.testing.push((
                    TestingSession {
                        id: row["id"].as_str().unwrap().to_owned(),
                        feature_id: row["feature_id"].as_str().unwrap().to_owned(),
                        started_at: row["started_at"].as_str().unwrap().to_owned(),
                    },
                    None,
                )),
                other => panic!("unexpected table {other}"),
            }
            Ok(())
        }

        fn open_testing(&mut self, feature_id: &str) -> Result<Vec<TestingSession>> {
            Ok(self
                .testing
                .iter()
                .filter(|(s, end)| s.feature_id == feature_id && end.is_none())
                .map(|(s, _)| s.clone())
                .collect())
        }

        fn end_testing(&mut self, feature_id: &str, at: &str) -> Result<()> {
            for (s, end) in &mut self.testing {
                if s.feature_id == feature_id && end.is_none() {
                    *end = Some(at.to_owned());
                }
            }
            Ok(())
        }

        fn unlink_others(&mut self, repo_path: &str, branch: &str, keep_id: &str) -> Result<()> {
            for f in &mut self.features {
                if f.id != keep_id
                    && f.repo_path.as_deref() == Some(repo_path)
                    && f.branch.as_deref() == Some(branch)
                {
                    f.branch = None;
                }
            }
            Ok(())
        }
    }

    fn feature(id: &str, title: &str, stage: &str) -> Feature {
        Feature {
            id: id.to_owned(),
            project_id: "p1".to_owned(),
            title: title.to_owned(),
            slug: Some(slugify(title)),
            stage: stage.to_owned(),
            repo_path: None,
            branch: None,
            stage_changed_at: None,
        }
    }

    fn fake(features: Vec<Feature>) -> Fake {
        Fake {
            projects: vec![
                Project {
                    id: "p1".into(),
                    name: "Teseo".into(),
                    repo_name: Some("teseo".into()),
                },
                Project {
                    id: "p2".into(),
                    name: "Other".into(),
                    repo_name: Some("other".into()),
                },
            ],
            features,
            ..Fake::default()
        }
    }

    fn place(branch: &str) -> Place {
        Place {
            repo_path: REPO.to_owned(),
            branch: branch.to_owned(),
        }
    }

    fn change(row: &Value) -> (String, String) {
        (
            row["from_stage"].as_str().unwrap().to_owned(),
            row["to_stage"].as_str().unwrap().to_owned(),
        )
    }

    #[test]
    fn slugify_matches_the_app() {
        assert_eq!(slugify("Idea inbox!"), "idea-inbox");
        assert_eq!(slugify("  --Week view, v2--  "), "week-view-v2");
        assert_eq!(slugify(&"a".repeat(50)).len(), 40);
    }

    #[test]
    fn fuzzy_matching_prefers_the_closest_match() {
        let features = vec![
            feature("f1", "Idea inbox", "idea"),
            feature("f2", "Week view", "idea"),
            feature("f3", "Week view export", "idea"),
            feature("f4", "Context switch prompt", "idea"),
        ];
        let find = |q| find_feature(&features, q).map(|f| f.id.clone());
        // Exact title or slug, in any case.
        assert_eq!(find("week view").unwrap(), "f2");
        assert_eq!(find("Week-View").unwrap(), "f2");
        // Prefix, substring, words in any order, letters in order.
        assert_eq!(find("idea").unwrap(), "f1");
        assert_eq!(find("switch").unwrap(), "f4");
        assert_eq!(find("prompt context").unwrap(), "f4");
        assert_eq!(find("ctxsw").unwrap(), "f4");
        assert!(find("billing").is_err());
    }

    #[test]
    fn ambiguous_queries_list_the_candidates() {
        let features = vec![
            feature("f2", "Week view", "idea"),
            feature("f3", "Week view export", "idea"),
        ];
        let err = find_feature(&features, "wee").unwrap_err().to_string();
        assert!(err.contains("matches 2 features"), "{err}");
        assert!(err.contains("Week view export"), "{err}");
    }

    #[test]
    fn start_links_the_branch_and_moves_idea_to_discovery() {
        let mut store = fake(vec![feature("f1", "Idea inbox", "idea")]);
        let msg = start(&mut store, &place("feat/inbox"), "inbox", NOW).unwrap();
        assert_eq!(msg, "Started Idea inbox on feat/inbox (Discovery).");
        let f = store.feature("f1");
        assert_eq!(f.stage, "discovery");
        assert_eq!(f.stage_changed_at.as_deref(), Some(NOW));
        assert_eq!(f.repo_path.as_deref(), Some(REPO));
        assert_eq!(f.branch.as_deref(), Some("feat/inbox"));
        assert_eq!(store.changes.len(), 1);
        assert_eq!(
            change(&store.changes[0]),
            ("idea".into(), "discovery".into())
        );
        assert_eq!(store.changes[0]["changed_at"], NOW);
    }

    #[test]
    fn start_keeps_later_stages_and_takes_the_branch_from_other_features() {
        let mut old = feature("f1", "Idea inbox", "orchestrating");
        old.repo_path = Some(REPO.into());
        old.branch = Some("main".into());
        let mut store = fake(vec![old, feature("f2", "Week view", "orchestrating")]);
        let msg = start(&mut store, &place("main"), "week", NOW).unwrap();
        assert_eq!(msg, "Started Week view on main (Orchestrating).");
        assert_eq!(store.feature("f2").stage, "orchestrating");
        assert_eq!(store.feature("f2").branch.as_deref(), Some("main"));
        assert_eq!(store.feature("f1").branch, None);
        assert!(store.changes.is_empty());

        // Running it again changes nothing.
        let msg = start(&mut store, &place("main"), "week", NOW).unwrap();
        assert_eq!(msg, "Already on Week view on main (Orchestrating).");
        assert!(store.changes.is_empty());
    }

    #[test]
    fn start_only_looks_at_open_features_of_this_repo() {
        let mut other = feature("f2", "Idea inbox", "idea");
        other.project_id = "p2".into();
        let done = feature("f3", "Idea inbox v0", "done");
        let mut store = fake(vec![other, done]);
        assert!(start(&mut store, &place("main"), "inbox", NOW).is_err());

        let mut store = fake(vec![]);
        let err = start(
            &mut store,
            &Place {
                repo_path: "/home/me/unknown".into(),
                branch: "main".into(),
            },
            "inbox",
            NOW,
        )
        .unwrap_err();
        let message = err.to_string();
        assert!(message.contains("\"unknown\""), "{message}");
        // Names the repo folder each project expects, so a mismatch is easy to fix.
        assert!(message.contains("(teseo)"), "{message}");
    }

    #[test]
    fn test_starts_testing_on_the_linked_feature() {
        let mut f = feature("f1", "Idea inbox", "orchestrating");
        f.repo_path = Some(format!("{REPO}/"));
        f.branch = Some("feat/x".into());
        let mut store = fake(vec![f, feature("f2", "Week view", "orchestrating")]);
        let msg = test(&mut store, &place("feat/x"), TestAction::Start, NOW).unwrap();
        assert!(msg.starts_with("Testing Idea inbox."), "{msg}");
        assert_eq!(store.feature("f1").stage, "testing");
        assert_eq!(
            change(&store.changes[0]),
            ("orchestrating".into(), "testing".into())
        );
        assert_eq!(store.open_testing("f1").unwrap().len(), 1);

        // A second start keeps the one open session.
        let msg = test(&mut store, &place("feat/x"), TestAction::Start, NOW).unwrap();
        assert!(msg.starts_with("Already testing"), "{msg}");
        assert_eq!(store.testing.len(), 1);
        assert_eq!(store.changes.len(), 1);
    }

    #[test]
    fn test_done_stops_the_timer_and_keeps_the_stage() {
        let mut store = fake(vec![feature("f1", "Idea inbox", "testing")]);
        let here = place("feat/idea-inbox");
        assert!(test(&mut store, &here, TestAction::Done, NOW).is_err());
        test(&mut store, &here, TestAction::Start, NOW).unwrap();
        // Already in Testing: no stage change.
        assert!(store.changes.is_empty());
        test(&mut store, &here, TestAction::Done, "2026-12-11T10:30:00Z").unwrap();
        assert!(store.open_testing("f1").unwrap().is_empty());
        assert_eq!(store.testing[0].1.as_deref(), Some("2026-12-11T10:30:00Z"));
        assert_eq!(store.feature("f1").stage, "testing");
    }

    #[test]
    fn test_bug_bounces_back_to_orchestrating() {
        let mut store = fake(vec![feature("f1", "Idea inbox", "orchestrating")]);
        let here = place("feat/idea-inbox");
        assert!(test(&mut store, &here, TestAction::Bug, NOW).is_err());
        test(&mut store, &here, TestAction::Start, NOW).unwrap();
        let msg = test(&mut store, &here, TestAction::Bug, NOW).unwrap();
        assert_eq!(msg, "Bounced Idea inbox back to Orchestrating.");
        assert_eq!(store.feature("f1").stage, "orchestrating");
        let moves: Vec<_> = store.changes.iter().map(change).collect();
        assert_eq!(
            moves,
            vec![
                ("orchestrating".into(), "testing".into()),
                ("testing".into(), "orchestrating".into())
            ]
        );
        assert!(store.open_testing("f1").unwrap().is_empty());
    }

    #[test]
    fn test_falls_back_to_a_slug_in_the_branch_name() {
        let mut store = fake(vec![
            feature("f1", "Inbox", "orchestrating"),
            feature("f2", "Idea inbox", "orchestrating"),
        ]);
        test(
            &mut store,
            &place("feat/idea-inbox"),
            TestAction::Start,
            NOW,
        )
        .unwrap();
        assert_eq!(store.feature("f2").stage, "testing");
        // "inbox" is part of a longer word here, so it does not match.
        assert!(test(&mut store, &place("feat/inboxes"), TestAction::Start, NOW).is_err());
    }

    #[test]
    fn folder_is_the_last_path_segment() {
        assert_eq!(place("main").folder(), "teseo");
        let p = Place {
            repo_path: "/x/y/".into(),
            branch: "b".into(),
        };
        assert_eq!(p.folder(), "y");
    }
}
