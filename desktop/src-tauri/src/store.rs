// Library persistence: banks, sounds, deck and settings live in library.json in
// the data folder; audio files are copied into <data>/sounds so the library keeps
// working even if the originals are moved or deleted. The file format is the one
// the Electron version wrote, so existing libraries load unchanged.

use crate::util::*;
use serde::Serialize;
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

pub const AUDIO_EXT: &[&str] = &[".mp3", ".wav", ".ogg", ".oga", ".flac", ".m4a", ".aac", ".webm", ".opus", ".mp4"];
const MODES: &[&str] = &["overlap", "restart", "toggle", "loop", "hold"];
pub const DECK_ACTIONS: &[&str] = &[
    "sound", "stopAll", "scene", "transition", "studio", "stream", "record", "recordPause", "replay", "replaySave",
    "vcam", "mute", "source", "delay", "page",
    // Windows
    "sysVolume", "sysMute", "micMute", "appVolume", "appMute", "media", "keys", "open",
    // Discord
    "discordMute", "discordDeafen", "discordVolume", "discordVoice", "discordMsg",
];
/// Actions with a toggle / on / off mode.
const MODE_ACTIONS: &[&str] = &[
    "studio", "stream", "record", "replay", "vcam", "mute", "source", "sysMute", "micMute", "appMute", "discordMute",
    "discordDeafen",
];
const VOLUME_OPS: &[&str] = &["set", "up", "down"];
const MEDIA_KEYS: &[&str] = &["playPause", "next", "prev", "stop"];
const TOGGLE_MODES: &[&str] = &["toggle", "on", "off"];
const PALETTE: &[&str] = &["#ef4444", "#f97316", "#eab308", "#22c55e", "#14b8a6", "#3b82f6", "#8b5cf6", "#ec4899", "#64748b"];

#[derive(Clone, Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct OutputCfg {
    pub enabled: bool,
    pub device_id: String,
    pub volume: f64,
}

#[derive(Clone, Serialize, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct ObsCfg {
    pub enabled: bool,
    pub url: String,
    pub password: String,
    pub now_playing_source: String,
    pub scene_sounds: BTreeMap<String, String>,
}

#[derive(Clone, Serialize, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct DiscordCfg {
    pub enabled: bool,
    pub client_id: String,
    pub client_secret: String,
    pub webhook: String,
    pub access_token: String,
    pub refresh_token: String,
    /// ms since epoch
    pub expires_at: u64,
}

#[derive(Clone, Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    pub pin: String,
    pub port: u16,
    pub discovery_port: u16,
    pub preferred_host: String,
    pub master_volume: f64,
    pub monitor: OutputCfg,
    pub stream: OutputCfg,
    pub normalize: bool,
    pub mic: OutputCfg,
    pub stop_all_hotkey: String,
    pub obs: ObsCfg,
    pub discord: DiscordCfg,
    pub close_to_tray: bool,
    /// Look for app updates on GitHub at start and every 6 hours.
    pub check_updates: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            pin: new_pin(),
            port: 4460,
            discovery_port: 4461,
            preferred_host: String::new(),
            master_volume: 1.0,
            monitor: OutputCfg { enabled: true, device_id: "default".into(), volume: 1.0 },
            stream: OutputCfg { enabled: false, device_id: String::new(), volume: 1.0 },
            normalize: true,
            mic: OutputCfg { enabled: false, device_id: "default".into(), volume: 1.0 },
            stop_all_hotkey: "Ctrl+Alt+End".into(),
            obs: ObsCfg {
                enabled: false,
                url: "ws://127.0.0.1:4455".into(),
                password: String::new(),
                now_playing_source: String::new(),
                scene_sounds: BTreeMap::new(),
            },
            discord: DiscordCfg::default(),
            close_to_tray: true,
            check_updates: true,
        }
    }
}

#[derive(Clone, Serialize, Debug)]
pub struct Bank {
    pub id: String,
    pub name: String,
    pub color: String,
}

#[derive(Clone, Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Sound {
    pub id: String,
    pub file: String,
    pub bank_id: String,
    pub name: String,
    pub emoji: String,
    pub color: String,
    pub volume: f64,
    pub mode: String,
    pub trim_start: f64,
    pub trim_end: f64,
    pub fade_in: f64,
    pub fade_out: f64,
    pub hotkey: String,
    pub obs_scene: String,
    pub gain: Option<f64>,
    pub duration: f64,
}

#[derive(Clone, Serialize, Debug)]
pub struct Button {
    pub id: String,
    pub label: String,
    pub emoji: String,
    pub color: String,
    pub hotkey: String,
    /// Cleaned action objects ({type, ...fields of that type}).
    pub actions: Vec<Value>,
}

#[derive(Clone, Serialize, Debug)]
pub struct Page {
    pub id: String,
    pub name: String,
    pub cols: f64,
    pub buttons: Vec<Button>,
}

#[derive(Clone, Serialize, Debug, Default)]
pub struct Deck {
    pub pages: Vec<Page>,
}

#[derive(Clone, Serialize, Debug)]
pub struct Library {
    pub version: u32,
    pub settings: Settings,
    pub banks: Vec<Bank>,
    pub sounds: Vec<Sound>,
    pub deck: Deck,
}

