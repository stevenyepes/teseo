//! `teseo presence`: the desktop half of real presence (I.10, `docs/TASKS-insights.md`).
//!
//! A long-lived user service reads the OS input idle time every 30 seconds and keeps
//! contiguous `active` and `idle` rows for `presence_intervals`. Idle means 5 minutes or more
//! without input, and an idle row starts at the last input. Only times are recorded: never
//! window titles, apps or keystrokes.
//!
//! Rows wait in `presence-queue.jsonl` next to the event queue. The service rewrites the open
//! row there on every tick (same id, later `ended_at`), so the upload upserts by id, and a row
//! leaves the queue only when the server has acknowledged the exact version in the file. The
//! open row is also kept in `presence-state.json`: after a restart (or a sleep longer than two
//! ticks) that row stays closed at its last write and a new row starts.

use std::fs::{self, File, OpenOptions};
use std::io::ErrorKind;
use std::path::Path;
use std::process::Command;
use std::time::{Duration, SystemTime};

use anyhow::{Context, Result, bail};
use serde::{Deserialize, Serialize};
use time::OffsetDateTime;
use uuid::Uuid;

use crate::queue::{self, Paths};

/// Input idle for this long makes the desktop idle.
pub const IDLE_AFTER: Duration = Duration::from_secs(5 * 60);

/// How often the service reads the idle time.
pub const INTERVAL: Duration = Duration::from_secs(30);

/// The service runs `teseo sync` at most this often.
pub const SYNC_INTERVAL: Duration = Duration::from_secs(5 * 60);

/// The columns we send; `owner_id` is left to its `auth.uid()` default.
pub const COLUMNS: &str = "id,machine_id,source,state,started_at,ended_at";

const BATCH_SIZE: usize = 500;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum State {
    Active,
    Idle,
}

/// One `presence_intervals` row.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PresenceRow {
    pub id: Uuid,
    pub machine_id: Uuid,
    /// Always `desktop` here; the app writes `app` rows itself.
    pub source: String,
    pub state: State,
    #[serde(with = "time::serde::rfc3339")]
    pub started_at: OffsetDateTime,
    #[serde(with = "time::serde::rfc3339")]
    pub ended_at: OffsetDateTime,
}

/// Times are kept to the millisecond, like the rest of Teseo's timestamps.
fn millis(t: OffsetDateTime) -> OffsetDateTime {
    t.replace_millisecond(t.millisecond())
        .expect("a millisecond taken from a valid time is valid")
}

/// Turns idle readings into contiguous rows. Pure: the caller gives the time and the reading.
#[derive(Debug)]
pub struct Tracker {
    machine_id: Uuid,
    /// The row being extended. Before the first tick of a run, the open row of the previous
    /// run (from the state file), which the first tick closes.
    open: Option<PresenceRow>,
    /// Whether `open` belongs to this run.
    extending: bool,
    /// A longer pause between ticks (a restart, a sleep) closes the open row at its last write.
    max_gap: Duration,
}

impl Tracker {
    /// `previous` is the open row of the last run, if any; it stays closed at its last write.
    pub fn resume(machine_id: Uuid, previous: Option<PresenceRow>, interval: Duration) -> Self {
        Self {
            machine_id,
            open: previous,
            extending: false,
            max_gap: interval * 2,
        }
    }

    pub fn open(&self) -> Option<&PresenceRow> {
        self.open.as_ref()
    }

    /// Records one reading: `idle` is how long since the last input, at `now`. Returns the
    /// rows that changed, oldest first; the last one is the open row.
    pub fn tick(&mut self, now: OffsetDateTime, idle: Duration) -> Vec<PresenceRow> {
        let now = millis(now);
        let state = if idle >= IDLE_AFTER {
            State::Idle
        } else {
            State::Active
        };
        let last_input = millis(now - idle);
        let previous = self.open.take();
        let within_gap = previous.as_ref().is_some_and(|row| {
            row.ended_at <= now && (now - row.ended_at).unsigned_abs() <= self.max_gap
        });

        let mut changed = Vec::new();
        let start = match previous {
            Some(mut row) if self.extending && within_gap => {
                if row.state == state {
                    row.ended_at = now;
                    self.open = Some(row.clone());
                    return vec![row];
                }
                // The state changed at the last input: going idle, the active row ends where
                // input stopped; coming back, the idle row ends at the input that ended it.
                let boundary = last_input.clamp(row.started_at, now);
                if boundary == row.started_at {
                    // No time in the old state is left: the row changes state instead.
                    row.state = state;
                    row.ended_at = now;
                    self.open = Some(row.clone());
                    return vec![row];
                }
                row.ended_at = boundary;
                changed.push(row);
                boundary
            }
            // A restart or a pause shortly after the last write: the new row starts where the
            // old one stopped, so rows stay contiguous.
            Some(row) if within_gap => row.ended_at,
            // A longer pause (machine off or asleep): nothing is known about the gap, except
            // that an idle stretch began at the last input.
            Some(row) => match state {
                State::Active => now,
                State::Idle => last_input.max(row.ended_at).min(now),
            },
            None => match state {
                State::Active => now,
                State::Idle => last_input,
            },
        };
        let row = PresenceRow {
            id: Uuid::new_v4(),
            machine_id: self.machine_id,
            source: "desktop".to_owned(),
            state,
            started_at: start,
            ended_at: now,
        };
        self.open = Some(row.clone());
        self.extending = true;
        changed.push(row);
        changed
    }
}

