# Claude Code hook fixtures

Hook stdin for the hooks added in V2.9, used by the tests in `src/event.rs`. Paths are rewritten to `/home/me/...`.

- `stop_failure.json` is real: captured from Claude Code 2.1.346 (`claude -p --settings` with a hook that saved stdin), in a container where Claude Code wasn't signed in, so the error is `authentication_failed`.
- The others could not be captured there (no signed-in Claude Code), so they are built field for field from the hook input types in `@anthropic-ai/claude-agent-sdk` 0.3.346 (`sdk.d.ts`: `StopHookInput`, `InterruptHookInput`, `TaskCreatedHookInput`, `TaskCompletedHookInput`, `CwdChangedHookInput`, `SubagentStopHookInput`, `PostToolUseHookInput`, plus `BaseHookInput`). Replace them with real captures when convenient: run Claude Code with every hook pointing at `tee -a /tmp/payloads.jsonl`.
- `transcript.jsonl` and `subagent_transcript.jsonl` (V2.15) follow the line shape of a real Claude Code 2.1.346 transcript (the assistant line of the failed capture above: `type`, `timestamp`, `message.id`, `message.model`, `message.usage`), with made-up messages: one written as three content-block lines with the same usage, a `<synthetic>` error message, a broken line, two models, and text marked `secret` that must never reach a row.