/// What part of the library changed: decides what gets pushed to UI and remotes.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Change {
    Library,
    Deck,
    Settings,
}

pub struct Store {

    pub sounds_dir: PathBuf,
    file: PathBuf,
    pub data: Library,
    pub changes: Vec<Change>,
}

// ---- lenient readers (mirror the JS `{...defaults, ...saved}` merges) --------

fn get_bool(o: &Value, k: &str, d: bool) -> bool {
    o.get(k).and_then(Value::as_bool).unwrap_or(d)
}
fn get_string(o: &Value, k: &str, d: &str) -> String {
    o.get(k).and_then(Value::as_str).map(str::to_string).unwrap_or_else(|| d.to_string())
}
fn get_f64(o: &Value, k: &str, d: f64) -> f64 {
    o.get(k).and_then(Value::as_f64).unwrap_or(d)
}
fn get_port(o: &Value, k: &str, d: u16) -> u16 {
    o.get(k).and_then(num).filter(|n| *n >= 1.0 && *n <= 65535.0).map(|n| n as u16).unwrap_or(d)
}

fn output_from(v: Option<&Value>, d: &OutputCfg) -> OutputCfg {
    let o = v.cloned().unwrap_or(Value::Null);
    OutputCfg {
        enabled: get_bool(&o, "enabled", d.enabled),
        device_id: get_string(&o, "deviceId", &d.device_id),
        volume: get_f64(&o, "volume", d.volume),
    }
}

fn obs_from(v: Option<&Value>, d: &ObsCfg) -> ObsCfg {
    let o = v.cloned().unwrap_or(Value::Null);
    let scene_sounds = match o.get("sceneSounds") {
        Some(Value::Object(m)) => m
            .iter()
            .filter_map(|(k, v)| v.as_str().map(|s| (k.clone(), s.to_string())))
            .collect(),
        _ => d.scene_sounds.clone(),
    };
    ObsCfg {
        enabled: get_bool(&o, "enabled", d.enabled),
        url: get_string(&o, "url", &d.url),
        password: get_string(&o, "password", &d.password),
        now_playing_source: get_string(&o, "nowPlayingSource", &d.now_playing_source),
        scene_sounds,
    }
}

fn discord_from(v: Option<&Value>, d: &DiscordCfg) -> DiscordCfg {
    let o = v.cloned().unwrap_or(Value::Null);
    DiscordCfg {
        enabled: get_bool(&o, "enabled", d.enabled),
        client_id: get_string(&o, "clientId", &d.client_id),
        client_secret: get_string(&o, "clientSecret", &d.client_secret),
        webhook: get_string(&o, "webhook", &d.webhook),
        access_token: get_string(&o, "accessToken", &d.access_token),
        refresh_token: get_string(&o, "refreshToken", &d.refresh_token),
        expires_at: o.get("expiresAt").and_then(Value::as_f64).map(|x| x.max(0.0) as u64).unwrap_or(d.expires_at),
    }
}

/// Reads settings from JSON, falling back to `d` for missing or mistyped fields.
fn settings_from(v: &Value, d: &Settings) -> Settings {
    let pin = v
        .get("pin")
        .and_then(Value::as_str)
        .filter(|p| p.len() == 6 && p.chars().all(|c| c.is_ascii_digit()))
        .map(str::to_string)
        .unwrap_or_else(|| if d.pin.len() == 6 { d.pin.clone() } else { new_pin() });
    Settings {
        pin,
        port: get_port(v, "port", d.port),
        discovery_port: get_port(v, "discoveryPort", d.discovery_port),
        preferred_host: get_string(v, "preferredHost", &d.preferred_host),
        master_volume: v.get("masterVolume").and_then(num).unwrap_or(d.master_volume),
        monitor: output_from(v.get("monitor"), &d.monitor),
        stream: output_from(v.get("stream"), &d.stream),
        normalize: get_bool(v, "normalize", d.normalize),
        mic: output_from(v.get("mic"), &d.mic),
        stop_all_hotkey: get_string(v, "stopAllHotkey", &d.stop_all_hotkey),
        obs: obs_from(v.get("obs"), &d.obs),
        discord: discord_from(v.get("discord"), &d.discord),
        close_to_tray: get_bool(v, "closeToTray", d.close_to_tray),
        check_updates: get_bool(v, "checkUpdates", d.check_updates),
    }
}

fn sound_from(v: &Value, bank_id: String) -> Sound {
    Sound {
        id: get_string(v, "id", ""),
        file: get_string(v, "file", ""),
        bank_id,
        name: get_string(v, "name", "Sound"),
        emoji: get_string(v, "emoji", ""),
        color: get_string(v, "color", "#3b82f6"),
        volume: get_f64(v, "volume", 1.0),
        mode: v
            .get("mode")
            .and_then(Value::as_str)
            .filter(|m| MODES.contains(m))
            .unwrap_or("restart")
            .to_string(),
        trim_start: get_f64(v, "trimStart", 0.0),
        trim_end: get_f64(v, "trimEnd", 0.0),
        fade_in: get_f64(v, "fadeIn", 0.0),
        fade_out: get_f64(v, "fadeOut", 0.0),
        hotkey: get_string(v, "hotkey", ""),
        obs_scene: get_string(v, "obsScene", ""),
        gain: v.get("gain").and_then(Value::as_f64),
        duration: get_f64(v, "duration", 0.0),
    }
}