// ---------------------------------------------------------------------------------------------
// Files

/// Runs `f` while holding the presence queue's lock, which the service and `teseo sync` take
/// only for a read and a rewrite.
fn with_lock<T>(paths: &Paths, f: impl FnOnce() -> Result<T>) -> Result<T> {
    paths.ensure_dir()?;
    let lock = OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(&paths.presence_lock)
        .with_context(|| format!("opening {}", paths.presence_lock.display()))?;
    lock.lock()
        .with_context(|| format!("locking {}", paths.presence_lock.display()))?;
    f()
}

/// Writes `rows` into the queue, replacing queued rows with the same id.
pub fn enqueue(paths: &Paths, rows: &[PresenceRow]) -> Result<()> {
    if rows.is_empty() {
        return Ok(());
    }
    with_lock(paths, || {
        let (mut queued, _) = queue::read_lines::<PresenceRow>(&paths.presence_queue)?;
        for row in rows {
            match queued.iter_mut().find(|q| q.id == row.id) {
                Some(q) => *q = row.clone(),
                None => queued.push(row.clone()),
            }
        }
        queue::write_lines(&paths.presence_queue, &queued)
    })
}

/// The open row of the last run.
pub fn load_state(path: &Path) -> Result<Option<PresenceRow>> {
    match fs::read_to_string(path) {
        // A damaged state file only costs the link to the previous row.
        Ok(text) => Ok(serde_json::from_str(&text).ok()),
        Err(err) if err.kind() == ErrorKind::NotFound => Ok(None),
        Err(err) => Err(err).with_context(|| format!("reading {}", path.display())),
    }
}

pub fn save_state(path: &Path, row: &PresenceRow) -> Result<()> {
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, serde_json::to_vec(row)?)
        .with_context(|| format!("writing {}", tmp.display()))?;
    fs::rename(&tmp, path).with_context(|| format!("writing {}", path.display()))
}

/// Whether presence rows wait for a sync.
pub fn pending(paths: &Paths) -> bool {
    fs::metadata(&paths.presence_queue).is_ok_and(|m| m.len() > 0)
}

/// Sends one batch of rows, upserting by id; `Ok` means the server stored every row.
pub trait PresenceUploader {
    fn upload(&mut self, batch: &[PresenceRow]) -> Result<()>;
}

#[derive(Debug, Default, PartialEq)]
pub struct PresenceReport {
    pub uploaded: usize,
    pub remaining: usize,
}

/// Uploads the queue batch by batch. A row leaves the queue only if it still is exactly what
/// was uploaded: a row the service extended meanwhile stays for the next sync.
pub fn upload(paths: &Paths, uploader: &mut impl PresenceUploader) -> Result<PresenceReport> {
    let rows = with_lock(paths, || {
        let (rows, invalid) = queue::read_lines::<PresenceRow>(&paths.presence_queue)?;
        if invalid > 0 {
            queue::write_lines(&paths.presence_queue, &rows)?;
        }
        Ok(rows)
    })?;
    let mut report = PresenceReport {
        remaining: rows.len(),
        ..PresenceReport::default()
    };
    for batch in rows.chunks(BATCH_SIZE) {
        uploader.upload(batch)?;
        with_lock(paths, || {
            let (queued, _) = queue::read_lines::<PresenceRow>(&paths.presence_queue)?;
            let keep: Vec<PresenceRow> =
                queued.into_iter().filter(|q| !batch.contains(q)).collect();
            report.remaining = keep.len();
            queue::write_lines(&paths.presence_queue, &keep)
        })?;
        report.uploaded += batch.len();
    }
    Ok(report)
}

// ---------------------------------------------------------------------------------------------
// Idle sources

/// Where the input idle time comes from.
pub trait IdleSource {
    fn name(&self) -> &str;
    /// Time since the last keyboard or pointer input.
    fn idle(&mut self) -> Result<Duration>;
}

