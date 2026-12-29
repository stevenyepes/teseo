//! `teseo`: records agent hook events so Teseo can derive focus, steering and waiting time.

mod auth;
mod config;
mod event;
mod features;
mod github;
mod ignore;
mod install;
mod link;
mod machine;
mod presence;
mod prs;
mod queue;
mod rest;
mod service;
mod sync;
mod tokens;
mod workspace;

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
    ///
    /// With --github, save a read-only GitHub token instead, so `teseo sync` can follow your
    /// pull requests. Not needed when the GitHub CLI is signed in (`gh auth token`).
    Login {
        /// Save a GitHub token (fine-grained, read-only: Pull requests and Actions, or a classic
        /// token with `repo`) for the pull request poller.
        #[arg(long, conflicts_with_all = ["url", "anon_key", "email"])]
        github: bool,
        /// Supabase project URL. Defaults to TESEO_SUPABASE_URL or EXPO_PUBLIC_SUPABASE_URL.
        #[arg(long)]
        url: Option<String>,
        /// Supabase anon key. Defaults to TESEO_SUPABASE_ANON_KEY or EXPO_PUBLIC_SUPABASE_ANON_KEY.
        #[arg(long)]
        anon_key: Option<String>,
        #[arg(long)]
        email: Option<String>,
        /// Read the password (with --github, the token) from stdin instead of prompting.
        #[arg(long)]
        password_stdin: bool,
    },
    /// Sign out and delete the stored session.
    Logout,
    /// Show who the CLI is signed in as.
    Whoami,
    /// Print where queued events are stored.
    QueuePath,
    /// Upload queued events to Teseo. Hooks also run this in the background.
    ///
    /// Before uploading, it creates a project for each new repo (keyed by its origin remote)
    /// and a feature for each new branch, so agent work shows on the board with no setup.
    /// Default branches (main, master, develop, release/*) and folders outside git stay
    /// unassigned. Ignored repos (`teseo ignore`) are skipped.
    Sync,
    /// Record when this desktop is in use or idle, as a long-lived user service.
    ///
    /// Every 30 seconds it reads the OS input idle time (5 minutes without input is idle) and
    /// queues `active` and `idle` rows for Teseo's presence; it runs `teseo sync` at most every
    /// 5 minutes. Only times are recorded, never window titles, apps or keystrokes. Exits at
    /// once when no idle source works. `teseo install-hooks` offers to install it as a service.
    Presence {
        /// Seconds between readings.
        #[arg(long, default_value_t = presence::INTERVAL.as_secs(), value_parser = clap::value_parser!(u64).range(1..=60))]
        interval: u64,
        /// Print every reading.
        #[arg(long, short)]
        verbose: bool,
    },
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
    /// Stop recording agent work in a repo, worktree or folder, or in repos matching a pattern.
    ///
    /// Give a path (`.`, `~/work`), a remote URL, or a repo key glob (`github.com/acme/*`). A
    /// pattern covers everything under it. Matching events are dropped before they are queued,
    /// so they never leave this machine. Without arguments, lists what is ignored.
    Ignore { patterns: Vec<String> },
    /// Show this machine's name, or rename it (e.g. `teseo machine Mac`). The app shows
    /// it on every agent run from here.
    Machine { name: Vec<String> },
    /// Record agent work again for a pattern that `teseo ignore` added.
    Unignore {
        #[arg(required = true)]
        patterns: Vec<String>,
    },
    /// Add Teseo's hooks to Claude Code (~/.claude/settings.json) and Codex (~/.codex/hooks.json).
    ///
    /// Shows the changes and asks before writing. Other settings and hooks are kept, the old file
    /// is saved next to it as `<file>.teseo-backup`, and running it again changes nothing.
    InstallHooks {
        /// Only Claude Code (with --codex, both).
        #[arg(long)]
        claude_code: bool,
        /// Only Codex (with --claude-code, both).
        #[arg(long)]
        codex: bool,
        /// Remove Teseo's hooks instead.
        #[arg(long)]
        uninstall: bool,
        /// Write without asking.
        #[arg(long, short)]
        yes: bool,
        /// Show the changes and stop.
        #[arg(long)]
        dry_run: bool,
        /// Leave the presence service (systemd user unit or launchd agent) alone.
        #[arg(long)]
        no_presence: bool,
        /// The teseo binary the hooks run. Defaults to this binary's path, so agents launched
        /// from the Dock or a GUI app find it without your shell's PATH.
        #[arg(long)]
        binary: Option<String>,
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
            let events = match tool {
                HookTool::ClaudeCode => event::from_claude_code_hook(&json, &event::SystemContext),
                HookTool::Codex => event::from_codex_hook(&json, &event::SystemContext),
            };
            let Some(first) = events.first() else {
                return Ok(());
            };
            // Ignored repos never reach the queue. An unreadable list drops the event too
            // (the error is swallowed like any hook error), so ignored work is never recorded.
            // Every event of one hook shares its workspace, so the first one decides.
            if ignore::load(&ignore::path()?)?.matches(first) {
                return Ok(());
            }
            // The stable machine id; a missing or unreadable file never blocks the event.
            let machine_id = machine::path()
                .and_then(|path| machine::ensure(&path, first.machine.as_deref()))
                .ok()
                .map(|m| m.id);
            let paths = queue::Paths::from_env()?;
            paths.ensure_dir()?;
            let mut upload = false;
            for mut event in events {
                event.machine_id = machine_id;
                // A Codex model request is a token row, not an event.
                if event.kind == tokens::MODEL_REQUEST {
                    if let Some(row) = tokens::codex_row(&json, &event) {
                        queue::append_line(&paths.token_queue, &row)?;
                    }
                    continue;
                }
                // Claude Code transcripts are read by `teseo sync`, never by the hook.
                if matches!(tool, HookTool::ClaudeCode)
                    && let Some(transcript) = tokens::transcript_ref(&json, &event)
                {
                    queue::append_line(&paths.transcripts, &transcript)?;
                }
                // Tool calls are frequent: keep one `agent_active` per session per window,
                // whichever agent sent it. Git markers are never throttled.
                if event.kind == "agent_active"
                    && !queue::claim_activity(
                        &paths,
                        &event.session_id,
                        std::time::SystemTime::now(),
                    )?
                {
                    continue;
                }
                queue::append(&paths, &event)?;
                upload |= sync::triggers_upload(&event.kind);
            }
            if upload {
                sync::spawn_background(&paths)?;
            }
            Ok(())
        }
        Command::Login {
            github: true,
            password_stdin,
            ..
        } => login_github(password_stdin),
        Command::Login {
            url,
            anon_key,
            email,
            password_stdin,
            ..
        } => login(url, anon_key, email, password_stdin),
        Command::Logout => logout(),
        Command::Whoami => whoami(),
        Command::QueuePath => {
            println!("{}", queue::Paths::from_env()?.queue.display());
            Ok(())
        }
        Command::Sync => sync_command(),
        Command::Presence { interval, verbose } => presence::serve(
            &queue::Paths::from_env()?,
            &presence::Options {
                interval: std::time::Duration::from_secs(interval),
                verbose,
            },
        ),
        Command::Start { feature } => start_command(&feature.join(" ")),
        Command::Test { done, bug } => {
            let action = match (done, bug) {
                (true, _) => features::TestAction::Done,
                (_, true) => features::TestAction::Bug,
                _ => features::TestAction::Start,
            };
            test_command(action)
        }
        Command::Ignore { patterns } => ignore_command(&patterns),
        Command::Machine { name } => machine_command(&name.join(" ")),
        Command::Unignore { patterns } => unignore_command(&patterns),
        Command::InstallHooks {
            claude_code,
            codex,
            uninstall,
            yes,
            dry_run,
            no_presence,
            binary,
        } => install_hooks(InstallOptions {
            claude_code,
            codex,
            uninstall,
            yes,
            dry_run,
            no_presence,
            binary,
        }),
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