pub fn clean_action(a: &Value) -> Option<Value> {
    let ty = a.get("type").and_then(Value::as_str)?;
    if !DECK_ACTIONS.contains(&ty) {
        return None;
    }
    let mut out = Map::new();
    out.insert("type".into(), json!(ty));
    let s = |k: &str, n: usize| json!(str_or_empty(a.get(k), n));
    match ty {
        "sound" => {
            out.insert("id".into(), s("id", 40));
        }
        "scene" => {
            out.insert("name".into(), s("name", 120));
        }
        "mute" => {
            out.insert("input".into(), s("input", 120));
        }
        "source" => {
            out.insert("scene".into(), s("scene", 120));
            out.insert("source".into(), s("source", 120));
        }
        "delay" => {
            out.insert("ms".into(), json!(clamp_opt(a.get("ms"), 0.0, 10000.0, 500.0)));
        }
        "page" => {
            out.insert("page".into(), s("page", 40));
        }
        "sysVolume" | "appVolume" | "discordVolume" => {
            let op = a.get("op").and_then(Value::as_str).filter(|o| VOLUME_OPS.contains(o)).unwrap_or("set");
            out.insert("op".into(), json!(op));
            let max = if ty == "discordVolume" { 200.0 } else { 100.0 };
            let fallback = if op == "set" { 50.0 } else { 10.0 };
            out.insert("value".into(), json!(clamp_opt(a.get("value"), 0.0, max, fallback)));
            if ty == "appVolume" {
                out.insert("app".into(), s("app", 120));
            }
            if ty == "discordVolume" {
                let t = if a.get("target").and_then(Value::as_str) == Some("output") { "output" } else { "input" };
                out.insert("target".into(), json!(t));
            }
        }
        "appMute" => {
            out.insert("app".into(), s("app", 120));
        }
        "media" => {
            let k = a.get("key").and_then(Value::as_str).filter(|k| MEDIA_KEYS.contains(k)).unwrap_or("playPause");
            out.insert("key".into(), json!(k));
        }
        "keys" => {
            out.insert("keys".into(), s("keys", 60));
        }
        "open" => {
            out.insert("target".into(), s("target", 500));
            out.insert("name".into(), s("name", 120));
        }
        "discordVoice" => {
            out.insert("channel".into(), s("channel", 40));
            out.insert("name".into(), s("name", 120));
        }
        "discordMsg" => {
            out.insert("text".into(), s("text", 2000));
        }
        _ => {}
    }
    if MODE_ACTIONS.contains(&ty) {
        let m = a.get("mode").and_then(Value::as_str).filter(|m| TOGGLE_MODES.contains(m)).unwrap_or("toggle");
        out.insert("mode".into(), json!(m));
    }
    Some(Value::Object(out))
}

/// `_cleanButton` (missing `actions` = empty; `delay.ms` null → 0 like JS Number(null)).
pub fn clean_button(b: &Value) -> Button {
    let actions = match b.get("actions") {
        Some(Value::Array(list)) => list.iter().filter_map(clean_action).take(20).collect(),
        _ => vec![],
    };
    Button {
        id: js_string(b.get("id").unwrap_or(&Value::Null)),
        label: str_or(b.get("label"), "", 40),
        emoji: str_or(b.get("emoji"), "", 8),
        color: str_or(b.get("color"), "#334155", 16),
        hotkey: str_or(b.get("hotkey"), "", 60),
        actions,
    }
}

fn clean_page(p: &Value) -> Page {
    let buttons = match p.get("buttons") {
        Some(Value::Array(list)) => list.iter().filter(|b| truthy(b.get("id"))).map(clean_button).collect(),
        _ => vec![],
    };
    Page {
        id: js_string(p.get("id").unwrap_or(&Value::Null)),
        name: str_or(p.get("name"), "Halaman", 40),
        cols: clamp_opt(p.get("cols"), 2.0, 10.0, 4.0),
        buttons,
    }
}

fn effective_duration(s: &Sound) -> f64 {
    let end = if s.trim_end > 0.0 {
        s.trim_end.min(if s.duration > 0.0 { s.duration } else { s.trim_end })
    } else {
        s.duration
    };
    (end - s.trim_start).max(0.0)
}

fn prettify_name(name: &str) -> String {
    let s = name.replace('_', " ");
    let s = s.split_whitespace().collect::<Vec<_>>().join(" ");
    let s = trunc(&s, 60);
    if s.is_empty() {
        "Sound".into()
    } else {
        s
    }
}