fn run(program: &str, args: &[&str]) -> Result<String> {
    let out = Command::new(program)
        .args(args)
        .output()
        .with_context(|| format!("running {program}"))?;
    if !out.status.success() {
        bail!(
            "{program} failed: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        );
    }
    Ok(String::from_utf8_lossy(&out.stdout).into_owned())
}

/// logind's session idle hint, which the desktop environment sets (GNOME, KDE and others).
/// It is set only after the desktop's own idle delay, so an idle row starts when the desktop
/// went idle, not at the last input.
pub struct Logind {
    session: String,
}

impl Logind {
    pub fn new() -> Self {
        let session = std::env::var("XDG_SESSION_ID")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .or_else(|| {
                // A user service runs outside the session: use the user's graphical session.
                let uid = run("id", &["-u"]).ok()?;
                let display = run(
                    "loginctl",
                    &["show-user", uid.trim(), "-p", "Display", "--value"],
                )
                .ok()?;
                Some(display.trim().to_owned()).filter(|d| !d.is_empty())
            })
            .unwrap_or_else(|| "auto".to_owned());
        Self { session }
    }
}

/// Parses `loginctl show-session -p IdleHint -p IdleSinceHint`. `None` when the desktop has
/// never set the hint (`IdleSinceHint=0` and not idle), so it can't be trusted.
pub fn parse_logind(output: &str, now: SystemTime) -> Option<Duration> {
    let value = |key: &str| {
        output
            .lines()
            .find_map(|l| l.trim().strip_prefix(key)?.strip_prefix('='))
    };
    let idle = value("IdleHint")? == "yes";
    let since: u64 = value("IdleSinceHint")?.trim().parse().ok()?;
    if since == 0 && !idle {
        return None;
    }
    if !idle {
        return Some(Duration::ZERO);
    }
    let since = SystemTime::UNIX_EPOCH + Duration::from_micros(since);
    Some(now.duration_since(since).unwrap_or_default())
}

impl IdleSource for Logind {
    fn name(&self) -> &str {
        "logind IdleHint"
    }

    fn idle(&mut self) -> Result<Duration> {
        let out = run(
            "loginctl",
            &[
                "show-session",
                &self.session,
                "-p",
                "IdleHint",
                "-p",
                "IdleSinceHint",
            ],
        )?;
        parse_logind(&out, SystemTime::now())
            .with_context(|| format!("session {} has no idle hint", self.session))
    }
}

/// `org.freedesktop.ScreenSaver.GetSessionIdleTime` (KDE and others), in milliseconds.
pub struct ScreenSaver;

/// Parses `(uint32 1234,)` from gdbus or `u 1234` from busctl.
pub fn parse_dbus_u32(output: &str) -> Option<u64> {
    output
        .replace(['(', ')', ','], " ")
        .split_whitespace()
        .last()?
        .parse()
        .ok()
}

impl IdleSource for ScreenSaver {
    fn name(&self) -> &str {
        "org.freedesktop.ScreenSaver.GetSessionIdleTime"
    }

    fn idle(&mut self) -> Result<Duration> {
        let out = run(
            "gdbus",
            &[
                "call",
                "--session",
                "--timeout",
                "5",
                "--dest",
                "org.freedesktop.ScreenSaver",
                "--object-path",
                "/org/freedesktop/ScreenSaver",
                "--method",
                "org.freedesktop.ScreenSaver.GetSessionIdleTime",
            ],
        )
        .or_else(|_| {
            run(
                "busctl",
                &[
                    "--user",
                    "--timeout=5",
                    "call",
                    "org.freedesktop.ScreenSaver",
                    "/org/freedesktop/ScreenSaver",
                    "org.freedesktop.ScreenSaver",
                    "GetSessionIdleTime",
                ],
            )
        })?;
        let ms = parse_dbus_u32(&out).context("unexpected GetSessionIdleTime reply")?;
        Ok(Duration::from_millis(ms))
    }
}

/// `xprintidle` (X11), in milliseconds.
pub struct XPrintIdle;

impl IdleSource for XPrintIdle {
    fn name(&self) -> &str {
        "xprintidle"
    }

    fn idle(&mut self) -> Result<Duration> {
        let out = run("xprintidle", &[])?;
        let ms: u64 = out.trim().parse().context("unexpected xprintidle output")?;
        Ok(Duration::from_millis(ms))
    }
}

/// Test hook for the e2e suite: idle milliseconds read from the file named by
/// `TESEO_PRESENCE_IDLE_FILE`. Hidden and undocumented; when the variable is set it is the only
/// source, so a test drives `active` and `idle` without touching the real desktop.
pub const IDLE_FILE_ENV: &str = "TESEO_PRESENCE_IDLE_FILE";

pub struct IdleFile(std::path::PathBuf);

impl IdleSource for IdleFile {
    fn name(&self) -> &str {
        "idle file"
    }

    fn idle(&mut self) -> Result<Duration> {
        let text =
            fs::read_to_string(&self.0).with_context(|| format!("reading {}", self.0.display()))?;
        let ms: u64 = text
            .trim()
            .parse()
            .context("idle file is not milliseconds")?;
        Ok(Duration::from_millis(ms))
    }
}

/// `ioreg -c IOHIDSystem` on macOS: `HIDIdleTime`, in nanoseconds.
pub struct IoReg;

/// Finds `"HIDIdleTime" = 123456789` in `ioreg` output.
pub fn parse_ioreg(output: &str) -> Option<Duration> {
    let line = output.lines().find(|l| l.contains("\"HIDIdleTime\""))?;
    let ns: u64 = line.split('=').nth(1)?.trim().parse().ok()?;
    Some(Duration::from_nanos(ns))
}

impl IdleSource for IoReg {
    fn name(&self) -> &str {
        "ioreg HIDIdleTime"
    }

    fn idle(&mut self) -> Result<Duration> {
        let out = run("ioreg", &["-c", "IOHIDSystem", "-d", "4"])?;
        parse_ioreg(&out).context("no HIDIdleTime in ioreg output")
    }
}

/// Wayland's `ext-idle-notify-v1`, for compositors (Hyprland, Sway, niri) that set no logind
/// hint and have no ScreenSaver idle time. The compositor says when input has stopped for 5
/// minutes and when it resumes, so this source only knows idle (and since when) or not.
#[cfg(target_os = "linux")]
mod wayland {
    use std::sync::{Arc, Mutex};
    use std::time::{Duration, SystemTime};

    use anyhow::{Context, Result, bail};
    use wayland_client::globals::{GlobalListContents, registry_queue_init};
    use wayland_client::protocol::{wl_registry, wl_seat};
    use wayland_client::{Connection, Dispatch, Proxy, QueueHandle};
    use wayland_protocols::ext::idle_notify::v1::client::{
        ext_idle_notification_v1::{self, ExtIdleNotificationV1},
        ext_idle_notifier_v1::ExtIdleNotifierV1,
    };

    use super::{IDLE_AFTER, IdleSource};

    #[derive(Default)]
    struct Shared {
        idle_since: Option<SystemTime>,
        closed: bool,
    }

    struct Handler(Arc<Mutex<Shared>>);

    impl Dispatch<wl_registry::WlRegistry, GlobalListContents> for Handler {
        fn event(
            _: &mut Self,
            _: &wl_registry::WlRegistry,
            _: wl_registry::Event,
            _: &GlobalListContents,
            _: &Connection,
            _: &QueueHandle<Self>,
        ) {
        }
    }

    impl Dispatch<wl_seat::WlSeat, ()> for Handler {
        fn event(
            _: &mut Self,
            _: &wl_seat::WlSeat,
            _: wl_seat::Event,
            _: &(),
            _: &Connection,
            _: &QueueHandle<Self>,
        ) {
        }
    }

    impl Dispatch<ExtIdleNotifierV1, ()> for Handler {
        fn event(
            _: &mut Self,
            _: &ExtIdleNotifierV1,
            _: <ExtIdleNotifierV1 as Proxy>::Event,
            _: &(),
            _: &Connection,
            _: &QueueHandle<Self>,
        ) {
        }
    }

    impl Dispatch<ExtIdleNotificationV1, ()> for Handler {
        fn event(
            handler: &mut Self,
            _: &ExtIdleNotificationV1,
            event: ext_idle_notification_v1::Event,
            _: &(),
            _: &Connection,
            _: &QueueHandle<Self>,
        ) {
            let mut shared = handler.0.lock().unwrap_or_else(|e| e.into_inner());
            match event {
                // Sent once input has stopped for the timeout: the last input was then.
                ext_idle_notification_v1::Event::Idled => {
                    shared.idle_since = SystemTime::now().checked_sub(IDLE_AFTER);
                }
                ext_idle_notification_v1::Event::Resumed => shared.idle_since = None,
                _ => {}
            }
        }
    }

    pub struct WaylandIdle {
        shared: Arc<Mutex<Shared>>,
        kind: &'static str,
    }

    impl WaylandIdle {
        /// Connects to the compositor and starts a thread that follows its idle events.
        pub fn connect() -> Result<Self> {
            if std::env::var_os("WAYLAND_DISPLAY").is_none() {
                bail!("WAYLAND_DISPLAY is not set");
            }
            let conn = Connection::connect_to_env().context("connecting to Wayland")?;
            let (globals, mut queue) =
                registry_queue_init::<Handler>(&conn).context("reading Wayland globals")?;
            let qh = queue.handle();
            let seat: wl_seat::WlSeat = globals.bind(&qh, 1..=1, ()).context("no wl_seat")?;
            let notifier: ExtIdleNotifierV1 = globals
                .bind(&qh, 1..=2, ())
                .context("the compositor has no ext_idle_notifier_v1")?;
            let timeout = u32::try_from(IDLE_AFTER.as_millis()).unwrap_or(u32::MAX);
            // Version 2 can ignore idle inhibitors (a playing video), so it measures input only.
            let (notification, kind) = if notifier.version() >= 2 {
                (
                    notifier.get_input_idle_notification(timeout, &seat, &qh, ()),
                    "Wayland ext-idle-notify-v1 (input idle)",
                )
            } else {
                (
                    notifier.get_idle_notification(timeout, &seat, &qh, ()),
                    "Wayland ext-idle-notify-v1 (idle, honours inhibitors)",
                )
            };
            let shared = Arc::new(Mutex::new(Shared::default()));
            let mut handler = Handler(shared.clone());
            queue
                .roundtrip(&mut handler)
                .context("talking to the compositor")?;
            std::thread::spawn(move || {
                let _keep = (seat, notifier, notification, conn);
                while queue.blocking_dispatch(&mut handler).is_ok() {}
                handler.0.lock().unwrap_or_else(|e| e.into_inner()).closed = true;
            });
            Ok(Self { shared, kind })
        }
    }

    impl IdleSource for WaylandIdle {
        fn name(&self) -> &str {
            self.kind
        }

        fn idle(&mut self) -> Result<Duration> {
            let shared = self.shared.lock().unwrap_or_else(|e| e.into_inner());
            if shared.closed {
                bail!("the Wayland connection closed");
            }
            Ok(shared
                .idle_since
                .map(|since| SystemTime::now().duration_since(since).unwrap_or_default())
                .unwrap_or_default())
        }
    }
}

/// The first idle source that answers on this machine, and why each one before it didn't.
type Candidate = Box<dyn FnOnce() -> Result<Box<dyn IdleSource>>>;

pub fn detect() -> (Option<Box<dyn IdleSource>>, Vec<String>) {
    let mut candidates: Vec<Candidate> = Vec::new();
    if let Some(file) = std::env::var_os(IDLE_FILE_ENV).filter(|v| !v.is_empty()) {
        candidates.push(Box::new(move || Ok(Box::new(IdleFile(file.into())))));
    } else if cfg!(target_os = "macos") {
        candidates.push(Box::new(|| Ok(Box::new(IoReg))));
    } else {
        candidates.push(Box::new(|| Ok(Box::new(Logind::new()))));
        candidates.push(Box::new(|| Ok(Box::new(ScreenSaver))));
        // xprintidle under Wayland only sees X clients, so Wayland's own protocol goes first.
        #[cfg(target_os = "linux")]
        candidates.push(Box::new(|| {
            Ok(Box::new(wayland::WaylandIdle::connect()?) as Box<dyn IdleSource>)
        }));
        candidates.push(Box::new(|| Ok(Box::new(XPrintIdle))));
    }
    let mut failures = Vec::new();
    for make in candidates {
        match make().and_then(|mut source| source.idle().map(|_| source)) {
            Ok(source) => return (Some(source), failures),
            Err(err) => failures.push(format!("{err:#}")),
        }
    }
    (None, failures)
}

// ---------------------------------------------------------------------------------------------
// The service

/// One reading: updates the tracker and writes the changed rows and the open row.
pub fn step(
    paths: &Paths,
    tracker: &mut Tracker,
    now: OffsetDateTime,
    idle: Duration,
) -> Result<Vec<PresenceRow>> {
    let changed = tracker.tick(now, idle);
    enqueue(paths, &changed)?;
    if let Some(open) = tracker.open() {
        save_state(&paths.presence_state, open)?;
    }
    Ok(changed)
}

pub struct Options {
    pub interval: Duration,
    pub verbose: bool,
}

/// `teseo presence`. Runs until killed; returns `Ok` at once when no idle source works or
/// another `teseo presence` is running.
pub fn serve(paths: &Paths, options: &Options) -> Result<()> {
    paths.ensure_dir()?;
    // One service per queue: a second one would write overlapping rows.
    let instance = File::create(&paths.presence_instance)
        .with_context(|| format!("opening {}", paths.presence_instance.display()))?;
    if instance.try_lock().is_err() {
        eprintln!("teseo presence: already running for this queue; exiting.");
        return Ok(());
    }

    let (source, failures) = detect();
    let Some(mut source) = source else {
        eprintln!(
            "teseo presence: no idle source works on this machine, so desktop presence is not \
             recorded ({}). Exiting.",
            failures.join("; ")
        );
        return Ok(());
    };
    if options.verbose {
        for failure in &failures {
            eprintln!("teseo presence: skipped idle source: {failure}");
        }
    }
    eprintln!(
        "teseo presence: reading input idle time from {} every {}s.",
        source.name(),
        options.interval.as_secs()
    );

    let host = crate::machine::hostname();
    let machine = crate::machine::ensure(&crate::machine::path()?, host.as_deref())?;
    let previous = load_state(&paths.presence_state)?;
    let mut tracker = Tracker::resume(machine.id, previous, options.interval);
    let mut failing = false;
    let mut sync: Option<std::thread::JoinHandle<()>> = None;

    loop {
        match source.idle() {
            Ok(idle) => {
                if failing {
                    eprintln!("teseo presence: {} answers again.", source.name());
                    failing = false;
                }
                let now = millis(OffsetDateTime::now_utc());
                match step(paths, &mut tracker, now, idle) {
                    Ok(_) if options.verbose => {
                        if let Some(open) = tracker.open() {
                            eprintln!(
                                "{} idle {:>4}s -> {:?} since {}",
                                now.format(&time::format_description::well_known::Rfc3339)
                                    .unwrap_or_default(),
                                idle.as_secs(),
                                open.state,
                                open.started_at
                                    .format(&time::format_description::well_known::Rfc3339)
                                    .unwrap_or_default()
                            );
                        }
                    }
                    Ok(_) => {}
                    Err(err) => eprintln!("teseo presence: could not write rows: {err:#}"),
                }
            }
            // Skipped readings leave a gap; after two the open row stays closed at its last write.
            Err(err) if !failing => {
                eprintln!("teseo presence: {} failed: {err:#}", source.name());
                failing = true;
            }
            Err(_) => {}
        }

        // Upload at most every 5 minutes, sharing the hooks' throttle and sync lock. The sync
        // runs on its own thread so a slow network never delays a reading.
        let idle_thread = sync.as_ref().is_none_or(|h| h.is_finished());
        if idle_thread
            && pending(paths)
            && queue::claim_slot(&paths.sync_stamp, SystemTime::now(), SYNC_INTERVAL)
                .unwrap_or(false)
        {
            let paths = paths.clone();
            sync = Some(std::thread::spawn(move || match crate::sync::run(&paths) {
                Ok(Some(report)) => {
                    if let Some(err) = report.presence_error {
                        eprintln!("teseo presence: rows stay queued: {err}");
                    }
                }
                Ok(None) => {}
                Err(err) => eprintln!("teseo presence: sync failed: {err:#}"),
            }));
        }
        std::thread::sleep(options.interval);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::VecDeque;

    const MACHINE: Uuid = Uuid::from_u128(7);
    const S: Duration = Duration::from_secs(1);

    fn at(secs: i64) -> OffsetDateTime {
        // 2026-12-15T09:00:00Z
        OffsetDateTime::from_unix_timestamp(1_797_325_200 + secs).unwrap()
    }

    /// A scripted idle source: one reading per call.
    struct FakeIdle(VecDeque<Result<Duration>>);

    impl IdleSource for FakeIdle {
        fn name(&self) -> &str {
            "fake"
        }
        fn idle(&mut self) -> Result<Duration> {
            self.0
                .pop_front()
                .unwrap_or_else(|| bail!("no more readings"))
        }
    }

    /// Drives the tracker with a fake source, one reading every 30 seconds from `start`.
    fn drive(
        paths: &Paths,
        tracker: &mut Tracker,
        source: &mut impl IdleSource,
        start: i64,
        ticks: i64,
    ) {
        for n in 0..ticks {
            if let Ok(idle) = source.idle() {
                step(paths, tracker, at(start + n * 30), idle).unwrap();
            }
        }
    }

    fn queued(paths: &Paths) -> Vec<PresenceRow> {
        queue::read_lines(&paths.presence_queue).unwrap().0
    }

    fn assert_contiguous(rows: &[PresenceRow]) {
        for pair in rows.windows(2) {
            assert_eq!(pair[0].ended_at, pair[1].started_at, "{rows:#?}");
            assert_ne!(pair[0].state, pair[1].state, "{rows:#?}");
        }
        for row in rows {
            assert!(row.ended_at >= row.started_at);
            assert_eq!(row.source, "desktop");
            assert_eq!(row.machine_id, MACHINE);
        }
    }

    #[test]
    fn extends_one_active_row_while_input_keeps_coming() {
        let mut tracker = Tracker::resume(MACHINE, None, INTERVAL);
        let first = tracker.tick(at(0), 2 * S);
        assert_eq!(first.len(), 1);
        assert_eq!(first[0].state, State::Active);
        assert_eq!(first[0].started_at, at(0));
        let id = first[0].id;
        for n in 1..=10 {
            let rows = tracker.tick(at(n * 30), 10 * S);
            assert_eq!(rows.len(), 1);
            assert_eq!(rows[0].id, id, "same row, made once");
            assert_eq!(rows[0].ended_at, at(n * 30));
        }
    }

    #[test]
    fn idle_row_starts_at_the_last_input_and_ends_at_the_next() {
        let mut tracker = Tracker::resume(MACHINE, None, INTERVAL);
        let active = tracker.tick(at(0), Duration::ZERO)[0].clone();
        // Last input at 60 s; the reading at 390 s sees 330 s of idle.
        for t in (30..=330).step_by(30) {
            tracker.tick(at(t), Duration::from_secs((t - 60).max(0) as u64));
        }
        let rows = tracker.tick(at(390), 330 * S);
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].id, active.id);
        assert_eq!(
            rows[0].ended_at,
            at(60),
            "the active row shrinks back to the last input"
        );
        assert_eq!(rows[1].state, State::Idle);
        assert_eq!(rows[1].started_at, at(60));
        assert_eq!(rows[1].ended_at, at(390));
        let idle_id = rows[1].id;

        let still = tracker.tick(at(420), 360 * S);
        assert_eq!((still.len(), still[0].id), (1, idle_id));
        // Input at 440 s: the reading at 450 s sees 10 s.
        let back = tracker.tick(at(450), 10 * S);
        assert_eq!(back.len(), 2);
        assert_eq!(back[0].id, idle_id);
        assert_eq!(back[0].ended_at, at(440));
        assert_eq!(back[1].state, State::Active);
        assert_eq!(back[1].started_at, at(440));
        assert_contiguous(&[rows[0].clone(), back[0].clone(), back[1].clone()]);
    }

    #[test]
    fn under_five_minutes_without_input_stays_active() {
        let mut tracker = Tracker::resume(MACHINE, None, INTERVAL);
        tracker.tick(at(0), Duration::ZERO);
        let rows = tracker.tick(at(30), IDLE_AFTER - S);
        assert_eq!((rows.len(), rows[0].state), (1, State::Active));
    }

    #[test]
    fn starting_while_idle_makes_an_idle_row_from_the_last_input() {
        let mut tracker = Tracker::resume(MACHINE, None, INTERVAL);
        let rows = tracker.tick(at(1000), 600 * S);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].state, State::Idle);
        assert_eq!(rows[0].started_at, at(400));
    }

    #[test]
    fn rows_stay_contiguous_across_a_restart() {
        let (_dir, paths) = queue::tests::temp_paths();
        let mut tracker = Tracker::resume(MACHINE, None, INTERVAL);
        let mut source = FakeIdle(
            [0, 30, 60, 90]
                .map(|s| Ok(Duration::from_secs(s)))
                .into_iter()
                .collect(),
        );
        drive(&paths, &mut tracker, &mut source, 0, 4);
        let before = load_state(&paths.presence_state).unwrap().unwrap();
        assert_eq!(before.ended_at, at(90));

        // Restarted 40 s after the last write, already idle for 6 minutes.
        let mut tracker = Tracker::resume(MACHINE, Some(before.clone()), INTERVAL);
        let mut source = FakeIdle([Ok(360 * S), Ok(390 * S)].into_iter().collect());
        drive(&paths, &mut tracker, &mut source, 130, 2);
        let rows = queued(&paths);
        assert_eq!(rows.len(), 2);
        assert_eq!(
            rows[0], before,
            "the old row stays closed at its last write"
        );
        assert_eq!(rows[1].state, State::Idle);
        assert_ne!(rows[1].id, before.id);
        assert_eq!(rows[1].ended_at, at(160));
        assert_contiguous(&rows);

        // Back after a restart in the same state: still a new row, still contiguous.
        let open = load_state(&paths.presence_state).unwrap().unwrap();
        let mut tracker = Tracker::resume(MACHINE, Some(open.clone()), INTERVAL);
        let rows = tracker.tick(at(190), 420 * S);
        assert_eq!(rows.len(), 1);
        assert_ne!(rows[0].id, open.id);
        assert_eq!(rows[0].started_at, open.ended_at);
    }

    #[test]
    fn a_long_pause_leaves_a_gap() {
        let mut tracker = Tracker::resume(MACHINE, None, INTERVAL);
        let first = tracker.tick(at(0), Duration::ZERO)[0].clone();
        tracker.tick(at(30), Duration::ZERO);
        // Asleep for an hour; the first reading after waking sees fresh input.
        let rows = tracker.tick(at(3630), S);
        assert_eq!(rows.len(), 1);
        assert_ne!(rows[0].id, first.id);
        assert_eq!(rows[0].started_at, at(3630));
        // The same after a restart an hour later, idle the whole time: the idle row starts
        // no earlier than the last write.
        let mut tracker = Tracker::resume(MACHINE, Some(rows[0].clone()), INTERVAL);
        let idle = tracker.tick(at(7230), 7200 * S);
        assert_eq!(idle[0].state, State::Idle);
        assert_eq!(idle[0].started_at, at(3630));
    }

    #[test]
    fn a_row_with_no_time_left_changes_state_instead_of_shrinking_to_nothing() {
        let previous = PresenceRow {
            id: Uuid::from_u128(1),
            machine_id: MACHINE,
            source: "desktop".into(),
            state: State::Idle,
            started_at: at(0),
            ended_at: at(100),
        };
        let mut tracker = Tracker::resume(MACHINE, Some(previous), INTERVAL);
        // Restarted right away, active by a hair, then the next reading is idle since before.
        let active = tracker.tick(at(110), IDLE_AFTER - S)[0].clone();
        assert_eq!(active.started_at, at(100));
        let rows = tracker.tick(at(140), IDLE_AFTER + 29 * S);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].id, active.id);
        assert_eq!(rows[0].state, State::Idle);
        assert_eq!(rows[0].started_at, at(100));
    }

    #[test]
    fn source_failures_are_skipped_and_a_long_outage_breaks_the_row() {
        let (_dir, paths) = queue::tests::temp_paths();
        let mut tracker = Tracker::resume(MACHINE, None, INTERVAL);
        let mut source = FakeIdle(
            [
                Ok(Duration::ZERO),
                Err(anyhow::anyhow!("gone")),
                Ok(Duration::ZERO),
                Err(anyhow::anyhow!("gone")),
                Err(anyhow::anyhow!("gone")),
                Ok(Duration::ZERO),
            ]
            .into_iter()
            .collect(),
        );
        drive(&paths, &mut tracker, &mut source, 0, 6);
        let rows = queued(&paths);
        // One missed reading (60 s gap) keeps the row; two (90 s) close it.
        assert_eq!(rows.len(), 2);
        assert_eq!((rows[0].started_at, rows[0].ended_at), (at(0), at(60)));
        assert_eq!(rows[1].started_at, at(150));
    }

    #[test]
    fn rows_serialize_as_the_table_expects() {
        let row = PresenceRow {
            id: Uuid::nil(),
            machine_id: MACHINE,
            source: "desktop".into(),
            state: State::Idle,
            started_at: at(0),
            ended_at: at(30) + time::Duration::milliseconds(250),
        };
        let json = serde_json::to_value(&row).unwrap();
        assert_eq!(json["state"], "idle");
        assert_eq!(json["started_at"], "2026-12-15T09:00:00Z");
        assert_eq!(json["ended_at"], "2026-12-15T09:00:30.25Z");
        let keys: Vec<&str> = json
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect();
        assert_eq!(keys.join(","), COLUMNS);
    }

    struct Recorder {
        sent: Vec<PresenceRow>,
        fail: bool,
        /// Runs during the upload, like the service extending the open row meanwhile.
        during: Option<Box<dyn FnMut()>>,
    }

    impl PresenceUploader for Recorder {
        fn upload(&mut self, batch: &[PresenceRow]) -> Result<()> {
            if self.fail {
                bail!("offline");
            }
            self.sent.extend_from_slice(batch);
            if let Some(during) = self.during.as_mut() {
                during();
            }
            Ok(())
        }
    }

    #[test]
    fn upload_sends_rows_and_keeps_the_ones_extended_meanwhile() {
        let (_dir, paths) = queue::tests::temp_paths();
        let mut tracker = Tracker::resume(MACHINE, None, INTERVAL);
        // Last input at 30 s; idle from the reading at 330 s.
        for t in (0..=330).step_by(30) {
            step(
                &paths,
                &mut tracker,
                at(t),
                Duration::from_secs((t as u64).saturating_sub(30)),
            )
            .unwrap();
        }
        assert_eq!(queued(&paths).len(), 2);
        assert!(pending(&paths));

        // Offline: everything stays.
        let mut offline = Recorder {
            sent: vec![],
            fail: true,
            during: None,
        };
        assert!(upload(&paths, &mut offline).is_err());
        assert_eq!(queued(&paths).len(), 2);

        // The service extends the open idle row while the upload is in flight.
        let extend_paths = paths.clone();
        let open = tracker.open().unwrap().clone();
        let mut recorder = Recorder {
            sent: vec![],
            fail: false,
            during: Some(Box::new(move || {
                let mut later = open.clone();
                later.ended_at = at(360);
                enqueue(&extend_paths, &[later]).unwrap();
            })),
        };
        let report = upload(&paths, &mut recorder).unwrap();
        assert_eq!(report.uploaded, 2);
        assert_eq!(report.remaining, 1);
        let left = queued(&paths);
        assert_eq!(left.len(), 1);
        assert_eq!(
            left[0].ended_at,
            at(360),
            "the newer version uploads next time"
        );

        let mut recorder = Recorder {
            sent: vec![],
            fail: false,
            during: None,
        };
        let report = upload(&paths, &mut recorder).unwrap();
        assert_eq!((report.uploaded, report.remaining), (1, 0));
        assert_eq!(
            recorder.sent[0].id, left[0].id,
            "same id: the server upserts it"
        );
        assert!(!pending(&paths));
    }

    #[test]
    fn parses_logind() {
        let now = SystemTime::UNIX_EPOCH + Duration::from_secs(1_800_000_000);
        let since_us = (1_800_000_000u64 - 400) * 1_000_000;
        assert_eq!(
            parse_logind(&format!("IdleHint=yes\nIdleSinceHint={since_us}\n"), now),
            Some(400 * S)
        );
        assert_eq!(
            parse_logind(&format!("IdleHint=no\nIdleSinceHint={since_us}\n"), now),
            Some(Duration::ZERO)
        );
        // Never set by the desktop (Hyprland, Sway): not a usable source.
        assert_eq!(parse_logind("IdleHint=no\nIdleSinceHint=0\n", now), None);
        assert_eq!(parse_logind("", now), None);
    }

    #[test]
    fn idle_file_reads_milliseconds() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("idle");
        let mut source = IdleFile(file.clone());
        assert!(source.idle().is_err(), "a missing file is a failed reading");
        fs::write(&file, "301000\n").unwrap();
        assert_eq!(source.idle().unwrap(), Duration::from_secs(301));
        fs::write(&file, "soon").unwrap();
        assert!(source.idle().is_err());
    }

    #[test]
    fn parses_dbus_ioreg_replies() {
        assert_eq!(parse_dbus_u32("(uint32 1234,)\n"), Some(1234));
        assert_eq!(parse_dbus_u32("u 98765\n"), Some(98765));
        assert_eq!(parse_dbus_u32("Error"), None);
        let ioreg = r#"    | |   "HIDIdleTime" = 4200000000
    | |   "HIDKeyboard" = 1"#;
        assert_eq!(parse_ioreg(ioreg), Some(Duration::from_millis(4200)));
        assert_eq!(parse_ioreg("nothing"), None);
    }
}
