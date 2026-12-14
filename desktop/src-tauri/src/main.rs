// Soundboard Streaming — Tauri shell. The window hosts the UI (src/renderer);
// everything else (native audio engine, library, remote server, OBS, adb,
// hotkeys, tray) runs here in Rust.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod adb;
mod audio;
mod core;
mod discord;
mod hotkeys;
mod obs;
mod server;
mod store;
mod update;
mod util;
mod wasapi;
mod winsys;

mod embedded {
    include!(concat!(env!("OUT_DIR"), "/embedded.rs"));
}

use crate::core::Core;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use tauri::menu::{MenuBuilder, MenuItemBuilder};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, RunEvent, State, WebviewUrl, WebviewWindowBuilder, WindowEvent};

type Ctx<'a> = State<'a, Arc<Core>>;
type Upd<'a> = State<'a, Arc<update::Updates>>;

fn appdata_dir() -> PathBuf {
    let base = std::env::var("APPDATA").map(PathBuf::from).unwrap_or_else(|_| std::env::temp_dir());
    base.join("Soundboard Streaming")
}

/// Same places the Electron version used, so existing libraries are picked up:
/// SBS_USERDATA (test aid) → installed app: %APPDATA% → portable EXE: next to the EXE.
fn data_dir() -> PathBuf {
    if let Ok(d) = std::env::var("SBS_USERDATA") {
        return PathBuf::from(d).join("data");
    }
    let exe_dir = std::env::current_exe().ok().and_then(|p| p.parent().map(|p| p.to_path_buf()));
    match exe_dir {
        Some(dir) if !cfg!(debug_assertions) && !dir.join("uninstall.exe").exists() => dir.join("SoundboardData"),
        _ => appdata_dir().join("data"),
    }
}

fn show_window(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

fn quit(app: &AppHandle) {
    if let Some(core) = app.try_state::<Arc<Core>>() {
        core.quitting.store(true, Ordering::SeqCst);
    }
    app.exit(0);
}

// ---- commands (window.sb in src/renderer/tauri-bridge.js) ----------------------------

#[tauri::command]
async fn app_init(core: Ctx<'_>, upd: Upd<'_>) -> Result<Value, String> {
    let lib = serde_json::to_value(&core.store.lock().unwrap().data).unwrap();
    Ok(json!({
        "library": lib,
        "status": core.full_status(),
        "obs": core.obs.snapshot(),
        "discord": core.discord.snapshot(),
        "sys": core.sys_snapshot(),
        "update": upd.status(),
        "version": core.app.package_info().version.to_string(),
        "dataDir": core.data_dir.display().to_string(),
    }))
}

#[tauri::command]
async fn lib_mutate(core: Ctx<'_>, op: String, args: Vec<Value>) -> Result<Value, String> {
    core.with_store(|st| st.mutate(&op, &args))
}

#[tauri::command]
async fn sound_read(core: Ctx<'_>, id: String) -> Result<tauri::ipc::Response, String> {
    let path = {
        let st = core.store.lock().unwrap();
        st.get_sound(&id).map(|s| st.sound_path(s)).ok_or("file hilang")?
    };
    let bytes = tokio::fs::read(path).await.map_err(|e| e.to_string())?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
async fn import_dialog(core: Ctx<'_>, bank_id: String) -> Result<Value, String> {
    use tauri_plugin_dialog::DialogExt;
    let mut dlg = core.app.dialog().file().set_title("Import sound").add_filter(
        "Audio",
        &["mp3", "wav", "ogg", "oga", "flac", "m4a", "aac", "webm", "opus", "mp4"],
    );
    if let Some(w) = core.app.get_webview_window("main") {
        dlg = dlg.set_parent(&w);
    }
    let (tx, rx) = tokio::sync::oneshot::channel();
    dlg.pick_files(move |files| {
        let _ = tx.send(files);
    });
    let paths: Vec<PathBuf> = rx
        .await
        .ok()
        .flatten()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|f| f.into_path().ok())
        .collect();
    Ok(core.import_paths(&paths, &bank_id))
}

#[tauri::command]
async fn import_paths(core: Ctx<'_>, paths: Vec<String>, bank_id: String) -> Result<Value, String> {
    let paths: Vec<PathBuf> = paths.into_iter().map(PathBuf::from).collect();
    Ok(core.import_paths(&paths, &bank_id))
}

/// Raw body = file bytes; headers carry the (URI-encoded) file name and bank id.
/// Used for files dropped on the window.
#[tauri::command]
async fn import_bytes(core: Ctx<'_>, request: tauri::ipc::Request<'_>) -> Result<Value, String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else { return Err("body harus berupa bytes".into()) };
    let header = |k: &str| {
        request.headers().get(k).and_then(|v| v.to_str().ok()).map(|s| {
            let bytes: Vec<u8> = percent_decode(s);
            String::from_utf8_lossy(&bytes).into_owned()
        })
    };
    let name = header("x-name").unwrap_or_else(|| "sound".into());
    let bank = header("x-bank").unwrap_or_default();
    Ok(match core.with_store(|st| st.import_bytes(bytes, util::basename(&name), &bank, None)) {
        Ok(s) => json!({ "imported": [s.id], "errors": [] }),
        Err(e) => json!({ "imported": [], "errors": [format!("{name}: {e}")] }),
    })
}

