// In-app updates (OTA) from GitHub Releases.
// latest.json (published with every release) lists two signed artifacts:
//   windows-x86_64-nsis      the installer: run in passive mode, it restarts the app
//   windows-x86_64-portable  the portable exe: we swap our own exe and restart
// The plugin downloads the artifact and checks its minisign signature (key in
// tauri.conf.json, bound to the announced version) before anything is run.

use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_updater::{Update, UpdaterExt};

const CHECK_EVERY: Duration = Duration::from_secs(6 * 3600);

/// Portable = no NSIS uninstaller next to the exe.
pub fn is_portable() -> bool {
    std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| !d.join("uninstall.exe").exists()))
        .unwrap_or(true)
}

pub struct Updates {
    app: AppHandle,
    status: Mutex<Value>,
    pending: Mutex<Option<Update>>,
}

impl Updates {
    pub fn new(app: AppHandle) -> Arc<Updates> {
        let current = app.package_info().version.to_string();
        Arc::new(Updates {
            app,
            status: Mutex::new(json!({
                "state": "idle", "current": current, "portable": is_portable(),
                "version": null, "notes": "", "date": null, "progress": null, "error": "", "checkedAt": null,
            })),
            pending: Mutex::new(None),
        })
    }

    pub fn status(&self) -> Value {
        self.status.lock().unwrap().clone()
    }

    fn set(&self, patch: Value) {
        let snap = {
            let mut s = self.status.lock().unwrap();
            if let (Some(obj), Some(p)) = (s.as_object_mut(), patch.as_object()) {
                for (k, v) in p {
                    obj.insert(k.clone(), v.clone());
                }
            }
            s.clone()
        };
        let _ = self.app.emit("update:status", snap);
    }

    fn state(&self) -> String {
        self.status.lock().unwrap()["state"].as_str().unwrap_or("").to_string()
    }

    fn busy(&self) -> bool {
        matches!(self.state().as_str(), "checking" | "downloading" | "installing")
    }

    fn updater(&self) -> Result<tauri_plugin_updater::Updater, String> {
        let target = if is_portable() { "windows-x86_64-portable" } else { "windows-x86_64-nsis" };
        let mut b = self.app.updater_builder().target(target).timeout(Duration::from_secs(60));
        // Test hooks: another manifest, and (debug builds) a pretend current version.
        if let Ok(url) = std::env::var("SBS_UPDATE_URL") {
            let url = url.parse().map_err(|e| format!("SBS_UPDATE_URL: {e}"))?;
            b = b.endpoints(vec![url]).map_err(|e| e.to_string())?;
        }
        #[cfg(debug_assertions)]
        if let Some(cur) = std::env::var("SBS_UPDATE_CURRENT").ok().and_then(|v| semver::Version::parse(&v).ok()) {
            b = b.version_comparator(move |_, r| r.version > cur);
        }
        let app = self.app.clone();
        b = b.on_before_exit(move || before_exit(&app));
        b.build().map_err(|e| e.to_string())
    }

    /// Looks for a newer release. `manual` = the user clicked "check".
    pub async fn check(&self, manual: bool) -> Value {
        if self.busy() {
            return self.status();
        }
        let prev = self.state();
        self.set(json!({ "state": "checking", "error": "" }));
        let res = match self.updater() {
            Ok(u) => u.check().await.map_err(|e| e.to_string()),
            Err(e) => Err(e),
        };
        let now = crate::util::now_ms();
        match res {
            Ok(Some(u)) => {
                let fresh = prev != "available";
                self.set(json!({
                    "state": "available", "version": u.version, "notes": u.body.clone().unwrap_or_default(),
                    "date": u.date.map(|d| d.unix_timestamp() * 1000), "checkedAt": now, "progress": null,
                }));
                if fresh && !manual {
                    let _ = self.app.emit("toast", json!({ "msg": format!("Update v{} tersedia", u.version) }));
                }
                *self.pending.lock().unwrap() = Some(u);
            }
            Ok(None) => self.set(json!({ "state": "latest", "version": null, "checkedAt": now })),
            Err(e) => self.set(json!({ "state": "error", "error": friendly(&e), "checkedAt": now })),
        }
        self.status()
    }