/// Library from a parsed library.json (or a fresh one for `None`).
pub fn library_from(raw: Option<&Value>) -> Library {
    let defaults = Settings::default();
    let raw = raw.filter(|v| v.is_object());
    let empty = json!({});
    let v = raw.unwrap_or(&empty);
    let settings = settings_from(v.get("settings").unwrap_or(&Value::Null), &defaults);
    let mut banks: Vec<Bank> = match v.get("banks") {
        Some(Value::Array(list)) => list
            .iter()
            .filter(|b| b.get("id").and_then(Value::as_str).is_some())
            .map(|b| Bank {
                id: get_string(b, "id", ""),
                name: get_string(b, "name", "Bank"),
                color: get_string(b, "color", "#3b82f6"),
            })
            .collect(),
        _ => vec![],
    };
    if banks.is_empty() {
        banks.push(Bank { id: new_id(), name: "Utama".into(), color: "#3b82f6".into() });
    }
    let mut pages: Vec<Page> = match v.get("deck").and_then(|d| d.get("pages")) {
        Some(Value::Array(list)) => list.iter().filter(|p| truthy(p.get("id"))).map(clean_page).collect(),
        _ => vec![],
    };
    if pages.is_empty() {
        pages.push(clean_page(&json!({ "id": new_id(), "name": "Utama" })));
    }
    let sounds = match v.get("sounds") {
        Some(Value::Array(list)) => list
            .iter()
            .filter(|s| truthy(s.get("id")) && truthy(s.get("file")))
            .map(|s| {
                let bid = s.get("bankId").and_then(Value::as_str).unwrap_or("");
                let bank_id = if banks.iter().any(|b| b.id == bid) { bid.to_string() } else { banks[0].id.clone() };
                sound_from(s, bank_id)
            })
            .collect(),
        _ => vec![],
    };
    Library { version: 1, settings, banks, sounds, deck: Deck { pages } }
}

impl Store {
    pub fn open(dir: &Path) -> std::io::Result<Store> {
        let sounds_dir = dir.join("sounds");
        fs::create_dir_all(&sounds_dir)?;
        let file = dir.join("library.json");
        let raw = match fs::read_to_string(&file) {
            Ok(text) => match serde_json::from_str::<Value>(text.trim_start_matches('\u{feff}')) {
                Ok(v) => Some(v),
                Err(_) => {
                    // Keep the unreadable file instead of overwriting the user's library.
                    let bak = dir.join(format!("library.rusak-{}.json", now_ms()));
                    let _ = fs::copy(&file, bak);
                    None
                }
            },
            Err(_) => None,
        };
        let existed = file.exists();
        let store = Store { sounds_dir, file, data: library_from(raw.as_ref()), changes: vec![] };
        if !existed || raw.is_none() {
            store.flush()?;
        }
        Ok(store)
    }

    pub fn flush(&self) -> std::io::Result<()> {
        let tmp = self.file.with_extension("json.tmp");
        fs::write(&tmp, serde_json::to_string_pretty(&self.data).unwrap_or_default())?;
        fs::rename(&tmp, &self.file)
    }

    fn changed(&mut self, what: Change) {
        self.changes.push(what);
    }

    pub fn settings(&self) -> &Settings {
        &self.data.settings
    }

    pub fn sound_path(&self, s: &Sound) -> PathBuf {
        self.sounds_dir.join(&s.file)
    }

    pub fn get_sound(&self, id: &str) -> Option<&Sound> {
        self.data.sounds.iter().find(|s| s.id == id)
    }

    fn sound_mut(&mut self, id: &str) -> Option<&mut Sound> {
        self.data.sounds.iter_mut().find(|s| s.id == id)
    }

    // ---- banks ---------------------------------------------------------------
    pub fn add_bank(&mut self, name: &Value) -> Bank {
        let color = PALETTE[self.data.banks.len() % PALETTE.len()].to_string();
        let bank = Bank { id: new_id(), name: str_or(Some(name), "Bank baru", 40), color };
        self.data.banks.push(bank.clone());
        self.changed(Change::Library);
        bank
    }

    pub fn update_bank(&mut self, id: &str, patch: &Value) -> Option<Bank> {
        let bank = self.data.banks.iter_mut().find(|b| b.id == id)?;
        if let Some(n) = patch.get("name").filter(|v| !v.is_null()) {
            let n = trunc(&js_string(n), 40);
            if !n.is_empty() {
                bank.name = n;
            }
        }
        if let Some(c) = patch.get("color").filter(|v| !v.is_null()) {
            bank.color = js_string(c);
        }
        let out = bank.clone();
        self.changed(Change::Library);
        Some(out)
    }

    pub fn move_bank(&mut self, id: &str, to: &Value) {
        let Some(i) = self.data.banks.iter().position(|b| b.id == id) else { return };
        let bank = self.data.banks.remove(i);
        let len = self.data.banks.len();
        let at = clamp(to, 0.0, len as f64, len as f64) as usize;
        self.data.banks.insert(at.min(len), bank);
        self.changed(Change::Library);
    }

    pub fn delete_bank(&mut self, id: &str) -> bool {
        if self.data.banks.len() <= 1 {
            return false;
        }
        let removed: Vec<Sound> = self.data.sounds.iter().filter(|s| s.bank_id == id).cloned().collect();
        self.data.banks.retain(|b| b.id != id);
        self.data.sounds.retain(|s| s.bank_id != id);
        for s in &removed {
            let _ = fs::remove_file(self.sound_path(s));
        }
        self.changed(Change::Library);
        true
    }

    // ---- sounds --------------------------------------------------------------
    fn check_ext(file_name: &str) -> Result<String, String> {
        let (_, ext) = split_ext(file_name);
        if AUDIO_EXT.contains(&ext.as_str()) {
            Ok(ext)
        } else {
            Err(format!("Format tidak didukung: {}", if ext.is_empty() { "(tanpa ekstensi)" } else { &ext }))
        }
    }