fn percent_decode(s: &str) -> Vec<u8> {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            if let Ok(v) = u8::from_str_radix(&s[i + 1..i + 3], 16) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    out
}

#[tauri::command]
async fn import_samples(core: Ctx<'_>) -> Result<Value, String> {
    Ok(core.import_samples(embedded::SAMPLES))
}

#[tauri::command]
async fn settings_update(core: Ctx<'_>, patch: Value) -> Result<Value, String> {
    let conn = |o: &store::ObsCfg| (o.enabled, o.url.clone(), o.password.clone());
    let dconn = |d: &store::DiscordCfg| (d.enabled, d.client_id.trim().to_string(), d.client_secret.trim().to_string());
    let (before, dbefore) = {
        let st = core.store.lock().unwrap();
        (conn(&st.settings().obs), dconn(&st.settings().discord))
    };
    let mut patch = patch;
    // Tokens belong to one Discord application: a new Client ID needs a new consent.
    let new_id = patch.pointer("/discord/clientId").and_then(Value::as_str).map(|s| s.trim().to_string());
    if new_id.is_some_and(|id| id != dbefore.1) {
        for k in ["accessToken", "refreshToken"] {
            patch["discord"][k] = json!("");
        }
        patch["discord"]["expiresAt"] = json!(0);
    }
    let st = core.with_store(|s| s.update_settings(&patch));
    if patch.get("stopAllHotkey").is_some() {
        core.register_hotkeys();
    }
    if conn(&st.obs) != before {
        core.obs.reconfigure();
    }
    if dconn(&st.discord) != dbefore {
        core.discord.set_config(st.discord.clone());
        if st.discord.enabled {
            core.discord.reconfigure();
        } else {
            core.discord.disconnect();
        }
    }
    core.push_status();
    Ok(serde_json::to_value(st).unwrap())
}

#[tauri::command]
async fn pin_regen(core: Ctx<'_>) -> Result<String, String> {
    let pin = core.with_store(|s| s.regenerate_pin());
    core.push_status();
    Ok(pin)
}

#[tauri::command]
async fn qr(text: String) -> Result<String, String> {
    use base64::Engine;
    use qrcode::render::svg;
    let code = qrcode::QrCode::new(text.as_bytes()).map_err(|e| e.to_string())?;
    let image = code
        .render::<svg::Color>()
        .min_dimensions(360, 360)
        .quiet_zone(true)
        .dark_color(svg::Color("#0b0f17"))
        .light_color(svg::Color("#ffffff"))
        .build();
    Ok(format!("data:image/svg+xml;base64,{}", base64::engine::general_purpose::STANDARD.encode(image)))
}

#[tauri::command]
async fn open_data_dir(core: Ctx<'_>) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    core.app.opener().open_path(core.data_dir.display().to_string(), None::<&str>).map_err(|e| e.to_string())
}

