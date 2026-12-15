//! The user service that runs `teseo presence`: a systemd user unit on Linux, a launchd agent
//! on macOS. `teseo install-hooks` offers it next to the hooks, with the same diff and question.

use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::process::Command;

use anyhow::{Context, Result, bail};

/// launchd label, and the systemd unit's name without `.service`.
pub const LABEL: &str = "dev.stevenyepes.teseo.presence";
pub const UNIT: &str = "teseo-presence.service";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Systemd,
    Launchd,
}

impl Kind {
    /// The service manager on this OS, if Teseo supports one.
    pub fn current() -> Option<Self> {
        if cfg!(target_os = "macos") {
            Some(Kind::Launchd)
        } else if cfg!(target_os = "linux") {
            Some(Kind::Systemd)
        } else {
            None
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Kind::Systemd => "Presence service (systemd user unit)",
            Kind::Launchd => "Presence service (launchd agent)",
        }
    }

    /// `~/.config/systemd/user/teseo-presence.service` (or under `XDG_CONFIG_HOME`), or
    /// `~/Library/LaunchAgents/dev.stevenyepes.teseo.presence.plist`.
    pub fn path(self) -> Result<PathBuf> {
        let home = home()?;
        Ok(match self {
            Kind::Systemd => std::env::var_os("XDG_CONFIG_HOME")
                .filter(|v| !v.is_empty())
                .map(PathBuf::from)
                .unwrap_or_else(|| home.join(".config"))
                .join("systemd/user")
                .join(UNIT),
            Kind::Launchd => home
                .join("Library/LaunchAgents")
                .join(format!("{LABEL}.plist")),
        })
    }
}

fn home() -> Result<PathBuf> {
    Ok(directories::BaseDirs::new()
        .context("could not find the home directory")?
        .home_dir()
        .to_path_buf())
}

/// Environment the service needs to find the same queue and config as the hooks.
pub fn env_overrides() -> Vec<(String, String)> {
    ["TESEO_QUEUE", "TESEO_CONFIG"]
        .iter()
        .filter_map(|name| {
            let value = std::env::var(name).ok().filter(|v| !v.trim().is_empty())?;
            Some((name.to_string(), value))
        })
        .collect()
}

/// A value quoted for a systemd unit line when it needs it.
fn systemd_quote(value: &str) -> String {
    if !value.is_empty()
        && !value
            .chars()
            .any(|c| c.is_whitespace() || "\"'\\$%;".contains(c))
    {
        return value.to_owned();
    }
    let escaped = value
        .replace('\\', "\\\\")
        .replace('"', "\\\"")
        .replace('$', "$$")
        .replace('%', "%%");
    format!("\"{escaped}\"")
}