    pub fn import_file(&mut self, src: &Path, bank_id: &str, name: Option<&str>) -> Result<Sound, String> {
        let src_name = src.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
        let ext = Self::check_ext(&src_name)?;
        let id = new_id();
        let file = format!("{id}{ext}");
        fs::copy(src, self.sounds_dir.join(&file)).map_err(|e| e.to_string())?;
        let stem = split_ext(&src_name).0.to_string();
        Ok(self.add_sound(id, file, bank_id, name.unwrap_or(&stem)))
    }

    pub fn import_bytes(&mut self, bytes: &[u8], file_name: &str, bank_id: &str, name: Option<&str>) -> Result<Sound, String> {
        let ext = Self::check_ext(file_name)?;
        let id = new_id();
        let file = format!("{id}{ext}");
        fs::write(self.sounds_dir.join(&file), bytes).map_err(|e| e.to_string())?;
        let stem = split_ext(file_name).0.to_string();
        Ok(self.add_sound(id, file, bank_id, name.unwrap_or(&stem)))
    }

    fn add_sound(&mut self, id: String, file: String, bank_id: &str, name: &str) -> Sound {
        let bank = self.data.banks.iter().find(|b| b.id == bank_id).unwrap_or(&self.data.banks[0]).id.clone();
        let count = self.data.sounds.iter().filter(|s| s.bank_id == bank).count();
        let mut s = sound_from(&json!({}), bank);
        s.id = id;
        s.file = file;
        s.name = prettify_name(name);
        s.color = PALETTE[count % PALETTE.len()].to_string();
        self.data.sounds.push(s.clone());
        self.changed(Change::Library);
        s
    }

    pub fn update_sound(&mut self, id: &str, patch: &Value) -> Option<Sound> {
        let bank_ok = patch
            .get("bankId")
            .and_then(Value::as_str)
            .filter(|b| self.data.banks.iter().any(|x| x.id == *b))
            .map(str::to_string);
        let s = self.sound_mut(id)?;
        let has = |k: &str| patch.get(k).filter(|v| !v.is_null());
        if let Some(v) = has("name") {
            let n = trunc(&js_string(v), 60);
            if !n.is_empty() {
                s.name = n;
            }
        }
        if let Some(v) = has("emoji") {
            s.emoji = trunc(&js_string(v), 8);
        }
        if let Some(v) = has("color") {
            s.color = trunc(&js_string(v), 16);
        }
        if let Some(v) = has("volume") {
            s.volume = clamp(v, 0.0, 2.0, s.volume);
        }
        if let Some(m) = has("mode").and_then(Value::as_str).filter(|m| MODES.contains(m)) {
            s.mode = m.to_string();
        }
        if let Some(v) = has("trimStart") {
            s.trim_start = clamp(v, 0.0, 36000.0, 0.0);
        }
        if let Some(v) = has("trimEnd") {
            s.trim_end = clamp(v, 0.0, 36000.0, 0.0);
        }
        if let Some(v) = has("fadeIn") {
            s.fade_in = clamp(v, 0.0, 30.0, 0.0);
        }
        if let Some(v) = has("fadeOut") {
            s.fade_out = clamp(v, 0.0, 30.0, 0.0);
        }
        if let Some(v) = has("hotkey") {
            s.hotkey = trunc(&js_string(v), 60);
        }
        if let Some(v) = has("obsScene") {
            s.obs_scene = trunc(&js_string(v), 120);
        }
        if let Some(v) = patch.get("gain") {
            s.gain = if v.is_null() { None } else { Some(clamp(v, 0.05, 8.0, 1.0)) };
        }
        if let Some(v) = has("duration") {
            s.duration = clamp(v, 0.0, 360000.0, 0.0);
        }
        let mut moved = false;
        if let Some(b) = bank_ok {
            if b != s.bank_id {
                s.bank_id = b;
                moved = true;
            }
        }
        let out = s.clone();
        if moved {
            // move to the end of the new bank
            let i = self.data.sounds.iter().position(|x| x.id == id).unwrap();
            let s = self.data.sounds.remove(i);
            self.data.sounds.push(s);
        }
        self.changed(Change::Library);
        Some(out)
    }

    /// Silent metadata updates (loudness/duration found by the audio engine), one save for many.
    pub fn patch_sounds(&mut self, patches: &Value) {
        let mut any = false;
        for p in patches.as_array().map(|a| a.as_slice()).unwrap_or(&[]) {
            let Some(id) = p.get("id").and_then(Value::as_str) else { continue };
            let Some(s) = self.sound_mut(id) else { continue };
            if let Some(g) = p.get("gain").filter(|v| !v.is_null()) {
                s.gain = Some(clamp(g, 0.05, 8.0, 1.0));
            }
            if let Some(d) = p.get("duration").filter(|v| !v.is_null()) {
                s.duration = clamp(d, 0.0, 360000.0, 0.0);
            }
            any = true;
        }
        if any {
            self.changed(Change::Library);
        }
    }

    /// Reorder: place sound `id` before `before` (or at the end when None).
    pub fn move_sound(&mut self, id: &str, before: Option<&str>) {
        if Some(id) == before {
            return;
        }
        let Some(i) = self.data.sounds.iter().position(|s| s.id == id) else { return };
        let mut s = self.data.sounds.remove(i);
        match before.and_then(|b| self.data.sounds.iter().position(|x| x.id == b)) {
            Some(t) => {
                s.bank_id = self.data.sounds[t].bank_id.clone();
                self.data.sounds.insert(t, s);
            }
            None => self.data.sounds.push(s),
        }
        self.changed(Change::Library);
    }

