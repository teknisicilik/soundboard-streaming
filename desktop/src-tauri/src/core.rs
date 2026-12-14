// The hub between the library, the native audio engine (audio.rs), the desktop UI,
// the remote server, OBS and adb. Mirrors what main.js did in the Electron app.

use crate::adb::Adb;
use crate::audio::{self, Engine};
use crate::discord::{Discord, DiscordEvent};
use crate::winsys::{self, Dev};
use crate::hotkeys::parse_accel;
use crate::obs::{Obs, ObsEvent};
use crate::server::{lan_addresses, tagged, Client};
use crate::store::{Change, Sound, Store};
use crate::util::{js_string, num};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};
use tokio::sync::Notify;

pub type Reply = Box<dyn Fn(Value) + Send + Sync>;

pub struct Core {
    pub app: AppHandle,
    pub data_dir: PathBuf,
    pub store: Mutex<Store>,
    pub obs: Arc<Obs>,
    pub discord: Arc<Discord>,
    pub adb: Adb,
    pub audio: Arc<Engine>,
    sys: Mutex<Value>, // speaker / mic state of Windows, for deck lamps
    pub clients: Mutex<HashMap<u64, Client>>,
    pub next_client: AtomicU64,
    /// (port, error) of the remote server
    pub server: Mutex<(u16, String)>,
    playing: Mutex<Value>, // [{id, pos, dur, loop}] as last reported by the audio engine
    held: Mutex<HashMap<String, Vec<String>>>, // deck button -> sounds it started (released on up)
    pad_scene: Mutex<Option<(String, String, Instant)>>, // a pad just switched the scene itself
    last_obs: Mutex<String>,
    pub quitting: AtomicBool,
    save: Notify,
    hotkey_lock: Mutex<()>,
    pub tray: Mutex<Option<tauri::tray::TrayIcon>>,
}

impl Core {
    pub fn new(app: AppHandle, data_dir: PathBuf, store: Store, adb: Adb) -> Arc<Core> {
        let obs = Obs::new(store.settings().obs.clone());
        let discord = Discord::new(store.settings().discord.clone());
        let core = Arc::new(Core {
            app,
            data_dir,
            store: Mutex::new(store),
            obs,
            discord,
            adb,
            audio: Engine::new(),
            sys: Mutex::new(json!({})),
            clients: Mutex::new(HashMap::new()),
            next_client: AtomicU64::new(1),
            server: Mutex::new((0, String::new())),
            playing: Mutex::new(json!([])),
            held: Mutex::new(HashMap::new()),
            pad_scene: Mutex::new(None),
            last_obs: Mutex::new(String::new()),
            quitting: AtomicBool::new(false),
            save: Notify::new(),
            hotkey_lock: Mutex::new(()),
            tray: Mutex::new(None),
        });
        let weak = Arc::downgrade(&core);
        core.obs.set_handler(Box::new(move |e| {
            if let Some(c) = weak.upgrade() {
                c.on_obs_event(e);
            }
        }));
        let weak = Arc::downgrade(&core);
        core.discord.set_handler(Box::new(move |e| {
            if let Some(c) = weak.upgrade() {
                c.on_discord_event(e);
            }
        }));
        let weak = Arc::downgrade(&core);
        core.audio.set_handler(Arc::new(move |e| {
            if let Some(c) = weak.upgrade() {
                c.on_audio_event(e);
            }
        }));
        {
            let st = core.store.lock().unwrap();
            core.audio.set_library(&st.data.sounds, &st.sounds_dir);
            core.audio.configure(st.settings());
        }
        core
    }

    fn on_audio_event(self: &Arc<Self>, e: audio::Event) {
        match e {
            audio::Event::State(items) => self.engine_state(items),
            audio::Event::Started(id) => self.engine_started(&id),
            audio::Event::Analyzed(id, gain, duration) => {
                let me = self.clone();
                // Off the audio thread: saving touches the store and re-sends the library.
                std::thread::spawn(move || {
                    me.with_store(|st| st.patch_sounds(&json!([{ "id": id, "gain": gain, "duration": duration }])));
                });
            }
            audio::Event::NeedDecode(id) => self.emit("engine:decode", json!(id)),
            audio::Event::Status => self.push_status(),
        }
    }

    // ---- plumbing --------------------------------------------------------------
    pub fn emit(&self, event: &str, payload: Value) {
        let _ = self.app.emit(event, payload);
    }

