# Codex hook fixtures

Real hook stdin from `codex-cli` 0.176.0 (`codex exec` with a `hooks.json` that saved stdin to a file), used by the tests in `src/event.rs`. Paths are rewritten to `/home/me/...`. Except for `interrupt.json`, the runs used a local stub model provider, so `model` is `fake-model`, and the prompt and replies are placeholder text. The JSON schemas are in the Codex repo under `codex-rs/hooks/schema/generated`.
