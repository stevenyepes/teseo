//! `teseo`: records agent hook events so Teseo can derive focus, steering and waiting time.

mod event;
mod queue;

use std::io::Read;

use anyhow::{Result, bail};
use clap::{Parser, Subcommand};

#[derive(Parser)]
#[command(name = "teseo", version, about)]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// Record an event from an agent hook.
    Hook {
        #[command(subcommand)]
        tool: HookTool,
    },
    /// Print where queued events are stored.
    QueuePath,
    /// Upload queued events to Teseo (not implemented yet).
    Sync,
}

#[derive(Subcommand)]
enum HookTool {
    /// Claude Code hook: reads the hook JSON from stdin.
    ClaudeCode,
}

fn main() {
    // A hook must never fail or block the agent, so errors are reported and swallowed.
    if let Err(err) = run() {
        eprintln!("teseo: {err:#}");
    }
}

fn run() -> Result<()> {
    match Cli::parse().command {
        Command::Hook {
            tool: HookTool::ClaudeCode,
        } => {
            let mut input = String::new();
            std::io::stdin().read_to_string(&mut input)?;
            let json: serde_json::Value = serde_json::from_str(&input)?;
            match event::from_claude_code_hook(&json, &event::SystemContext) {
                Some(event) => queue::append(&event),
                None => Ok(()),
            }
        }
        Command::QueuePath => {
            println!("{}", queue::queue_path()?.display());
            Ok(())
        }
        Command::Sync => bail!("`teseo sync` is not implemented yet"),
    }
}
