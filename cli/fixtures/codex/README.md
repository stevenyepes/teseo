# Codex hook fixtures

Real hook stdin from `codex-cli` 0.176.0 (`codex exec` with a `hooks.json` that saved stdin to a file), used by the tests in `src/event.rs`. Paths are rewritten to `/home/me/...`. Except for `interrupt.json`, the runs used a local stub model provider, so `model` is `fake-model`, and the prompt and replies are placeholder text. The JSON schemas are in the Codex repo under `codex-rs/hooks/schema/generated`.

`post_model_request.json` (V2.15) is not a capture: Codex runs a hook only once you trust it, and trusting it non-interactively was not possible where V2.15 was built. It follows the `PostModelRequest` input schema of codex-cli 0.177.4 (`codex-rs/hooks/schema/generated/model-request.command.input.schema.json` at tag `rust-v0.177.4`) field for field, with the usage a stub provider returned. Replace it with a real capture when convenient.
