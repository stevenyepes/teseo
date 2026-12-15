# GitHub API fixtures

Responses the PR poller (`src/prs.rs`) reads, used by its tests.

- `pulls.json`, `timeline_36.json`, `check_runs_36.json`: recorded from `stevenyepes/teseo` on 2026-12-14 with `gh api` (`/pulls?state=all&sort=updated&direction=desc`, `/issues/36/timeline`, `/commits/<sha>/check-runs`), cut down to the fields the poller reads.
- `timeline_reviewed.json`, `check_runs_failed.json`: made by hand in the same shapes, because the recorded repo has no reviews or failing checks: a draft round trip, a review request, changes requested, approval, a dismissed review, close and reopen, plus comment and review bodies the poller must never store.
- `pull_36.json`: recorded from the same repo on 2026-12-15 with `gh api repos/stevenyepes/teseo/pulls/36`, cut down to the fields the poller reads (size, `merge_commit_sha`, `body`); the body is shortened.
- `pull_revert.json`: made by hand in the same shape, as GitHub's revert button would write PR 40 reverting PR 36 (title `Revert "<title>"`, body `Reverts stevenyepes/teseo#36`), because the recorded repo has no revert. Its body holds text the poller must never store.
