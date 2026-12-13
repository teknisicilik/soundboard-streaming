// USB mode: watch for Android phones over adb and map the phone's localhost:<port>
// to this PC with `adb reverse`, so the app on the phone simply connects to
// 127.0.0.1 — no Wi-Fi needed and latency stays in the low milliseconds.

use serde::Serialize;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

#[derive(Clone, Serialize, Debug)]
pub struct Device {
    pub serial: String,
    pub state: String,
    pub model: String,
    pub reversed: bool,
    pub error: String,
}

pub struct RunResult {
    pub ok: bool,
    pub out: String,
    pub err: String,
    pub not_found: bool,
}

impl RunResult {
    pub fn to_json(&self) -> Value {
        json!({ "ok": self.ok, "out": self.out, "err": self.err })
    }
}

pub struct Adb {
    pub path: PathBuf,
    /// adb shipped inside the app (extracted on start): only that server is killed on exit.
    pub bundled: bool,
    state: Mutex<(bool, BTreeMap<String, Device>)>, // (available, devices)
}

/// Writes the adb files embedded in the EXE to `dir`, if any were embedded.
pub fn extract_bundled(files: &[(&str, &[u8])], dir: &Path) -> Option<PathBuf> {
    if !files.iter().any(|(n, _)| *n == "adb.exe") {
        return None;
    }
    std::fs::create_dir_all(dir).ok()?;
    for (name, bytes) in files {
        let target = dir.join(name);
        let same = std::fs::metadata(&target).map(|m| m.len() == bytes.len() as u64).unwrap_or(false);
        // A running adb server locks adb.exe; an identical copy is already in place then.
        if !same {
            let _ = std::fs::write(&target, bytes);
        }
    }
    let exe = dir.join("adb.exe");
    exe.exists().then_some(exe)
}

pub fn find_adb(bundled: Option<PathBuf>) -> (PathBuf, bool) {
    if let Some(p) = bundled {
        return (p, true);
    }
    let mut candidates: Vec<PathBuf> = vec![];
    if cfg!(debug_assertions) {
        candidates.push(Path::new(env!("CARGO_MANIFEST_DIR")).join("../vendor/adb/adb.exe"));
    }
    for env in ["ANDROID_HOME", "ANDROID_SDK_ROOT"] {
        if let Ok(v) = std::env::var(env) {
            candidates.push(Path::new(&v).join("platform-tools").join("adb.exe"));
        }
    }
    if let Ok(v) = std::env::var("LOCALAPPDATA") {
        candidates.push(Path::new(&v).join("Android").join("Sdk").join("platform-tools").join("adb.exe"));
    }
    for c in candidates {
        if c.exists() {
            return (c, false);
        }
    }
    ("adb".into(), false) // hope it's on PATH
}

pub async fn run(adb: &Path, args: &[&str], timeout: Duration) -> RunResult {
    let mut cmd = tokio::process::Command::new(adb);
    cmd.args(args).kill_on_drop(true).stdin(std::process::Stdio::null());
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    match tokio::time::timeout(timeout, cmd.output()).await {
        Err(_) => RunResult { ok: false, out: String::new(), err: "timeout".into(), not_found: false },
        Ok(Err(e)) => RunResult {
            ok: false,
            out: String::new(),
            err: e.to_string(),
            not_found: e.kind() == std::io::ErrorKind::NotFound,
        },
        Ok(Ok(o)) => RunResult {
            ok: o.status.success(),
            out: String::from_utf8_lossy(&o.stdout).into(),
            err: String::from_utf8_lossy(&o.stderr).into(),
            not_found: false,
        },
    }
}

const STATES: &[&str] = &["device", "unauthorized", "offline", "authorizing", "no permissions"];

/// One line of `adb devices -l` → (serial, state, model).
pub fn parse_device_line(line: &str) -> Option<(String, String, String)> {
    let line = line.trim();
    let (serial, rest) = line.split_once(char::is_whitespace)?;
    let rest = rest.trim_start();
    let state = STATES.iter().find(|s| {
        rest.starts_with(**s) && rest[s.len()..].chars().next().map(|c| !c.is_alphanumeric() && c != '_').unwrap_or(true)
    })?;
    let model = rest
        .split_whitespace()
        .find_map(|t| t.strip_prefix("model:"))
        .unwrap_or("")
        .replace('_', " ");
    Some((serial.to_string(), state.to_string(), model))
}