    pub fn toast(&self, msg: &str) {
        self.emit("toast", json!(msg));
    }

    /// Command for the audio engine: {t: play|release|stop|stopAll, id, quick}.
    pub fn engine(&self, cmd: Value) {
        let id = cmd.get("id").and_then(Value::as_str).unwrap_or("");
        match cmd.get("t").and_then(Value::as_str).unwrap_or("") {
            "play" => self.audio.press(id),
            "release" => self.audio.release(id),
            "stop" => self.audio.stop(id, cmd.get("quick").and_then(Value::as_bool).unwrap_or(false)),
            "stopAll" => self.audio.stop_all(),
            _ => {}
        }
    }

    pub fn broadcast(&self, v: &Value) {
        let s = v.to_string();
        for c in self.clients.lock().unwrap().values() {
            let _ = c.tx.send(axum::extract::ws::Message::Text(s.clone().into()));
        }
    }

    pub fn authorized(&self, addr: &SocketAddr, pin: Option<&str>) -> bool {
        addr.ip().is_loopback() || pin.unwrap_or("") == self.store.lock().unwrap().settings().pin
    }

    pub fn server_status(&self) -> Value {
        let (pin, preferred) = {
            let st = self.store.lock().unwrap();
            (st.settings().pin.clone(), st.settings().preferred_host.clone())
        };
        let (port, error) = self.server.lock().unwrap().clone();
        let addrs = lan_addresses();
        let find = |a: &str| addrs.iter().find(|x| x["address"] == a).map(|x| x["address"].as_str().unwrap().to_string());
        let host = (!preferred.is_empty()).then(|| find(&preferred)).flatten().or_else(|| {
            addrs.first().map(|a| a["address"].as_str().unwrap().to_string())
        });
        let host = host.unwrap_or_else(|| "127.0.0.1".into());
        let clients: Vec<Value> = self
            .clients
            .lock()
            .unwrap()
            .values()
            .map(|c| json!({ "name": c.name, "kind": c.kind, "usb": c.usb }))
            .collect();
        json!({
            "port": port, "host": host, "addresses": addrs, "pin": pin,
            "url": format!("http://{host}:{port}/?pin={pin}"), "error": error, "clients": clients,
        })
    }

    pub fn full_status(&self) -> Value {
        json!({
            "server": self.server_status(), "adb": self.adb.status(), "obs": self.obs.status(),
            "discord": self.discord.status(), "audio": self.audio.status(),
        })
    }

    pub fn push_status(&self) {
        let st = self.full_status();
        let s = &st["server"];
        let tip = format!(
            "Soundboard Streaming\n{}:{} · PIN {}\n{} remote terhubung",
            s["host"].as_str().unwrap_or(""),
            s["port"],
            s["pin"].as_str().unwrap_or(""),
            s["clients"].as_array().map(|a| a.len()).unwrap_or(0)
        );
        if let Some(t) = self.tray.lock().unwrap().as_ref() {
            let _ = t.set_tooltip(Some(tip));
        }
        self.emit("status", st);
    }

    /// Messages a remote gets right after a successful hello.
    pub fn welcome_messages(&self) -> Vec<Value> {
        let (lib, deck) = {
            let st = self.store.lock().unwrap();
            (st.remote_library(), st.remote_deck())
        };
        vec![
            tagged("library", lib),
            json!({ "t": "playing", "items": self.playing.lock().unwrap().clone() }),
            tagged("obs", self.obs.snapshot()),
            tagged("deck", deck),
            tagged("sys", self.sys.lock().unwrap().clone()),
            tagged("discord", self.discord.snapshot()),
        ]
    }

    // ---- library -----------------------------------------------------------------
    /// Runs `f` on the store, then pushes whatever changed to the UI, remotes and OBS.
    pub fn with_store<R>(self: &Arc<Self>, f: impl FnOnce(&mut Store) -> R) -> R {
        let (r, changes) = {
            let mut st = self.store.lock().unwrap();
            let r = f(&mut st);
            (r, std::mem::take(&mut st.changes))
        };
        if !changes.is_empty() {
            self.on_changed(&changes);
        }
        r
    }