#[tauri::command]
async fn open_url(core: Ctx<'_>, url: String) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    if url.starts_with("http://") || url.starts_with("https://") {
        core.app.opener().open_url(url, None::<&str>).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
async fn adb_launch(core: Ctx<'_>, serial: String) -> Result<Value, String> {
    Ok(core.adb.launch_app(&serial).await.to_json())
}

#[tauri::command]
async fn obs_refresh(core: Ctx<'_>) -> Result<(), String> {
    core.obs.refresh_all().await;
    Ok(())
}

#[tauri::command]
async fn obs_cmd(core: Ctx<'_>, cmd: Value) -> Result<String, String> {
    let cmd = if cmd.is_object() { cmd } else { json!({}) };
    Ok(core.obs.command(&cmd).await)
}

#[tauri::command]
async fn obs_sources(core: Ctx<'_>, scene: Option<String>) -> Result<Vec<String>, String> {
    Ok(core.obs.scene_sources(scene.as_deref().unwrap_or("")).await)
}

#[tauri::command]
async fn deck_down(core: Ctx<'_>, id: String) -> Result<Vec<String>, String> {
    let core = core.inner().clone();
    let errors = core.deck_down(&id).await;
    Ok(errors)
}

#[tauri::command]
async fn deck_up(core: Ctx<'_>, id: String) -> Result<(), String> {
    core.deck_up(&id);
    Ok(())
}

#[tauri::command]
async fn obs_scene_sound(core: Ctx<'_>, scene: String, id: Option<String>) -> Result<(), String> {
    core.set_scene_sound(&scene, id.as_deref().unwrap_or(""));
    Ok(())
}

#[tauri::command]
async fn discord_authorize(core: Ctx<'_>) -> Result<(), String> {
    core.discord.authorize().await
}

#[tauri::command]
async fn discord_channels(core: Ctx<'_>) -> Result<Vec<Value>, String> {
    core.discord.voice_channels().await
}

#[tauri::command]
async fn update_status(upd: Upd<'_>) -> Result<Value, String> {
    Ok(upd.status())
}

#[tauri::command]
async fn update_check(upd: Upd<'_>) -> Result<Value, String> {
    Ok(upd.check(true).await)
}

#[tauri::command]
async fn update_install(upd: Upd<'_>) -> Result<(), String> {
    upd.install().await
}

#[tauri::command]
async fn win_start_apps() -> Result<Vec<Value>, String> {
    let list = tauri::async_runtime::spawn_blocking(winsys::start_menu_apps).await.map_err(|e| e.to_string())?;
    Ok(list.into_iter().map(|(name, path)| json!({ "name": name, "path": path })).collect())
}

/// kind: "file" (programs first) or "folder". Returns the chosen path or null.
#[tauri::command]
async fn pick_path(core: Ctx<'_>, kind: String) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    let mut dlg = core.app.dialog().file();
    if let Some(w) = core.app.get_webview_window("main") {
        dlg = dlg.set_parent(&w);
    }
    let (tx, rx) = tokio::sync::oneshot::channel();
    if kind == "folder" {
        dlg.set_title("Pilih folder").pick_folder(move |f| {
            let _ = tx.send(f);
        });
    } else {
        dlg.set_title("Pilih aplikasi atau file")
            .add_filter("Aplikasi", &["exe", "lnk", "bat", "cmd", "url"])
            .add_filter("Semua file", &["*"])
            .pick_file(move |f| {
                let _ = tx.send(f);
            });
    }
    Ok(rx.await.ok().flatten().and_then(|f| f.into_path().ok()).map(|p| p.to_string_lossy().into_owned()))
}

#[tauri::command]
async fn win_audio_apps() -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(winsys::audio_apps).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn hotkeys_suspend(core: Ctx<'_>, on: bool) -> Result<(), String> {
    if on {
        core.unregister_hotkeys();
    } else {
        core.register_hotkeys();
    }
    Ok(())
}

/// Pad clicks, preview and STOP from the window: {t: play|release|stop|stopAll, id}.
#[tauri::command]
fn engine_cmd(core: Ctx<'_>, cmd: Value) {
    core.engine(cmd);
}

/// Master volume while dragging the slider (saved separately, debounced).
#[tauri::command]
fn engine_master(core: Ctx<'_>, v: f64) {
    core.audio.set_master(v.clamp(0.0, 1.5));
}

/// Output and input devices for the settings.
#[tauri::command]
async fn audio_devices() -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let def_out = wasapi::default_device(true);
        let def_in = wasapi::default_device(false);
        json!({
            "outputs": wasapi::list(true), "inputs": wasapi::list(false),
            "defaultOutput": def_out.map(|d| d.name).unwrap_or_default(),
            "defaultInput": def_in.map(|d| d.name).unwrap_or_default(),
        })
    })
    .await
    .map_err(|e| e.to_string())
}