fn xml_escape(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

/// The unit file or plist that runs `<binary> presence`.
pub fn render(kind: Kind, binary: &str, env: &[(String, String)], log: &Path) -> String {
    match kind {
        Kind::Systemd => {
            let mut environment = String::new();
            for (name, value) in env {
                environment.push_str(&format!(
                    "Environment={}\n",
                    systemd_quote(&format!("{name}={value}"))
                ));
            }
            format!(
                "# Written by `teseo install-hooks`. Records input idle times only.\n\
                 [Unit]\n\
                 Description=Teseo desktop presence\n\
                 PartOf=graphical-session.target\n\
                 After=graphical-session.target\n\
                 \n\
                 [Service]\n\
                 ExecStart={} presence\n\
                 {environment}\
                 Restart=on-failure\n\
                 RestartSec=30\n\
                 \n\
                 [Install]\n\
                 WantedBy=graphical-session.target\n",
                systemd_quote(binary)
            )
        }
        Kind::Launchd => {
            let mut environment = String::new();
            if !env.is_empty() {
                environment.push_str("  <key>EnvironmentVariables</key>\n  <dict>\n");
                for (name, value) in env {
                    environment.push_str(&format!(
                        "    <key>{}</key>\n    <string>{}</string>\n",
                        xml_escape(name),
                        xml_escape(value)
                    ));
                }
                environment.push_str("  </dict>\n");
            }
            format!(
                r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<!-- Written by `teseo install-hooks`. Records input idle times only. -->
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>{LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>{}</string>
    <string>presence</string>
  </array>
{environment}  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>StandardErrorPath</key>
  <string>{}</string>
</dict>
</plist>
"#,
                xml_escape(binary),
                xml_escape(&log.to_string_lossy())
            )
        }
    }
}

/// Where the launchd agent's output goes; systemd keeps it in the journal.
pub fn log_path() -> Result<PathBuf> {
    Ok(home()?.join("Library/Logs/teseo-presence.log"))
}

/// The file as it is now, or `None` when it doesn't exist.
pub fn read(path: &Path) -> Result<Option<String>> {
    match fs::read_to_string(path) {
        Ok(text) => Ok(Some(text)),
        Err(err) if err.kind() == ErrorKind::NotFound => Ok(None),
        Err(err) => Err(err).with_context(|| format!("reading {}", path.display())),
    }
}

/// Writes the file and starts the service (restarting it so a new binary path takes effect).
pub fn install(kind: Kind, path: &Path, text: &str) -> Result<()> {
    let dir = path.parent().context("service path has no parent")?;
    fs::create_dir_all(dir).with_context(|| format!("creating {}", dir.display()))?;
    fs::write(path, text).with_context(|| format!("writing {}", path.display()))?;
    match kind {
        Kind::Systemd => {
            systemctl(&["daemon-reload"])?;
            systemctl(&["enable", UNIT])?;
            systemctl(&["restart", UNIT])
        }
        Kind::Launchd => {
            let domain = launchd_domain()?;
            // Not loaded yet is fine.
            let _ = Command::new("launchctl")
                .args(["bootout", &format!("{domain}/{LABEL}")])
                .output();
            launchctl(&["bootstrap", &domain, &path.to_string_lossy()])
        }
    }
}

/// Stops the service and removes the file.
pub fn uninstall(kind: Kind, path: &Path) -> Result<()> {
    match kind {
        Kind::Systemd => {
            let _ = systemctl(&["disable", "--now", UNIT]);
        }
        Kind::Launchd => {
            let domain = launchd_domain()?;
            let _ = Command::new("launchctl")
                .args(["bootout", &format!("{domain}/{LABEL}")])
                .output();
        }
    }
    match fs::remove_file(path) {
        Err(err) if err.kind() != ErrorKind::NotFound => {
            return Err(err).with_context(|| format!("removing {}", path.display()));
        }
        _ => {}
    }
    if kind == Kind::Systemd {
        let _ = systemctl(&["daemon-reload"]);
    }
    Ok(())
}

fn systemctl(args: &[&str]) -> Result<()> {
    let out = Command::new("systemctl")
        .arg("--user")
        .args(args)
        .output()
        .context("running systemctl --user")?;
    if !out.status.success() {
        bail!(
            "systemctl --user {} failed: {}",
            args.join(" "),
            String::from_utf8_lossy(&out.stderr).trim()
        );
    }
    Ok(())
}

fn launchctl(args: &[&str]) -> Result<()> {
    let out = Command::new("launchctl")
        .args(args)
        .output()
        .context("running launchctl")?;
    if !out.status.success() {
        bail!(
            "launchctl {} failed: {}",
            args.join(" "),
            String::from_utf8_lossy(&out.stderr).trim()
        );
    }
    Ok(())
}

fn launchd_domain() -> Result<String> {
    let out = Command::new("id")
        .arg("-u")
        .output()
        .context("running id -u")?;
    Ok(format!(
        "gui/{}",
        String::from_utf8_lossy(&out.stdout).trim()
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn systemd_unit_runs_presence_in_the_graphical_session() {
        let unit = render(
            Kind::Systemd,
            "/home/me/.cargo/bin/teseo",
            &[],
            Path::new("/unused"),
        );
        assert!(unit.contains("\nExecStart=/home/me/.cargo/bin/teseo presence\n"));
        assert!(unit.contains("WantedBy=graphical-session.target"));
        assert!(unit.contains("Restart=on-failure"));
        assert!(!unit.contains("Environment="));
    }

    #[test]
    fn systemd_unit_quotes_paths_and_carries_queue_overrides() {
        let env = vec![("TESEO_QUEUE".to_owned(), "/data/my q.jsonl".to_owned())];
        let unit = render(
            Kind::Systemd,
            "/opt/My Tools/teseo",
            &env,
            Path::new("/unused"),
        );
        assert!(unit.contains("ExecStart=\"/opt/My Tools/teseo\" presence\n"));
        assert!(unit.contains("Environment=\"TESEO_QUEUE=/data/my q.jsonl\"\n"));
    }

    #[test]
    fn launchd_plist_runs_presence_at_load_and_after_crashes() {
        let plist = render(
            Kind::Launchd,
            "/Users/me/bin/te&seo",
            &[("TESEO_CONFIG".into(), "/x".into())],
            Path::new("/Users/me/Library/Logs/teseo-presence.log"),
        );
        assert!(plist.contains(&format!("<string>{LABEL}</string>")));
        assert!(
            plist.contains(
                "<string>/Users/me/bin/te&amp;seo</string>\n    <string>presence</string>"
            )
        );
        assert!(plist.contains("<key>RunAtLoad</key>\n  <true/>"));
        assert!(plist.contains("<key>SuccessfulExit</key>\n    <false/>"));
        assert!(plist.contains("<key>TESEO_CONFIG</key>\n    <string>/x</string>"));
    }

    #[test]
    fn paths_follow_the_platform_conventions() {
        assert!(
            Kind::Launchd
                .path()
                .unwrap()
                .ends_with("Library/LaunchAgents/dev.stevenyepes.teseo.presence.plist")
        );
        assert!(
            Kind::Systemd
                .path()
                .unwrap()
                .ends_with("systemd/user/teseo-presence.service")
        );
    }
}
