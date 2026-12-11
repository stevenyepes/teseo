//! `teseo`: records agent hook events so Teseo can derive focus, steering and waiting time.

mod auth;
mod config;
mod event;
mod features;
mod queue;
mod rest;
mod sync;

use std::io::{BufRead, IsTerminal, Read, Write};

use anyhow::{Context, Result, bail};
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
    /// Sign in to Teseo's Supabase backend with your email and password.
    Login {
        /// Supabase project URL. Defaults to TESEO_SUPABASE_URL or EXPO_PUBLIC_SUPABASE_URL.
        #[arg(long)]
        url: Option<String>,
        /// Supabase anon key. Defaults to TESEO_SUPABASE_ANON_KEY or EXPO_PUBLIC_SUPABASE_ANON_KEY.
        #[arg(long)]
        anon_key: Option<String>,
        #[arg(long)]
        email: Option<String>,
    },
    /// Sign out and delete the stored session.
    Logout,
    /// Show who the CLI is signed in as.
    Whoami,
    /// Print where queued events are stored.
    QueuePath,
    /// Upload queued events to Teseo. Hooks also run this in the background.
    Sync,
    /// Link this repo and branch to a feature (fuzzy title or slug), moving it from Idea to Discovery.
    /// Without a feature, lists the open features of this repo's project.
    Start {
        /// Words from the feature's title or slug.
        feature: Vec<String>,
    },
    /// Start testing the feature linked to this branch, or end it with --done or --bug.
    Test {
        /// It works: stop the testing timer (the feature stays in Testing).
        #[arg(long, conflicts_with = "bug")]
        done: bool,
        /// Found a bug: stop testing and bounce the feature back to Orchestrating.
        #[arg(long)]
        bug: bool,
    },
}

#[derive(Subcommand)]
enum HookTool {
    /// Claude Code hook: reads the hook JSON from stdin.
    ClaudeCode,
    /// Codex hook (CLI and app): reads the hook JSON from stdin.
    Codex,
}

fn main() {
    let command = Cli::parse().command;
    let is_hook = matches!(command, Command::Hook { .. });
    if let Err(err) = run(command) {
        eprintln!("teseo: {err:#}");
        // A hook must never fail or block the agent, so hook errors are reported and swallowed.
        if !is_hook {
            std::process::exit(1);
        }
    }
}

fn run(command: Command) -> Result<()> {
    match command {
        Command::Hook { tool } => {
            let mut input = String::new();
            std::io::stdin().read_to_string(&mut input)?;
            let json: serde_json::Value = serde_json::from_str(&input)?;
            let event = match tool {
                HookTool::ClaudeCode => event::from_claude_code_hook(&json, &event::SystemContext),
                HookTool::Codex => event::from_codex_hook(&json, &event::SystemContext),
            };
            let Some(event) = event else {
                return Ok(());
            };
            let paths = queue::Paths::from_env()?;
            // Tool calls are frequent: keep one `agent_active` per session per window,
            // whichever agent sent it.
            if event.kind == "agent_active"
                && !queue::claim_activity(&paths, &event.session_id, std::time::SystemTime::now())?
            {
                return Ok(());
            }
            queue::append(&paths, &event)?;
            if sync::triggers_upload(&event.kind) {
                sync::spawn_background(&paths)?;
            }
            Ok(())
        }
        Command::Login {
            url,
            anon_key,
            email,
        } => login(url, anon_key, email),
        Command::Logout => logout(),
        Command::Whoami => whoami(),
        Command::QueuePath => {
            println!("{}", queue::Paths::from_env()?.queue.display());
            Ok(())
        }
        Command::Sync => sync_command(),
        Command::Start { feature } => start_command(&feature.join(" ")),
        Command::Test { done, bug } => {
            let action = match (done, bug) {
                (true, _) => features::TestAction::Done,
                (_, true) => features::TestAction::Bug,
                _ => features::TestAction::Start,
            };
            test_command(action)
        }
    }
}

fn env_default(names: &[&str]) -> Option<String> {
    names
        .iter()
        .find_map(|name| std::env::var(name).ok())
        .filter(|value| !value.trim().is_empty())
}

/// Asks for a line on stderr, offering `default` when there is one.
fn prompt(label: &str, default: Option<&str>) -> Result<String> {
    let mut stderr = std::io::stderr();
    match default {
        Some(default) => write!(stderr, "{label} [{default}]: ")?,
        None => write!(stderr, "{label}: ")?,
    }
    stderr.flush()?;
    let mut line = String::new();
    if std::io::stdin().lock().read_line(&mut line)? == 0 {
        bail!("no input for {label}");
    }
    let line = line.trim();
    match (line.is_empty(), default) {
        (false, _) => Ok(line.to_owned()),
        (true, Some(default)) => Ok(default.to_owned()),
        (true, None) => bail!("{label} is required"),
    }
}