    pub fn delete_sound(&mut self, id: &str) {
        let Some(i) = self.data.sounds.iter().position(|s| s.id == id) else { return };
        let s = self.data.sounds.remove(i);
        let _ = fs::remove_file(self.sound_path(&s));
        self.changed(Change::Library);
    }

    // ---- deck ----------------------------------------------------------------
    pub fn get_button(&self, id: &str) -> Option<&Button> {
        self.data.deck.pages.iter().flat_map(|p| p.buttons.iter()).find(|b| b.id == id)
    }

    fn page_mut(&mut self, id: &str) -> Option<&mut Page> {
        self.data.deck.pages.iter_mut().find(|p| p.id == id)
    }

    pub fn add_page(&mut self, name: &Value) -> Page {
        let n = self.data.deck.pages.len() + 1;
        let fallback = format!("Halaman {n}");
        let name = if truthy(Some(name)) { name.clone() } else { json!(fallback) };
        let page = clean_page(&json!({ "id": new_id(), "name": name }));
        self.data.deck.pages.push(page.clone());
        self.changed(Change::Deck);
        page
    }

    pub fn update_page(&mut self, id: &str, patch: &Value) -> Option<Page> {
        let p = self.page_mut(id)?;
        if let Some(v) = patch.get("name").filter(|v| !v.is_null()) {
            let n = trunc(&js_string(v), 40);
            if !n.is_empty() {
                p.name = n;
            }
        }
        if let Some(v) = patch.get("cols").filter(|v| !v.is_null()) {
            p.cols = clamp(v, 2.0, 10.0, p.cols);
        }
        let out = p.clone();
        self.changed(Change::Deck);
        Some(out)
    }

    pub fn move_page(&mut self, id: &str, to: &Value) {
        let pages = &mut self.data.deck.pages;
        let Some(i) = pages.iter().position(|p| p.id == id) else { return };
        let page = pages.remove(i);
        let len = pages.len();
        let at = clamp(to, 0.0, len as f64, len as f64) as usize;
        pages.insert(at.min(len), page);
        self.changed(Change::Deck);
    }

    pub fn delete_page(&mut self, id: &str) -> bool {
        if self.data.deck.pages.len() <= 1 {
            return false;
        }
        self.data.deck.pages.retain(|p| p.id != id);
        self.changed(Change::Deck);
        true
    }

    /// Adds one button, or several when given an array.
    pub fn add_button(&mut self, page_id: &str, btn: &Value) -> Value {
        let input: Vec<Value> = match btn {
            Value::Array(a) => a.clone(),
            Value::Object(_) => vec![btn.clone()],
            _ => vec![json!({})],
        };
        let list: Vec<Button> = input
            .iter()
            .map(|b| {
                let mut b = if b.is_object() { b.clone() } else { json!({}) };
                b["id"] = json!(new_id());
                clean_button(&b)
            })
            .collect();
        let idx = self.data.deck.pages.iter().position(|p| p.id == page_id).unwrap_or(0);
        self.data.deck.pages[idx].buttons.extend(list.iter().cloned());
        self.changed(Change::Deck);
        if btn.is_array() {
            json!(list)
        } else {
            json!(list[0])
        }
    }

    fn button_location(&self, id: &str) -> Option<(usize, usize)> {
        for (pi, p) in self.data.deck.pages.iter().enumerate() {
            if let Some(bi) = p.buttons.iter().position(|b| b.id == id) {
                return Some((pi, bi));
            }
        }
        None
    }

    pub fn update_button(&mut self, id: &str, patch: &Value) -> Option<Button> {
        let (pi, bi) = self.button_location(id)?;
        let mut merged = serde_json::to_value(&self.data.deck.pages[pi].buttons[bi]).unwrap();
        if let (Some(m), Some(p)) = (merged.as_object_mut(), patch.as_object()) {
            for (k, v) in p {
                m.insert(k.clone(), v.clone());
            }
            m.insert("id".into(), json!(id));
        }
        let next = clean_button(&merged);
        self.data.deck.pages[pi].buttons[bi] = next.clone();
        if let Some(to) = patch.get("pageId").and_then(Value::as_str).filter(|s| !s.is_empty()) {
            if let Some(ti) = self.data.deck.pages.iter().position(|p| p.id == to) {
                if ti != pi {
                    let b = self.data.deck.pages[pi].buttons.remove(bi);
                    self.data.deck.pages[ti].buttons.push(b);
                }
            }
        }
        self.changed(Change::Deck);
        Some(next)
    }

    pub fn duplicate_button(&mut self, id: &str) -> Option<Button> {
        let (pi, bi) = self.button_location(id)?;
        let mut copy = self.data.deck.pages[pi].buttons[bi].clone();
        copy.id = new_id();
        copy.hotkey = String::new();
        self.data.deck.pages[pi].buttons.insert(bi + 1, copy.clone());
        self.changed(Change::Deck);
        Some(copy)
    }