/// Fallback decode done by the webview (codecs symphonia lacks): raw body =
/// interleaved stereo f32 at 48 kHz, header "x-sound-id".
#[tauri::command]
fn engine_pcm(core: Ctx<'_>, request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let id = request.headers().get("x-sound-id").and_then(|v| v.to_str().ok()).ok_or("id?")?.to_string();
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else { return Err("body?".into()) };
    let data: Vec<f32> = bytes.chunks_exact(4).map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]])).collect();
    if data.len() < 2 {
        return Err("audio kosong".into());
    }
    core.audio.put_pcm(&id, data);
    Ok(())
}

// ---- startup --------------------------------------------------------------------------

/// Lets the page use the mic and pick audio outputs without a WebView2 prompt
/// (the Electron version granted these the same way).
#[cfg(windows)]
fn grant_media_permissions(w: &tauri::WebviewWindow) {
    use webview2_com::Microsoft::Web::WebView2::Win32::*;
    use webview2_com::PermissionRequestedEventHandler;
    let _ = w.with_webview(|wv| unsafe {
        let Ok(core) = wv.controller().CoreWebView2() else { return };
        let handler = PermissionRequestedEventHandler::create(Box::new(|_, args| {
            if let Some(args) = args {
                let mut kind = COREWEBVIEW2_PERMISSION_KIND::default();
                args.PermissionKind(&mut kind)?;
                if kind == COREWEBVIEW2_PERMISSION_KIND_MICROPHONE {
                    args.SetState(COREWEBVIEW2_PERMISSION_STATE_ALLOW)?;
                }
            }
            Ok(())
        }));
        let mut token = Default::default();
        let _ = core.add_PermissionRequested(&handler, &mut token);
    });
}