    /// Downloads, verifies and applies the pending update. On success the app restarts.
    pub async fn install(&self) -> Result<(), String> {
        if self.busy() {
            return Err("Update sedang berjalan".into());
        }
        let Some(u) = self.pending.lock().unwrap().clone() else {
            return Err("Belum ada update. Klik \"Cek update\" dulu.".into());
        };
        self.set(json!({ "state": "downloading", "progress": 0.0, "error": "" }));
        let mut got: u64 = 0;
        let mut last = Instant::now();
        let bytes = u
            .download(
                |chunk, total| {
                    got += chunk as u64;
                    if last.elapsed() > Duration::from_millis(150) {
                        last = Instant::now();
                        let p = total.filter(|t| *t > 0).map(|t| got as f64 / t as f64);
                        self.set(json!({ "progress": p, "bytes": got }));
                    }
                },
                || {},
            )
            .await;
        let bytes = match bytes {
            Ok(b) => b,
            Err(e) => {
                let msg = friendly(&e.to_string());
                self.set(json!({ "state": "available", "error": msg, "progress": null }));
                return Err(msg);
            }
        };
        self.set(json!({ "state": "installing", "progress": 1.0 }));
        let res = if is_portable() {
            self.swap_and_restart(&bytes)
        } else {
            // Runs the installer and exits the app (before_exit flushes first).
            u.install(&bytes).map_err(|e| e.to_string())
        };
        if let Err(e) = &res {
            self.set(json!({ "state": "error", "error": format!("Gagal memasang update: {e}") }));
        }
        res
    }

    fn swap_and_restart(&self, bytes: &[u8]) -> Result<(), String> {
        let exe = swap_exe(bytes)?;
        let spawned = std::process::Command::new(&exe).arg(format!("--wait-pid={}", std::process::id())).spawn();
        if let Err(e) = spawned {
            // Put the old exe back so the next start still works.
            let _ = std::fs::remove_file(&exe);
            let _ = std::fs::rename(old_path(&exe), &exe);
            return Err(format!("tidak bisa menjalankan versi baru: {e}"));
        }
        // RunEvent::Exit flushes the library and closes connections.
        self.app.exit(0);
        Ok(())
    }

    /// First check shortly after start, then every 6 hours (when enabled).
    pub fn schedule(self: &Arc<Self>, enabled: impl Fn() -> bool + Send + 'static) {
        // Test instances (separate data folder) stay offline unless pointed at a manifest.
        if std::env::var_os("SBS_USERDATA").is_some() && std::env::var_os("SBS_UPDATE_URL").is_none() {
            return;
        }
        let me = self.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_secs(10)).await;
            loop {
                if enabled() {
                    me.check(false).await;
                }
                tokio::time::sleep(CHECK_EVERY).await;
            }
        });
    }
}

fn before_exit(app: &AppHandle) {
    if let Some(core) = app.try_state::<Arc<crate::core::Core>>() {
        core.flush();
    }
}

fn old_path(exe: &std::path::Path) -> PathBuf {
    exe.with_extension("old.exe")
}

/// Puts the new exe in place of the running one (Windows allows renaming a running exe).
fn swap_exe(bytes: &[u8]) -> Result<PathBuf, String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let new = exe.with_extension("new.exe");
    let old = old_path(&exe);
    std::fs::write(&new, bytes).map_err(|e| format!("tidak bisa menulis ke folder aplikasi ({e})"))?;
    let _ = std::fs::remove_file(&old);
    if let Err(e) = std::fs::rename(&exe, &old) {
        let _ = std::fs::remove_file(&new);
        return Err(format!("tidak bisa mengganti exe ({e})"));
    }
    if let Err(e) = std::fs::rename(&new, &exe) {
        let _ = std::fs::rename(&old, &exe);
        return Err(format!("tidak bisa mengganti exe ({e})"));
    }
    Ok(exe)
}

/// Removes what a previous portable update left behind.
pub fn cleanup_after_update() {
    if let Ok(exe) = std::env::current_exe() {
        for p in [old_path(&exe), exe.with_extension("new.exe")] {
            if p.exists() {
                for _ in 0..20 {
                    if std::fs::remove_file(&p).is_ok() {
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(250));
                }
            }
        }
    }
}

fn friendly(e: &str) -> String {
    let l = e.to_lowercase();
    if l.contains("signature") || l.contains("minisign") {
        format!("Tanda tangan update tidak cocok, update ditolak demi keamanan ({e})")
    } else if l.contains("dns") || l.contains("connect") || l.contains("timed out") || l.contains("network") {
        "Tidak bisa menghubungi GitHub. Periksa koneksi internet.".into()
    } else if l.contains("404") || l.contains("status code") {
        "Info update belum tersedia di GitHub (rilis tanpa latest.json).".into()
    } else {
        e.to_string()
    }
}