    fn on_changed(self: &Arc<Self>, changes: &[Change]) {
        self.save.notify_one();
        {
            let st = self.store.lock().unwrap();
            if changes.contains(&Change::Library) {
                self.audio.set_library(&st.data.sounds, &st.sounds_dir);
            }
            if changes.contains(&Change::Settings) {
                self.audio.configure(st.settings());
            }
        }
        if changes.contains(&Change::Settings) {
            self.push_status(); // output errors / duplicate warning
        }
        let (lib, remote_lib, deck, master, obs_cfg, discord_cfg) = {
            let st = self.store.lock().unwrap();
            (
                serde_json::to_value(&st.data).unwrap(),
                st.remote_library(),
                st.remote_deck(),
                st.settings().master_volume,
                st.settings().obs.clone(),
                st.settings().discord.clone(),
            )
        };
        self.emit("lib:changed", lib);
        let mut hotkeys = false;
        if changes.contains(&Change::Deck) {
            self.broadcast(&tagged("deck", deck));
            hotkeys = true;
        }
        if changes.contains(&Change::Library) {
            self.broadcast(&tagged("library", remote_lib));
            hotkeys = true;
        }
        if changes.contains(&Change::Settings) {
            self.broadcast(&json!({ "t": "master", "v": master }));
            self.obs.set_config(obs_cfg);
            self.obs.refresh_snapshot(); // scene sounds live in the settings
            self.discord.set_config(discord_cfg);
        }
        if hotkeys {
            self.register_hotkeys();
        }
    }

    /// Debounced writer for library.json.
    pub async fn saver(self: Arc<Self>) {
        loop {
            self.save.notified().await;
            tokio::time::sleep(Duration::from_millis(150)).await;
            self.flush();
        }
    }

    pub fn flush(&self) {
        if let Err(e) = self.store.lock().unwrap().flush() {
            eprintln!("library.json: {e}");
        }
    }

    pub fn import_upload(self: &Arc<Self>, bytes: &[u8], name: &str, bank: &str) -> Result<Sound, String> {
        let s = self.with_store(|st| st.import_bytes(bytes, name, bank, None))?;
        self.toast(&format!("Sound \"{}\" diterima dari HP", s.name));
        Ok(s)
    }

    pub fn import_paths(self: &Arc<Self>, paths: &[PathBuf], bank: &str) -> Value {
        let mut imported = vec![];
        let mut errors = vec![];
        fn walk(core: &Arc<Core>, p: &Path, bank: &str, imported: &mut Vec<String>, errors: &mut Vec<String>) {
            let Ok(meta) = std::fs::metadata(p) else { return };
            if meta.is_dir() {
                let mut list: Vec<PathBuf> = std::fs::read_dir(p)
                    .map(|rd| rd.filter_map(|e| e.ok()).map(|e| e.path()).collect())
                    .unwrap_or_default();
                list.sort();
                for f in list {
                    walk(core, &f, bank, imported, errors);
                }
                return;
            }
            match core.with_store(|st| st.import_file(p, bank, None)) {
                Ok(s) => imported.push(s.id),
                Err(e) => errors.push(format!("{}: {e}", p.file_name().unwrap_or_default().to_string_lossy())),
            }
        }
        for p in paths {
            walk(self, p, bank, &mut imported, &mut errors);
        }
        json!({ "imported": imported, "errors": errors })
    }