impl Adb {
    pub fn new(path: PathBuf, bundled: bool) -> Adb {
        Adb { path, bundled, state: Mutex::new((true, BTreeMap::new())) }
    }

    pub fn status(&self) -> Value {
        let g = self.state.lock().unwrap();
        json!({
            "available": g.0,
            "adb": self.path.display().to_string(),
            "devices": g.1.values().collect::<Vec<_>>(),
        })
    }

    /// One poll of `adb devices`; returns true when the status changed.
    pub async fn tick(&self, port: u16, n: u64) -> bool {
        let res = run(&self.path, &["devices", "-l"], Duration::from_secs(8)).await;
        if !res.ok && res.not_found {
            let mut g = self.state.lock().unwrap();
            let changed = g.0;
            g.0 = false;
            return changed;
        }
        let mut changed = {
            let mut g = self.state.lock().unwrap();
            let c = !g.0;
            g.0 = true;
            c
        };
        let mut seen = vec![];
        for line in res.out.lines().skip(1) {
            let Some((serial, state, model)) = parse_device_line(line) else { continue };
            seen.push(serial.clone());
            let (need_check, need_reverse) = {
                let mut g = self.state.lock().unwrap();
                let dev = g.1.entry(serial.clone()).or_insert_with(|| {
                    changed = true;
                    Device { serial: serial.clone(), state: state.clone(), model, reversed: false, error: String::new() }
                });
                if dev.state != state {
                    dev.state = state.clone();
                    dev.reversed = false;
                    changed = true;
                }
                let ready = state == "device";
                // Every ~10 s make sure the mapping still exists (an adb server restart drops it).
                (ready && dev.reversed && n % 4 == 0, ready && !dev.reversed)
            };
            let mut reverse = need_reverse;
            if need_check {
                let l = run(&self.path, &["-s", &serial, "reverse", "--list"], Duration::from_secs(8)).await;
                if l.ok && !l.out.contains(&format!("tcp:{port}")) {
                    reverse = true;
                }
            }
            if reverse {
                let p = format!("tcp:{port}");
                let r = run(&self.path, &["-s", &serial, "reverse", &p, &p], Duration::from_secs(8)).await;
                let mut g = self.state.lock().unwrap();
                if let Some(dev) = g.1.get_mut(&serial) {
                    dev.reversed = r.ok;
                    dev.error = if r.ok { String::new() } else { crate::util::trunc(r.err.trim(), 200) };
                }
                changed = true;
            }
        }
        let mut g = self.state.lock().unwrap();
        let before = g.1.len();
        g.1.retain(|k, _| seen.contains(k));
        changed || g.1.len() != before
    }

    /// Launch the remote app on a connected phone, already set to USB mode.
    pub async fn launch_app(&self, serial: &str) -> RunResult {
        run(
            &self.path,
            &["-s", serial, "shell", "am", "start", "-n", "com.teknisicilik.soundboard/.MainActivity", "--es", "mode", "usb"],
            Duration::from_secs(8),
        )
        .await
    }

    pub fn kill_server_blocking(&self) {
        let mut cmd = std::process::Command::new(&self.path);
        cmd.arg("kill-server");
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000);
        }
        if let Ok(mut child) = cmd.spawn() {
            for _ in 0..30 {
                if let Ok(Some(_)) = child.try_wait() {
                    return;
                }
                std::thread::sleep(Duration::from_millis(100));
            }
            let _ = child.kill();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_devices() {
        let d = parse_device_line("R58M123ABC  device usb:1-1 product:a51 model:SM_A515F device:a51 transport_id:3").unwrap();
        assert_eq!(d, ("R58M123ABC".into(), "device".into(), "SM A515F".into()));
        let u = parse_device_line("emulator-5554\tunauthorized transport_id:1").unwrap();
        assert_eq!(u.1, "unauthorized");
        let np = parse_device_line("0123 no permissions (user in plugdev group); see [http://...]").unwrap();
        assert_eq!(np.1, "no permissions");
        assert!(parse_device_line("List of devices attached").is_none());
        assert!(parse_device_line("").is_none());
    }
}