fn login(
    url: Option<String>,
    anon_key: Option<String>,
    email: Option<String>,
    password_stdin: bool,
) -> Result<()> {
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
    let password = if password_stdin {
        let mut line = String::new();
        std::io::stdin()
            .read_line(&mut line)
            .context("reading the password from stdin")?;
        line.trim_end_matches(['\r', '\n']).to_owned()
    } else {
        rpassword::prompt_password("Password: ").context("reading the password")?
    };

    let tokens = auth::AuthClient::new(&url, &anon_key)
        .sign_in_with_password(&email, &password)
        .context("signing in")?;
    drop(password);
    let mut config = auth::config_from_sign_in(&url, &anon_key, &tokens, &email, auth::now());
    // Signing in again keeps the GitHub token of the same account.
    config.github_token = previous
        .filter(|p| p.supabase_url == config.supabase_url && p.user_id == config.user_id)
        .and_then(|p| p.github_token);
    config::save(&path, &config)?;
    println!("Signed in as {} ({})", config.email, config.supabase_url);
    let host = machine::hostname();
    let this = machine::ensure(&machine::path()?, host.as_deref())?;
    println!(
        "This machine is \"{}\" in Teseo; rename it with `teseo machine <name>`.",
        this.name
    );
    Ok(())
}

/// `teseo login --github`: checks a GitHub token and saves it in the config.
fn login_github(token_stdin: bool) -> Result<()> {
    use github::GitHub;
    let path = config::config_path()?;
    let Some(mut config) = config::load(&path)? else {
        bail!("not signed in; run `teseo login` first");
    };
    if github::gh_token().is_some() {
        println!(
            "The GitHub CLI is signed in, so Teseo already uses its token; saving this one as a fallback."
        );
    }
    let token = if token_stdin {
        let mut line = String::new();
        std::io::stdin()
            .read_line(&mut line)
            .context("reading the token from stdin")?;
        line.trim().to_owned()
    } else {
        rpassword::prompt_password("GitHub token: ")
            .context("reading the token")?
            .trim()
            .to_owned()
    };
    if token.is_empty() {
        bail!("no token given");
    }
    let login = github::Api::new(token.clone())
        .login()
        .context("checking the token with GitHub")?;
    config.github_token = Some(token);
    config::save(&path, &config)?;
    println!("Saved the GitHub token of {login}; `teseo sync` will follow your pull requests.");
    Ok(())
}