    /// Place button `id` before `before`, or at the end of `page_id` when None.
    pub fn move_button(&mut self, id: &str, before: Option<&str>, page_id: Option<&str>) {
        if Some(id) == before {
            return;
        }
        let Some((pi, bi)) = self.button_location(id) else { return };
        let b = self.data.deck.pages[pi].buttons.remove(bi);
        let target = before.and_then(|bf| self.button_location(bf));
        match target {
            Some((tp, tb)) => self.data.deck.pages[tp].buttons.insert(tb, b),
            None => {
                let idx = page_id.and_then(|p| self.data.deck.pages.iter().position(|x| x.id == p)).unwrap_or(0);
                self.data.deck.pages[idx].buttons.push(b);
            }
        }
        self.changed(Change::Deck);
    }

    pub fn delete_button(&mut self, id: &str) {
        for p in &mut self.data.deck.pages {
            p.buttons.retain(|b| b.id != id);
        }
        self.changed(Change::Deck);
    }

    pub fn remote_deck(&self) -> Value {
        json!({ "pages": self.data.deck.pages })
    }

    // ---- settings ------------------------------------------------------------
    /// Shallow merge like the JS version: nested objects merge one level deep,
    /// unknown keys are ignored.
    pub fn update_settings(&mut self, patch: &Value) -> Settings {
        let prev = self.data.settings.clone();
        let mut st = serde_json::to_value(&prev).unwrap();
        if let (Some(m), Some(p)) = (st.as_object_mut(), patch.as_object()) {
            for (k, v) in p {
                let Some(cur) = m.get_mut(k) else { continue };
                match (cur.as_object_mut(), v.as_object()) {
                    (Some(c), Some(vo)) => {
                        for (kk, vv) in vo {
                            c.insert(kk.clone(), vv.clone());
                        }
                    }
                    _ => *cur = v.clone(),
                }
            }
        }
        let mut next = settings_from(&st, &prev);
        next.master_volume = clamp(&json!(next.master_volume), 0.0, 1.5, 1.0);
        for o in [&mut next.monitor, &mut next.stream, &mut next.mic] {
            o.volume = clamp(&json!(o.volume), 0.0, 2.0, 1.0);
        }
        self.data.settings = next.clone();
        self.changed(Change::Settings);
        next
    }

    pub fn regenerate_pin(&mut self) -> String {
        self.data.settings.pin = new_pin();
        self.changed(Change::Settings);
        self.data.settings.pin.clone()
    }

    /// Data sent to remote controllers: no file paths, no secrets.
    pub fn remote_library(&self) -> Value {
        json!({
            "banks": self.data.banks.iter().map(|b| json!({"id": b.id, "name": b.name, "color": b.color})).collect::<Vec<_>>(),
            "sounds": self.data.sounds.iter().map(|s| json!({
                "id": s.id, "bankId": s.bank_id, "name": s.name, "emoji": s.emoji, "color": s.color,
                "volume": s.volume, "mode": s.mode, "duration": effective_duration(s), "hotkey": s.hotkey,
            })).collect::<Vec<_>>(),
            "master": self.data.settings.master_volume,
        })
    }

    /// `lib:mutate` from the desktop UI: (op, ...args) → result.
    pub fn mutate(&mut self, op: &str, args: &[Value]) -> Result<Value, String> {
        let a = |i: usize| args.get(i).cloned().unwrap_or(Value::Null);
        let s = |i: usize| args.get(i).and_then(Value::as_str).unwrap_or("").to_string();
        let opt = |i: usize| args.get(i).and_then(Value::as_str).filter(|x| !x.is_empty()).map(str::to_string);
        Ok(match op {
            "addBank" => to(self.add_bank(&a(0))),
            "updateBank" => to(self.update_bank(&s(0), &a(1))),
            "moveBank" => {
                self.move_bank(&s(0), &a(1));
                Value::Null
            }
            "deleteBank" => json!(self.delete_bank(&s(0))),
            "updateSound" => to(self.update_sound(&s(0), &a(1))),
            "patchSounds" => {
                self.patch_sounds(&a(0));
                Value::Null
            }
            "moveSound" => {
                self.move_sound(&s(0), opt(1).as_deref());
                Value::Null
            }
            "deleteSound" => {
                self.delete_sound(&s(0));
                Value::Null
            }
            "addPage" => to(self.add_page(&a(0))),
            "updatePage" => to(self.update_page(&s(0), &a(1))),
            "movePage" => {
                self.move_page(&s(0), &a(1));
                Value::Null
            }
            "deletePage" => json!(self.delete_page(&s(0))),
            "addButton" => self.add_button(&s(0), &a(1)),
            "updateButton" => to(self.update_button(&s(0), &a(1))),
            "duplicateButton" => to(self.duplicate_button(&s(0))),
            "moveButton" => {
                self.move_button(&s(0), opt(1).as_deref(), opt(2).as_deref());
                Value::Null
            }
            "deleteButton" => {
                self.delete_button(&s(0));
                Value::Null
            }
            _ => return Err(format!("unknown op {op}")),
        })
    }
}