fn setup(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let handle = app.handle().clone();
    let dir = data_dir();
    let store = store::Store::open(&dir)?;
    let bundled = adb::extract_bundled(embedded::ADB, &appdata_dir().join("adb"));
    let (adb_path, is_bundled) = adb::find_adb(bundled);
    let core = Core::new(handle.clone(), dir, store, adb::Adb::new(adb_path, is_bundled));
    app.manage(core.clone());
    let updates = update::Updates::new(handle.clone());
    app.manage(updates.clone());
    std::thread::spawn(update::cleanup_after_update);
    let c = core.clone();
    updates.schedule(move || c.store.lock().unwrap().settings().check_updates);

    // Window. Sounds are triggered remotely while the window may be hidden in the
    // tray: no autoplay gesture, no background throttling of the audio engine.
    let hidden = std::env::args().any(|a| a == "--hidden");
    let win = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("renderer/index.html".into()))
        .title("Soundboard Streaming")
        .inner_size(1280.0, 820.0)
        .min_inner_size(900.0, 600.0)
        .background_color(tauri::window::Color(0x0b, 0x0f, 0x17, 0xff))
        .disable_drag_drop_handler() // HTML5 drag & drop for pads, deck buttons and dropped files
        .additional_browser_args(
            "--autoplay-policy=no-user-gesture-required --disable-background-timer-throttling \
             --disable-renderer-backgrounding --disable-backgrounding-occluded-windows \
             --disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,CalculateNativeWinOcclusion",
        )
        .visible(false)
        .build()?;
    #[cfg(windows)]
    grant_media_permissions(&win);
    if !hidden {
        win.show()?;
    }
    // Dev aid: SBS_EVAL=<js> runs a script in the window once it has loaded.
    #[cfg(debug_assertions)]
    if let Ok(js) = std::env::var("SBS_EVAL") {
        let w = win.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_secs(3)).await;
            let _ = w.eval(&js);
        });
    }
    let c = core.clone();
    win.on_window_event(move |e| {
        if let WindowEvent::CloseRequested { api, .. } = e {
            let to_tray = c.store.lock().unwrap().settings().close_to_tray;
            if !c.quitting.load(Ordering::SeqCst) && to_tray {
                api.prevent_close();
                if let Some(w) = c.app.get_webview_window("main") {
                    let _ = w.hide();
                }
            } else {
                quit(&c.app);
            }
        }
    });

    // Tray
    let menu = MenuBuilder::new(app)
        .item(&MenuItemBuilder::with_id("show", "Buka Soundboard").build(app)?)
        .item(&MenuItemBuilder::with_id("stop", "Stop semua sound").build(app)?)
        .separator()
        .item(&MenuItemBuilder::with_id("quit", "Keluar").build(app)?)
        .build()?;
    let c = core.clone();
    let tray = TrayIconBuilder::with_id("tray")
        .icon(tauri::image::Image::from_bytes(include_bytes!("../../assets/tray.png"))?)
        .tooltip("Soundboard Streaming")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(move |app, e| match e.id().as_ref() {
            "show" => show_window(app),
            "stop" => c.engine(json!({ "t": "stopAll" })),
            "quit" => quit(app),
            _ => {}
        })
        .on_tray_icon_event(|t, e| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = e {
                show_window(t.app_handle());
            }
        })
        .build(app)?;
    *core.tray.lock().unwrap() = Some(tray);

    // Services
    tauri::async_runtime::spawn(core.clone().saver());
    tauri::async_runtime::spawn(server::start(core.clone()));
    tauri::async_runtime::spawn(core.clone().adb_loop());
    let c = core.clone();
    tauri::async_runtime::spawn(async move {
        let (obs_on, discord_on) = {
            let st = c.store.lock().unwrap();
            (st.settings().obs.enabled, st.settings().discord.enabled)
        };
        if obs_on {
            c.obs.connect();
        }
        if discord_on {
            c.discord.connect();
        }
    });
    core.clone().sys_loop();
    core.register_hotkeys();
    Ok(())
}

fn main() {
    // Started by a portable self-update: let the old process exit first (ports, single instance).
    if let Some(pid) = std::env::args().find_map(|a| a.strip_prefix("--wait-pid=").and_then(|p| p.parse().ok())) {
        winsys::wait_process_exit(pid, 15_000);
    }
    let mut builder = tauri::Builder::default();
    // A separate data folder (SBS_USERDATA, used by the tests) is a separate instance.
    if std::env::var_os("SBS_USERDATA").is_none() {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| show_window(app)));
    }
    let app = builder
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(setup)
        .invoke_handler(tauri::generate_handler![
            app_init,
            lib_mutate,
            sound_read,
            import_dialog,
            import_paths,
            import_bytes,
            import_samples,
            settings_update,
            pin_regen,
            qr,
            open_data_dir,
            open_url,
            adb_launch,
            obs_refresh,
            obs_cmd,
            obs_sources,
            deck_down,
            deck_up,
            obs_scene_sound,
            hotkeys_suspend,
            engine_cmd,
            engine_master,
            audio_devices,
            engine_pcm,
            discord_authorize,
            discord_channels,
            win_audio_apps,
            win_start_apps,
            pick_path,
            update_status,
            update_check,
            update_install,
        ])
        .build(tauri::generate_context!())
        .expect("gagal memulai Soundboard Streaming");

    app.run(|app, e| {
        if let RunEvent::Exit = e {
            if let Some(core) = app.try_state::<Arc<Core>>() {
                core.flush();
                core.obs.disconnect();
                core.discord.disconnect();
                // Only stop the adb server we shipped; leave a developer's own adb alone.
                if core.adb.bundled {
                    core.adb.kill_server_blocking();
                }
            }
        }
    });
}