    pub fn import_samples(self: &Arc<Self>, samples: &[(&str, &[u8])]) -> Value {
        if samples.is_empty() {
            return json!({ "imported": [], "errors": ["Folder contoh tidak ditemukan"] });
        }
        let manifest: Value = samples
            .iter()
            .find(|(n, _)| *n == "samples.json")
            .and_then(|(_, b)| serde_json::from_slice(b).ok())
            .unwrap_or(json!({}));
        let groups = match manifest.get("banks") {
            Some(Value::Array(g)) => g.clone(),
            _ => vec![json!({
                "name": "Contoh",
                "files": samples.iter().map(|(n, _)| *n).filter(|n| !n.ends_with(".json") && !n.ends_with(".md")).collect::<Vec<_>>(),
            })],
        };
        let mut imported = vec![];
        let mut errors = vec![];
        for g in &groups {
            let bank = self.with_store(|st| st.add_bank(g.get("name").unwrap_or(&Value::Null)));
            if let Some(c) = g.get("color").filter(|c| crate::util::truthy(Some(c))) {
                self.with_store(|st| st.update_bank(&bank.id, &json!({ "color": c })));
            }
            for entry in g.get("files").and_then(Value::as_array).cloned().unwrap_or_default() {
                let item = if entry.is_string() { json!({ "file": entry }) } else { entry };
                let file = item.get("file").map(js_string).unwrap_or_default();
                let Some((_, bytes)) = samples.iter().find(|(n, _)| *n == file) else {
                    errors.push(format!("{file}: file tidak ada"));
                    continue;
                };
                let name = item.get("name").and_then(Value::as_str);
                match self.with_store(|st| st.import_bytes(bytes, &file, &bank.id, name)) {
                    Ok(s) => {
                        let pick = |k: &str, cur: &str| {
                            item.get(k).and_then(Value::as_str).filter(|v| !v.is_empty()).unwrap_or(cur).to_string()
                        };
                        let patch = json!({
                            "emoji": pick("emoji", ""),
                            "mode": pick("mode", &s.mode),
                            "color": pick("color", &s.color),
                        });
                        self.with_store(|st| st.update_sound(&s.id, &patch));
                        imported.push(s.id);
                    }
                    Err(e) => errors.push(format!("{file}: {e}")),
                }
            }
        }
        json!({ "imported": imported, "errors": errors })
    }

    // ---- hotkeys -----------------------------------------------------------------
    /// (Re)registers every global hotkey. Runs off the main thread: the shortcut
    /// plugin waits for the main thread and would deadlock if called from it.
    pub fn register_hotkeys(self: &Arc<Self>) {
        let me = self.clone();
        tauri::async_runtime::spawn_blocking(move || me.register_hotkeys_now());
    }