fn login(url: Option<String>, anon_key: Option<String>, email: Option<String>) -> Result<()> {
    let path = config::config_path()?;
    // Reuse the previous URL, key and email as defaults when signing in again.
    let previous = config::load(&path).ok().flatten();
    let default_url = env_default(&["TESEO_SUPABASE_URL", "EXPO_PUBLIC_SUPABASE_URL"])
        .or_else(|| previous.as_ref().map(|c| c.supabase_url.clone()));
    let default_key = env_default(&["TESEO_SUPABASE_ANON_KEY", "EXPO_PUBLIC_SUPABASE_ANON_KEY"])
        .or_else(|| previous.as_ref().map(|c| c.anon_key.clone()));
    let default_email = previous.as_ref().map(|c| c.email.clone());

    let url = match url {
        Some(url) => url,
        None => prompt("Supabase URL", default_url.as_deref())?,
    };
    let url = auth::normalize_url(&url)?;
    let anon_key = match anon_key.or(default_key) {
        Some(key) => key,
        None => prompt("Supabase anon key", None)?,
    };
    let email = match email {
        Some(email) => email,
        None => prompt("Email", default_email.as_deref())?,
    };
    let password = rpassword::prompt_password("Password: ").context("reading the password")?;

    let tokens = auth::AuthClient::new(&url, &anon_key)
        .sign_in_with_password(&email, &password)
        .context("signing in")?;
    drop(password);
    let config = auth::config_from_sign_in(&url, &anon_key, &tokens, &email, auth::now());
    config::save(&path, &config)?;
    println!("Signed in as {} ({})", config.email, config.supabase_url);
    Ok(())
}

fn logout() -> Result<()> {
    let path = config::config_path()?;
    let Some(mut config) = config::load(&path)? else {
        println!("Not signed in.");
        return Ok(());
    };
    // Revoke the session on the server when we can, but always forget it locally.
    let revoked = auth::access_token(&path, &mut config)
        .and_then(|token| auth::AuthClient::for_config(&config).sign_out(&token));
    config::remove(&path)?;
    match revoked {
        Ok(()) => println!("Signed out {}.", config.email),
        Err(err) => println!(
            "Signed out {} on this machine (could not revoke the session on the server: {err:#}).",
            config.email
        ),
    }
    Ok(())
}

fn whoami() -> Result<()> {
    let path = config::config_path()?;
    let Some(mut config) = config::load(&path)? else {
        bail!("not signed in; run `teseo login`");
    };
    let token = auth::access_token(&path, &mut config)?;
    let user = auth::AuthClient::for_config(&config).user(&token)?;
    println!("{}", user.email.as_deref().unwrap_or(&config.email));
    println!("user id:  {}", user.id);
    println!("supabase: {}", config.supabase_url);
    println!("config:   {}", path.display());
    Ok(())
}

fn sync_command() -> Result<()> {
    let paths = queue::Paths::from_env()?;
    let Some(report) = sync::run(&paths)? else {
        println!("Another sync is running.");
        return Ok(());
    };
    if report.dropped_invalid > 0 {
        eprintln!(
            "teseo: dropped {} unreadable queue lines",
            report.dropped_invalid
        );
    }
    if report.uploaded == 0 {
        println!("Nothing to sync.");
    } else {
        let plural = if report.uploaded == 1 { "" } else { "s" };
        println!("Uploaded {} event{plural}.", report.uploaded);
    }
    Ok(())
}

/// The place this command runs in and a signed-in Supabase client.
fn feature_context() -> Result<(features::Place, rest::Rest)> {
    let cwd = std::env::current_dir().context("reading the current directory")?;
    let place = features::current_place(&cwd.to_string_lossy())?;
    let path = config::config_path()?;
    let Some(mut config) = config::load(&path)? else {
        bail!("not signed in; run `teseo login`");
    };
    let token = auth::access_token(&path, &mut config)?;
    Ok((place, rest::Rest::new(&config, token)))
}

fn start_command(query: &str) -> Result<()> {
    let (place, mut store) = feature_context()?;
    if !query.trim().is_empty() {
        println!("{}", features::start(&mut store, &place, query, &now())?);
        return Ok(());
    }
    let open = features::startable(&mut store, &place)?;
    if open.is_empty() {
        println!(
            "No open features in the {} project. Capture one in the app first.",
            place.folder()
        );
        return Ok(());
    }
    println!("Open features for {}:", place.folder());
    for (i, feature) in open.iter().enumerate() {
        println!("{:>3}. {}", i + 1, features::describe(feature));
    }
    if !std::io::stdin().is_terminal() {
        println!("Run `teseo start <feature>` with words from a title or slug.");
        return Ok(());
    }
    let answer = prompt("Feature number or name", None)?;
    let feature = match answer.parse::<usize>() {
        Ok(n) if (1..=open.len()).contains(&n) => &open[n - 1],
        Ok(n) => bail!("pick a number from 1 to {}, got {n}", open.len()),
        Err(_) => features::find_feature(&open, &answer)?,
    };
    println!(
        "{}",
        features::start_feature(&mut store, &place, feature, &now())?
    );
    Ok(())
}

fn test_command(action: features::TestAction) -> Result<()> {
    let (place, mut store) = feature_context()?;
    println!("{}", features::test(&mut store, &place, action, &now())?);
    Ok(())
}

fn now() -> String {
    use event::Context;
    event::SystemContext.now()
}
