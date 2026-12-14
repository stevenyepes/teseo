# GitHub API fixtures

Responses the PR poller (`src/prs.rs`) reads, used by its tests.

- `pulls.json`, `timeline_36.json`, `check_runs_36.json`: recorded from `stevenyepes/teseo` on 2026-12-14 with `gh api` (`/pulls?state=all&sort=updated&direction=desc`, `/issues/36/timeline`, `/commits/<sha>/check-runs`), cut down to the fields the poller reads.
- `timeline_reviewed.json`, `check_runs_failed.json`: made by hand in the same shapes, because the recorded repo has no reviews or failing checks: a draft round trip, a review request, changes requested, approval, a dismissed review, close and reopen, plus comment and review bodies the poller must never store.