    pub fn unregister_hotkeys(self: &Arc<Self>) {
        let me = self.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let _g = me.hotkey_lock.lock().unwrap();
            let _ = me.app.global_shortcut().unregister_all();
        });
    }

    fn register_hotkeys_now(self: &Arc<Self>) {
        let _g = self.hotkey_lock.lock().unwrap();
        enum Hk {
            StopAll,
            Deck(String),
            Sound(String),
        }
        let list: Vec<(String, Hk, String)> = {
            let st = self.store.lock().unwrap();
            let mut l = vec![(st.settings().stop_all_hotkey.clone(), Hk::StopAll, "Stop All".to_string())];
            for p in &st.data.deck.pages {
                for b in &p.buttons {
                    let label = format!("Deck: {}", if b.label.is_empty() { &p.name } else { &b.label });
                    l.push((b.hotkey.clone(), Hk::Deck(b.id.clone()), label));
                }
            }
            for s in &st.data.sounds {
                l.push((s.hotkey.clone(), Hk::Sound(s.id.clone()), s.name.clone()));
            }
            l
        };
        let gs = self.app.global_shortcut();
        let _ = gs.unregister_all();
        let mut failed = vec![];
        for (accel, action, label) in list {
            if accel.is_empty() {
                continue;
            }
            let Some(sc) = parse_accel(&accel) else {
                failed.push(format!("{accel} ({label})"));
                continue;
            };
            let me = self.clone();
            let res = gs.on_shortcut(sc, move |_app, _sc, ev| {
                if ev.state != ShortcutState::Pressed {
                    return;
                }
                match &action {
                    Hk::StopAll => me.engine(json!({ "t": "stopAll" })),
                    Hk::Sound(id) => me.engine(json!({ "t": "play", "id": id, "source": "hotkey" })),
                    Hk::Deck(id) => {
                        let me = me.clone();
                        let id = id.clone();
                        tauri::async_runtime::spawn(async move {
                            me.deck_down(&id).await;
                        });
                    }
                }
            });
            if res.is_err() {
                failed.push(format!("{accel} ({label})"));
            }
        }
        self.emit("hotkeys", json!({ "failed": failed }));
    }

    // ---- remote commands -----------------------------------------------------------
    pub fn on_remote_command(self: &Arc<Self>, msg: Value, reply: Reply) {
        let t = msg.get("t").and_then(Value::as_str).unwrap_or("");
        let id = msg.get("id").and_then(Value::as_str).map(str::to_string);
        match t {
            "deckDown" => {
                let Some(id) = id else { return };
                let me = self.clone();
                tauri::async_runtime::spawn(async move {
                    for e in me.deck_down(&id).await {
                        reply(json!({ "t": "toast", "msg": e, "err": true }));
                    }
                });
            }
            "deckUp" => {
                if let Some(id) = id {
                    self.deck_up(&id);
                }
            }
            "obs" => {
                let Some(a) = msg.get("a").and_then(Value::as_str) else { return };
                if a == "sceneSound" {
                    let scene = msg.get("scene").and_then(Value::as_str).unwrap_or("").to_string();
                    let sid = msg.get("id").and_then(Value::as_str).unwrap_or("").to_string();
                    self.set_scene_sound(&scene, &sid);
                    return;
                }
                let obs = self.obs.clone();
                tauri::async_runtime::spawn(async move {
                    let err = obs.command(&msg).await;
                    if !err.is_empty() {
                        reply(json!({ "t": "toast", "msg": format!("OBS: {err}"), "err": true }));
                    }
                });
            }
            "play" | "release" | "stop" => {
                if let Some(id) = id {
                    if self.store.lock().unwrap().get_sound(&id).is_some() {
                        self.engine(json!({ "t": t, "id": id, "source": "remote" }));
                    }
                }
            }
            "stopAll" => self.engine(json!({ "t": "stopAll" })),
            "master" => {
                if let Some(v) = msg.get("v").and_then(num) {
                    self.with_store(|st| st.update_settings(&json!({ "masterVolume": v })));
                }
            }
            "volume" => {
                if let (Some(id), Some(v)) = (id, msg.get("v").and_then(num)) {
                    self.with_store(|st| {
                        if st.get_sound(&id).is_some() {
                            st.update_sound(&id, &json!({ "volume": v }));
                        }
                    });
                }
            }
            _ => {}
        }
    }

    // ---- OBS scene sounds ------------------------------------------------------------
    // A sound can be attached to an OBS scene (or '*' = any scene): it plays whenever the
    // program scene changes to it, whoever switched (OBS, hotkey, phone, a pad).
    pub fn set_scene_sound(self: &Arc<Self>, scene: &str, id: &str) {
        if scene.is_empty() {
            return;
        }
        self.with_store(|st| {
            let mut map = st.settings().obs.scene_sounds.clone();
            if !id.is_empty() && st.get_sound(id).is_some() {
                map.insert(scene.to_string(), id.to_string());
            } else {
                map.remove(scene);
            }
            st.update_settings(&json!({ "obs": { "sceneSounds": map } }));
        });
    }

    fn on_program_scene(&self, scene: &str) {
        let id = {
            let st = self.store.lock().unwrap();
            let map = &st.settings().obs.scene_sounds;
            let id = map.get(scene).or_else(|| map.get("*")).cloned();
            id.filter(|id| st.get_sound(id).is_some())
        };
        let Some(id) = id else { return };
        // Don't double-trigger when the pad that switched the scene is the scene's own sound.
        if let Some((sc, sid, at)) = self.pad_scene.lock().unwrap().as_ref() {
            if sc == scene && *sid == id && at.elapsed() < Duration::from_secs(3) {
                return;
            }
        }
        self.engine(json!({ "t": "play", "id": id, "source": "obs" }));
    }

    fn on_obs_event(&self, e: ObsEvent) {
        match e {
            ObsEvent::Status => self.push_status(),
            ObsEvent::Live(snap) => {
                let s = snap.to_string();
                {
                    let mut last = self.last_obs.lock().unwrap();
                    if *last == s {
                        return;
                    }
                    *last = s;
                }
                self.broadcast(&tagged("obs", snap.clone()));
                self.emit("obs:live", snap);
            }
            ObsEvent::Program(scene) => self.on_program_scene(&scene),
            ObsEvent::Notice(msg) => {
                let m = format!("OBS: {msg}");
                self.toast(&m);
                self.broadcast(&json!({ "t": "toast", "msg": m }));
            }
        }
    }

    fn on_discord_event(self: &Arc<Self>, e: DiscordEvent) {
        match e {
            DiscordEvent::Status => self.push_status(),
            DiscordEvent::Live(snap) => {
                self.broadcast(&tagged("discord", snap.clone()));
                self.emit("discord:live", snap);
            }
            DiscordEvent::Tokens(access, refresh, expires) => {
                let patch = json!({ "discord": { "accessToken": access, "refreshToken": refresh, "expiresAt": expires } });
                self.with_store(|st| st.update_settings(&patch));
            }
            DiscordEvent::Notice(msg) => self.toast(&msg),
        }
    }

    // ---- Windows audio state ---------------------------------------------------------
    /// Polls the default speaker / mic once a second (they change outside the app too).
    pub fn sys_loop(self: Arc<Self>) {
        std::thread::spawn(move || loop {
            self.refresh_sys();
            std::thread::sleep(Duration::from_millis(1000));
        });
    }

    fn refresh_sys(&self) {
        let snap = winsys::snapshot();
        {
            let mut cur = self.sys.lock().unwrap();
            if *cur == snap {
                return;
            }
            *cur = snap.clone();
        }
        self.broadcast(&tagged("sys", snap.clone()));
        self.emit("sys:live", snap);
    }

    pub fn sys_snapshot(&self) -> Value {
        self.sys.lock().unwrap().clone()
    }

    // ---- audio engine reports ----------------------------------------------------------
    pub fn engine_state(self: &Arc<Self>, items: Value) {
        let items = if items.is_array() { items } else { json!([]) };
        *self.playing.lock().unwrap() = items.clone();
        self.broadcast(&json!({ "t": "playing", "items": items }));
        self.emit("engine:state", items.clone());
        let text = {
            let st = self.store.lock().unwrap();
            let o = &st.settings().obs;
            if !o.enabled || o.now_playing_source.is_empty() {
                return;
            }
            let last = items.as_array().and_then(|a| a.last()).and_then(|x| x.get("id")).and_then(Value::as_str);
            match last.and_then(|id| st.get_sound(id)) {
                Some(s) if !s.emoji.is_empty() => format!("{} {}", s.emoji, s.name),
                Some(s) => s.name.clone(),
                None => String::new(),
            }
        };
        let obs = self.obs.clone();
        tauri::async_runtime::spawn(async move { obs.set_now_playing(text).await });
    }

    pub fn engine_started(self: &Arc<Self>, id: &str) {
        let scene = {
            let st = self.store.lock().unwrap();
            if !st.settings().obs.enabled {
                return;
            }
            match st.get_sound(id) {
                Some(s) if !s.obs_scene.is_empty() => s.obs_scene.clone(),
                _ => return,
            }
        };
        *self.pad_scene.lock().unwrap() = Some((scene.clone(), id.to_string(), Instant::now()));
        let obs = self.obs.clone();
        tauri::async_runtime::spawn(async move { obs.switch_scene(&scene).await });
    }

    // ---- deck ----------------------------------------------------------------------------
    /// Button pressed: runs its actions in order on the PC (sounds through the audio
    /// engine, OBS actions through obs-websocket). Returns the errors.
    pub async fn deck_down(self: &Arc<Self>, id: &str) -> Vec<String> {
        let btn = self.store.lock().unwrap().get_button(id).cloned();
        let Some(btn) = btn else { return vec!["Tombol tidak ada".into()] };
        self.held.lock().unwrap().insert(id.to_string(), vec![]);
        let mut errors = vec![];
        for a in &btn.actions {
            let err = self.run_action(id, a).await;
            if !err.is_empty() {
                errors.push(err);
            }
        }
        errors
    }

    /// Button released: lets go of "hold" sounds started by it.
    pub fn deck_up(&self, id: &str) {
        let sounds = self.held.lock().unwrap().remove(id).unwrap_or_default();
        for sid in sounds {
            self.engine(json!({ "t": "release", "id": sid }));
        }
    }

    async fn run_action(self: &Arc<Self>, button: &str, a: &Value) -> String {
        let ty = a.get("type").and_then(Value::as_str).unwrap_or("");
        let field = |k: &str| a.get(k).and_then(Value::as_str).unwrap_or("").to_string();
        let mode_on = match a.get("mode").and_then(Value::as_str) {
            Some("on") => json!(true),
            Some("off") => json!(false),
            _ => Value::Null, // toggle
        };
        let cmd = match ty {
            "sound" => {
                let id = field("id");
                if self.store.lock().unwrap().get_sound(&id).is_none() {
                    return "Sound sudah dihapus".into();
                }
                self.engine(json!({ "t": "play", "id": id, "source": "deck" }));
                if let Some(list) = self.held.lock().unwrap().get_mut(button) {
                    list.push(id);
                }
                return String::new();
            }
            "stopAll" => {
                self.engine(json!({ "t": "stopAll" }));
                return String::new();
            }
            "delay" => {
                let ms = a.get("ms").and_then(Value::as_f64).unwrap_or(0.0).clamp(0.0, 10000.0);
                tokio::time::sleep(Duration::from_millis(ms as u64)).await;
                return String::new();
            }
            "scene" => json!({ "a": "scene", "name": field("name") }),
            "transition" | "recordPause" | "replaySave" => json!({ "a": ty }),
            "studio" | "stream" | "record" | "replay" | "vcam" => json!({ "a": ty, "on": mode_on }),
            "mute" => json!({ "a": "mute", "name": field("input"), "on": mode_on }),
            "source" => json!({ "a": "itemByName", "scene": field("scene"), "source": field("source"), "on": mode_on }),
            "sysVolume" | "sysMute" | "micMute" | "appVolume" | "appMute" | "media" | "keys" => {
                let a = a.clone();
                let r = tauri::async_runtime::spawn_blocking(move || run_windows(&a)).await;
                let r = r.unwrap_or_else(|e| Err(e.to_string()));
                let me = self.clone();
                tauri::async_runtime::spawn_blocking(move || me.refresh_sys());
                return r.err().map(|e| format!("Windows: {e}")).unwrap_or_default();
            }
            "open" => return self.open_target(&field("target")).err().unwrap_or_default(),
            "discordMute" | "discordDeafen" | "discordVolume" | "discordVoice" | "discordMsg" => {
                let on = mode_on.as_bool();
                let num = |k: &str| a.get(k).and_then(Value::as_f64).unwrap_or(0.0);
                let r = match ty {
                    "discordMute" => self.discord.set_mute(on).await,
                    "discordDeafen" => self.discord.set_deaf(on).await,
                    "discordVolume" => self.discord.set_volume(&field("target"), &field("op"), num("value")).await,
                    "discordVoice" => self.discord.select_voice(&field("channel")).await,
                    _ => self.discord.webhook(&field("text")).await,
                };
                return r.err().map(|e| format!("Discord: {e}")).unwrap_or_default();
            }
            _ => return String::new(), // 'page' is client side
        };
        let e = self.obs.command(&cmd).await;
        if e.is_empty() {
            e
        } else {
            format!("OBS: {e}")
        }
    }

    /// Opens a program, file, folder or URL.
    pub fn open_target(&self, target: &str) -> Result<(), String> {
        use tauri_plugin_opener::OpenerExt;
        let t = target.trim();
        if t.is_empty() {
            return Err("Buka: target belum diisi".into());
        }
        let r = if t.starts_with("http://") || t.starts_with("https://") || t.contains("://") {
            self.app.opener().open_url(t, None::<&str>)
        } else {
            self.app.opener().open_path(t, None::<&str>)
        };
        r.map_err(|e| format!("Gagal membuka {t}: {e}"))
    }

    // ---- adb ------------------------------------------------------------------------------
    pub async fn adb_loop(self: Arc<Self>) {
        let mut n: u64 = 0;
        loop {
            n += 1;
            let port = self.store.lock().unwrap().settings().port;
            if self.adb.tick(port, n).await {
                self.push_status();
            }
            tokio::time::sleep(Duration::from_millis(2500)).await;
        }
    }
}

/// Windows deck actions (blocking: Core Audio / SendInput).
fn run_windows(a: &Value) -> Result<(), String> {
    let ty = a.get("type").and_then(Value::as_str).unwrap_or("");
    let f = |k: &str| a.get(k).and_then(Value::as_str).unwrap_or("").to_string();
    let value = a.get("value").and_then(Value::as_f64).unwrap_or(0.0);
    let on = match a.get("mode").and_then(Value::as_str) {
        Some("on") => Some(true),
        Some("off") => Some(false),
        _ => None,
    };
    match ty {
        "sysVolume" => winsys::change_volume(Dev::Speaker, &f("op"), value).map(|_| ()),
        "sysMute" => winsys::set_mute(Dev::Speaker, on).map(|_| ()),
        "micMute" => winsys::set_mute(Dev::Mic, on).map(|_| ()),
        "appVolume" => winsys::app_volume(&f("app"), &f("op"), value).map(|_| ()),
        "appMute" => winsys::app_mute(&f("app"), on).map(|_| ()),
        "media" => winsys::media_key(&f("key")),
        "keys" => winsys::send_keys(&f("keys")),
        _ => Ok(()),
    }
}