fn to<T: Serialize>(v: T) -> Value {
    serde_json::to_value(v).unwrap_or(Value::Null)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_store() -> (Store, PathBuf) {
        let dir = std::env::temp_dir().join(format!("sbs-test-{}", new_id()));
        (Store::open(&dir).unwrap(), dir)
    }

    #[test]
    fn fresh_library_has_defaults() {
        let (st, dir) = temp_store();
        assert_eq!(st.data.banks.len(), 1);
        assert_eq!(st.data.deck.pages.len(), 1);
        assert_eq!(st.data.deck.pages[0].cols, 4.0);
        assert_eq!(clean_action(&json!({ "type": "delay" })).unwrap()["ms"], json!(500.0));
        assert_eq!(st.settings().port, 4460);
        assert!(dir.join("library.json").exists());
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn loads_electron_library() {
        let raw = json!({
            "version": 1,
            "settings": { "pin": "123456", "port": 4460, "masterVolume": 0.7, "obs": { "enabled": true, "sceneSounds": { "BRB": "s1" } } },
            "banks": [{ "id": "b1", "name": "Meme", "color": "#fff" }],
            "sounds": [
                { "id": "s1", "file": "s1.wav", "bankId": "b1", "name": "Ding", "gain": null, "duration": 1.5 },
                { "id": "s2", "file": "s2.wav", "bankId": "gone", "name": "Lost bank" },
                { "id": "s3" }
            ],
            "deck": { "pages": [{ "id": "p1", "name": "Live", "cols": 5, "buttons": [
                { "id": "k1", "label": "BRB", "actions": [{ "type": "scene", "name": "BRB" }, { "type": "bogus" }, { "type": "stream" }] }
            ]}]}
        });
        let lib = library_from(Some(&raw));
        assert_eq!(lib.settings.pin, "123456");
        assert_eq!(lib.settings.master_volume, 0.7);
        assert_eq!(lib.settings.obs.url, "ws://127.0.0.1:4455");
        assert_eq!(lib.settings.obs.scene_sounds.get("BRB").unwrap(), "s1");
        assert_eq!(lib.sounds.len(), 2);
        assert_eq!(lib.sounds[1].bank_id, "b1");
        assert_eq!(lib.sounds[0].gain, None);
        let b = &lib.deck.pages[0].buttons[0];
        assert_eq!(b.actions.len(), 2);
        assert_eq!(b.actions[1], json!({ "type": "stream", "mode": "toggle" }));
        assert_eq!(b.color, "#334155");
        assert_eq!(
            clean_action(&json!({ "type": "sysVolume", "op": "up" })).unwrap(),
            json!({ "type": "sysVolume", "op": "up", "value": 10.0 })
        );
        assert_eq!(
            clean_action(&json!({ "type": "discordVolume", "target": "output", "value": 999 })).unwrap()["value"],
            json!(200.0)
        );
        assert_eq!(clean_action(&json!({ "type": "micMute" })).unwrap()["mode"], json!("toggle"));
        assert_eq!(clean_action(&json!({ "type": "media", "key": "rm -rf" })).unwrap()["key"], json!("playPause"));
    }

    #[test]
    fn sounds_and_buttons() {
        let (mut st, dir) = temp_store();
        let bank = st.data.banks[0].id.clone();
        let s = st.import_bytes(b"RIFF", "air_horn.WAV", &bank, None).unwrap();
        assert_eq!(s.name, "air horn");
        assert!(s.file.ends_with(".wav"));
        assert!(st.import_bytes(b"x", "notes.txt", &bank, None).is_err());
        st.update_sound(&s.id, &json!({ "volume": 5, "mode": "nope", "gain": null, "emoji": "🔊🔊🔊🔊🔊" }));
        let s2 = st.get_sound(&s.id).unwrap();
        assert_eq!(s2.volume, 2.0);
        assert_eq!(s2.mode, "restart");
        assert_eq!(s2.emoji, "🔊🔊🔊🔊");

        let page = st.data.deck.pages[0].id.clone();
        let list = st.mutate("addButton", &[json!(page), json!([{ "label": "A" }, { "label": "B" }])]).unwrap();
        let a = list[0]["id"].as_str().unwrap().to_string();
        let b = list[1]["id"].as_str().unwrap().to_string();
        st.mutate("moveButton", &[json!(b), json!(a)]).unwrap();
        assert_eq!(st.data.deck.pages[0].buttons[0].label, "B");
        st.mutate("updateButton", &[json!(a), json!({ "actions": [{ "type": "delay", "ms": 99999 }] })]).unwrap();
        assert_eq!(st.get_button(&a).unwrap().actions[0]["ms"], json!(10000.0));
        let d = st.mutate("duplicateButton", &[json!(a)]).unwrap();
        assert_eq!(st.data.deck.pages[0].buttons[2].id, d["id"].as_str().unwrap());
        st.mutate("deleteSound", &[json!(s.id)]).unwrap();
        assert!(st.get_sound(&s.id).is_none());
        assert!(st.mutate("nope", &[]).is_err());
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn settings_merge() {
        let (mut st, dir) = temp_store();
        let next = st.update_settings(&json!({ "masterVolume": 9, "obs": { "enabled": true }, "bogus": 1, "monitor": { "volume": -1 } }));
        assert_eq!(next.master_volume, 1.5);
        assert!(next.obs.enabled);
        assert_eq!(next.obs.url, "ws://127.0.0.1:4455");
        assert_eq!(next.monitor.volume, 0.0);
        assert_eq!(next.monitor.device_id, "default");
        fs::remove_dir_all(dir).ok();
    }
}
