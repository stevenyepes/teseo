//! `teseo`: captures context switches and agent waits from your tools.

mod event;
mod queue;

use std::io::Read;

use anyhow::{Result, bail};
use clap::{Parser, Subcommand};

use event::AgentEvent;

#[derive(Parser)]
#[command(name = "teseo", version, about)]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// Record an event from a tool hook.
    Hook {
        #[command(subcommand)]
        source: HookSource,
    },
    /// Print where queued events are stored.
    QueuePath,
    /// Upload queued events to Teseo (not implemented yet).
    Sync,
}

#[derive(Subcommand)]
enum HookSource {
    /// Claude Code hook: reads the hook JSON from stdin.
    ClaudeCode,
    /// Git hook, e.g. `teseo hook git commit --ref "$(git rev-parse HEAD)"`.
    Git {
        /// Event kind, e.g. `commit`.
        kind: String,
        /// Commit sha or other reference.
        #[arg(long = "ref")]
        reference: Option<String>,
    },
}

fn main() -> Result<()> {
    match Cli::parse().command {
        Command::Hook { source } => {
            let event = match source {
                HookSource::ClaudeCode => {
                    let mut input = String::new();
                    std::io::stdin().read_to_string(&mut input)?;
                    let json: serde_json::Value = serde_json::from_str(&input)?;
                    match event::from_claude_code_hook(&json) {
                        Some(event) => event,
                        // Unknown hook: succeed silently so Claude Code is never blocked.
                        None => return Ok(()),
                    }
                }
                HookSource::Git { kind, reference } => {
                    let mut event = AgentEvent::new("git", &kind);
                    event.r#ref = reference;
                    event
                }
            };
            queue::append(&event)
        }
        Command::QueuePath => {
            println!("{}", queue::queue_path()?.display());
            Ok(())
        }
        Command::Sync => bail!("`teseo sync` is not implemented yet"),
    }
}