fn machine_command(name: &str) -> Result<()> {
    let path = machine::path()?;
    let host = machine::hostname();
    let this = if name.trim().is_empty() {
        machine::ensure(&path, host.as_deref())?
    } else {
        machine::rename(&path, name, host.as_deref())?
    };
    println!("{} ({})", this.name, this.id);
    if !name.trim().is_empty() {
        match sync::register_machine_now() {
            Ok(()) => println!("Renamed in Teseo."),
            Err(err) => println!("Saved here; Teseo gets the new name on the next sync ({err:#})."),
        }
    }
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
    if report.dropped_hidden > 0 {
        println!(
            "Skipped {} events from hidden projects.",
            report.dropped_hidden
        );
    }
    let linked = &report.linked;
    if linked.projects_created + linked.features_created + linked.branches_linked > 0 {
        println!(
            "Linked {} branches ({} new projects, {} new features).",
            linked.branches_linked, linked.projects_created, linked.features_created
        );
    }
    let prs = &report.pull_requests;
    if prs.finished > 0 {
        println!(
            "Moved {} features to Done after their pull request merged.",
            prs.finished
        );
    }
    if prs.pull_requests > 0 || prs.renamed > 0 {
        println!(
            "Updated {} pull requests ({} new features, {} renamed after their PR).",
            prs.pull_requests, prs.features_created, prs.renamed
        );
    }
    for skipped in &prs.skipped {
        eprintln!("teseo: pull requests skipped for {skipped}");
    }
    if report.tokens.uploaded > 0 {
        println!("Uploaded {} token counts.", report.tokens.uploaded);
    }
    if let Some(err) = &report.token_error {
        eprintln!("teseo: token counts stay queued: {err}");
    }
    if report.presence.uploaded > 0 {
        println!("Uploaded {} presence intervals.", report.presence.uploaded);
    }
    if let Some(err) = &report.presence_error {
        eprintln!("teseo: presence intervals stay queued: {err}");
    }
    if let Some(err) = &report.pull_request_error {
        eprintln!("teseo: pull requests not polled: {err}");
    }
    if report.uploaded == 0
        && prs.pull_requests == 0
        && report.tokens.uploaded == 0
        && report.presence.uploaded == 0
    {
        println!("Nothing to sync.");
    } else if report.uploaded > 0 {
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

/// Normalises each argument the way `teseo ignore` stores it.
fn ignore_patterns(args: &[String]) -> Result<Vec<String>> {
    let cwd = std::env::current_dir().context("reading the current directory")?;
    let home = directories::BaseDirs::new().map(|dirs| dirs.home_dir().to_path_buf());
    args.iter()
        .map(|arg| ignore::normalize(arg, &cwd, home.as_deref()))
        .collect()
}

fn ignore_command(args: &[String]) -> Result<()> {
    let path = ignore::path()?;
    let mut list = ignore::load(&path)?;
    if args.is_empty() {
        if list.patterns.is_empty() {
            println!("Nothing is ignored. Add a repo with `teseo ignore <path or pattern>`.");
        } else {
            println!("Ignored ({}):", path.display());
            for pattern in &list.patterns {
                println!("  {pattern}");
            }
        }
        return Ok(());
    }
    for pattern in ignore_patterns(args)? {
        if list.add(pattern.clone()) {
            println!("Ignoring {pattern}");
        } else {
            println!("Already ignoring {pattern}");
        }
    }
    ignore::save(&path, &list)?;
    println!(
        "Agent events from these places are dropped from now on; events already queued or \
         uploaded stay."
    );
    Ok(())
}

fn unignore_command(args: &[String]) -> Result<()> {
    let path = ignore::path()?;
    let mut list = ignore::load(&path)?;
    let normalized = ignore_patterns(args)?;
    let mut missing = Vec::new();
    for (arg, pattern) in args.iter().zip(normalized) {
        // Accept the pattern exactly as `teseo ignore` listed it, too.
        match list.remove(&[pattern, arg.trim().to_owned()]) {
            Some(removed) => println!("No longer ignoring {removed}"),
            None => missing.push(arg.as_str()),
        }
    }
    ignore::save(&path, &list)?;
    if !missing.is_empty() {
        bail!(
            "not in the ignore list: {}. Run `teseo ignore` to see the list.",
            missing.join(", ")
        );
    }
    Ok(())
}

fn now() -> String {
    use event::Context;
    event::SystemContext.now()
}
struct InstallOptions {
    claude_code: bool,
    codex: bool,
    uninstall: bool,
    yes: bool,
    dry_run: bool,
    no_presence: bool,
    binary: Option<String>,
}

fn install_hooks(options: InstallOptions) -> Result<()> {
    use install::Agent;

    let explicit = options.claude_code || options.codex;
    let mut agents = Vec::new();
    for (agent, chosen) in [
        (Agent::ClaudeCode, options.claude_code),
        (Agent::Codex, options.codex),
    ] {
        if explicit && !chosen {
            continue;
        }
        // Without flags, only touch agents that are installed on this machine.
        if !explicit && !options.uninstall && !agent.config_dir()?.is_dir() {
            println!(
                "{}: {} not found, skipping (pass --{} to install anyway).",
                agent.label(),
                agent.config_dir()?.display(),
                if agent == Agent::Codex {
                    "codex"
                } else {
                    "claude-code"
                }
            );
            continue;
        }
        agents.push(agent);
    }

    let binary = match options.binary {
        Some(binary) => binary,
        None if options.uninstall => String::new(),
        None => {
            let exe = std::env::current_exe().context("finding the teseo binary")?;
            let exe = exe.canonicalize().unwrap_or(exe);
            let exe = exe.to_string_lossy().into_owned();
            if exe.contains("/target/debug/") || exe.contains("/target/release/") {
                eprintln!(
                    "teseo: warning: hooks will run {exe}, a cargo build output. \
                     Run `cargo install --path cli` and use the installed teseo, or pass --binary."
                );
            }
            exe
        }
    };

    let mut changes = Vec::new();
    for agent in agents {
        let path = agent.settings_path()?;
        let old = install::read_settings(&path)?;
        let existed = old.is_some();
        let old = old.unwrap_or_else(|| serde_json::json!({}));
        let mut new = old.clone();
        if options.uninstall {
            install::uninstall(&mut new, agent)?;
        } else {
            install::install(&mut new, agent, &binary)?;
        }
        if new == old {
            let state = if options.uninstall {
                "no Teseo hooks"
            } else {
                "up to date"
            };
            println!("{}: {} is {state}.", agent.label(), path.display());
            continue;
        }
        let old_text = if existed {
            install::to_pretty(&old)?
        } else {
            String::new()
        };
        let new_text = install::to_pretty(&new)?;
        let verb = if existed { "changes to" } else { "new file" };
        println!("{}: {verb} {}", agent.label(), path.display());
        print!("{}", install::line_diff(&old_text, &new_text));
        println!();
        changes.push((agent, path, new));
    }

    // The presence service, offered like the hooks.
    let mut service_change = None;
    if let Some(kind) = service::Kind::current().filter(|_| !options.no_presence) {
        let path = kind.path()?;
        let old = service::read(&path)?;
        let new = if options.uninstall {
            None
        } else {
            Some(service::render(
                kind,
                &binary,
                &service::env_overrides(),
                &service::log_path()?,
            ))
        };
        if old == new {
            let state = if options.uninstall {
                "not installed"
            } else {
                "up to date"
            };
            println!("{}: {} is {state}.", kind.label(), path.display());
        } else {
            let verb = match (&old, &new) {
                (None, _) => "new file",
                (_, None) => "remove",
                _ => "changes to",
            };
            println!("{}: {verb} {}", kind.label(), path.display());
            print!(
                "{}",
                install::line_diff(
                    old.as_deref().unwrap_or_default(),
                    new.as_deref().unwrap_or_default()
                )
            );
            println!();
            service_change = Some((kind, path, new));
        }
    }

    if (changes.is_empty() && service_change.is_none()) || options.dry_run {
        return Ok(());
    }
    if !options.yes {
        if !std::io::stdin().is_terminal() {
            bail!("not writing without confirmation; rerun with --yes");
        }
        let answer = prompt("Write these changes? [y/N]", None).unwrap_or_default();
        if !matches!(answer.to_ascii_lowercase().as_str(), "y" | "yes") {
            println!("Nothing written.");
            return Ok(());
        }
    }

    for (agent, path, settings) in &changes {
        let backup = install::write_settings(path, settings)?;
        match backup {
            Some(backup) => println!(
                "{}: wrote {} (previous version in {}).",
                agent.label(),
                path.display(),
                backup.display()
            ),
            None => println!("{}: wrote {}.", agent.label(), path.display()),
        }
    }
    if let Some((kind, path, new)) = &service_change {
        match new {
            Some(text) => {
                service::install(*kind, path, text)?;
                println!(
                    "{}: wrote {} and started it. It records input idle times only, and \
                     uploading them needs the I.1 migration on the server.",
                    kind.label(),
                    path.display()
                );
            }
            None => {
                service::uninstall(*kind, path)?;
                println!("{}: stopped and removed {}.", kind.label(), path.display());
            }
        }
    }
    if options.uninstall {
        return Ok(());
    }
    if changes
        .iter()
        .any(|(agent, ..)| *agent == Agent::ClaudeCode)
    {
        println!(
            "Claude Code: new sessions pick up the hooks; restart sessions that are already open."
        );
    }
    if changes.iter().any(|(agent, ..)| *agent == Agent::Codex) {
        println!(
            "Codex: trust the new hooks once, with /hooks in the Codex CLI or Settings > Hooks in \
             the Codex app. Codex skips them until then."
        );
    }
    if config::load(&config::config_path()?)
        .ok()
        .flatten()
        .is_none()
    {
        println!("Events queue locally until you run `teseo login`.");
    }
    Ok(())
}
