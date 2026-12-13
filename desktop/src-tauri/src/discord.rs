// Discord integration.
// - Voice control through the Discord client's local RPC server (named pipe
//   \\.\pipe\discord-ipc-N): self mute / deafen, input & output volume, join or
//   leave a voice channel, with live state for the deck lamps. RPC voice scopes
//   need the user's own Discord application (Developer Portal); as its owner they
//   may authorise it for themselves. The OAuth code is exchanged with the app's
//   client secret (or PKCE when the app is a public client).
// - Messages to a channel through a webhook URL (no app needed).

use crate::store::DiscordCfg;
use base64::Engine;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::{mpsc, oneshot};

pub const REDIRECT_URI: &str = "http://localhost";
const SCOPES: &[&str] = &["rpc", "rpc.voice.read", "rpc.voice.write"];

pub enum DiscordEvent {
    Status,
    Live(Value),
    /// New tokens to store: (access, refresh, expires_at_ms)
    Tokens(String, String, u64),
    Notice(String),
}

#[derive(Default, Clone)]
struct Live {
    user: String,
    mute: bool,
    deaf: bool,
    input_volume: f64,
    output_volume: f64,
    channel_id: String,
    channel_name: String,
    guild_id: String,
}

struct Inner {
    state: &'static str, // off | connecting | needAuth | authorizing | connected | error
    error: String,
    live: Live,
}

type Pending = HashMap<String, oneshot::Sender<Result<Value, String>>>;

pub struct Discord {
    cfg: Mutex<DiscordCfg>,
    inner: Mutex<Inner>,
    tx: Mutex<Option<mpsc::UnboundedSender<(u32, Value)>>>,
    pending: Mutex<Pending>,
    nonce: AtomicU64,
    gen: AtomicU64,
    handler: OnceLock<Box<dyn Fn(DiscordEvent) + Send + Sync>>,
    http: reqwest::Client,
}

fn s(v: &Value, k: &str) -> String {
    v.get(k).and_then(Value::as_str).unwrap_or("").to_string()
}

fn now_ms() -> u64 {
    crate::util::now_ms() as u64
}

fn b64url(bytes: &[u8]) -> String {
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes)
}

impl Discord {
    pub fn new(cfg: DiscordCfg) -> Arc<Discord> {
        Arc::new(Discord {
            cfg: Mutex::new(cfg),
            inner: Mutex::new(Inner { state: "off", error: String::new(), live: Live::default() }),
            tx: Mutex::new(None),
            pending: Mutex::new(HashMap::new()),
            nonce: AtomicU64::new(0),
            gen: AtomicU64::new(0),
            handler: OnceLock::new(),
            http: reqwest::Client::builder().timeout(Duration::from_secs(15)).build().unwrap_or_default(),
        })
    }

    pub fn set_handler(&self, h: Box<dyn Fn(DiscordEvent) + Send + Sync>) {
        let _ = self.handler.set(h);
    }

    fn emit(&self, e: DiscordEvent) {
        if let Some(h) = self.handler.get() {
            h(e);
        }
    }

    pub fn set_config(&self, cfg: DiscordCfg) {
        *self.cfg.lock().unwrap() = cfg;
    }

    fn config(&self) -> DiscordCfg {
        self.cfg.lock().unwrap().clone()
    }

    fn state(&self) -> &'static str {
        self.inner.lock().unwrap().state
    }

    pub fn status(&self) -> Value {
        let g = self.inner.lock().unwrap();
        json!({ "state": g.state, "error": g.error, "user": g.live.user })
    }

    /// Live state for the deck lamps, the remotes and the settings screen.
    pub fn snapshot(&self) -> Value {
        let cfg = self.config();
        let g = self.inner.lock().unwrap();
        let l = &g.live;
        json!({
            "enabled": cfg.enabled,
            "webhook": !cfg.webhook.is_empty(),
            "state": g.state, "error": g.error, "user": l.user,
            "mute": l.mute, "deaf": l.deaf,
            "inputVolume": l.input_volume, "outputVolume": l.output_volume,
            "channel": if l.channel_id.is_empty() { Value::Null } else {
                json!({ "id": l.channel_id, "name": l.channel_name, "guildId": l.guild_id })
            },
        })
    }

    fn set_state(&self, state: &'static str, error: &str) {
        {
            let mut g = self.inner.lock().unwrap();
            g.state = state;
            g.error = error.to_string();
            if state != "connected" {
                g.live = Live { user: g.live.user.clone(), ..Live::default() };
            }
        }
        self.emit(DiscordEvent::Status);
        self.emit(DiscordEvent::Live(self.snapshot()));
    }

    fn live_changed(&self) {
        self.emit(DiscordEvent::Live(self.snapshot()));
    }

    // ---- connection ---------------------------------------------------------------
    fn drop_connection(&self) {
        self.gen.fetch_add(1, Ordering::SeqCst);
        if let Some(tx) = self.tx.lock().unwrap().take() {
            let _ = tx.send((2, json!({})));
        }
        for (_, p) in self.pending.lock().unwrap().drain() {
            let _ = p.send(Err("Koneksi Discord terputus".into()));
        }
    }

    pub fn disconnect(&self) {
        self.drop_connection();
        self.set_state("off", "");
    }

    pub fn reconfigure(self: &Arc<Self>) {
        self.disconnect();
        self.connect();
    }

    pub fn connect(self: &Arc<Self>) {
        let cfg = self.config();
        if !cfg.enabled {
            return;
        }
        self.drop_connection();
        if cfg.client_id.trim().is_empty() {
            return self.set_state("error", "Isi Client ID aplikasi Discord kamu dulu");
        }
        let gen = self.gen.load(Ordering::SeqCst);
        self.set_state("connecting", "");
        let me = self.clone();
        tokio::spawn(async move { me.run(gen, cfg).await });
    }

    fn fail(self: &Arc<Self>, gen: u64, msg: &str) {
        if self.gen.load(Ordering::SeqCst) != gen {
            return;
        }
        self.drop_connection();
        self.set_state("error", msg);
        let gen = self.gen.load(Ordering::SeqCst);
        let me = self.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_secs(5)).await;
            if me.gen.load(Ordering::SeqCst) == gen && me.config().enabled {
                me.connect();
            }
        });
    }

    async fn open_pipe() -> Option<tokio::net::windows::named_pipe::NamedPipeClient> {
        for n in 0..10 {
            let name = format!(r"\\.\pipe\discord-ipc-{n}");
            if let Ok(c) = tokio::net::windows::named_pipe::ClientOptions::new().open(&name) {
                return Some(c);
            }
        }
        None
    }

    async fn run(self: Arc<Self>, gen: u64, cfg: DiscordCfg) {
        let Some(pipe) = Self::open_pipe().await else {
            return self.fail(gen, "Discord tidak berjalan (buka aplikasi Discord di PC ini)");
        };
        let (mut rd, mut wr) = tokio::io::split(pipe);
        let (tx, mut rx) = mpsc::unbounded_channel::<(u32, Value)>();
        tokio::spawn(async move {
            while let Some((op, v)) = rx.recv().await {
                let body = v.to_string().into_bytes();
                let mut frame = Vec::with_capacity(8 + body.len());
                frame.extend_from_slice(&op.to_le_bytes());
                frame.extend_from_slice(&(body.len() as u32).to_le_bytes());
                frame.extend_from_slice(&body);
                if wr.write_all(&frame).await.is_err() || op == 2 {
                    break;
                }
            }
        });
        let _ = tx.send((0, json!({ "v": 1, "client_id": cfg.client_id.trim() })));
        *self.tx.lock().unwrap() = Some(tx);

        let mut reason = String::from("Koneksi Discord terputus");
        loop {
            let mut head = [0u8; 8];
            if rd.read_exact(&mut head).await.is_err() {
                break;
            }
            let op = u32::from_le_bytes(head[..4].try_into().unwrap());
            let len = u32::from_le_bytes(head[4..].try_into().unwrap()) as usize;
            if len > 16 * 1024 * 1024 {
                break;
            }
            let mut body = vec![0u8; len];
            if rd.read_exact(&mut body).await.is_err() {
                break;
            }
            if self.gen.load(Ordering::SeqCst) != gen {
                return;
            }
            let msg: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
            match op {
                1 => self.on_frame(gen, msg),
                2 => {
                    // CLOSE: {code, message}, e.g. 4000 "Invalid Client ID"
                    let m = s(&msg, "message");
                    reason = if m.is_empty() { reason } else { format!("Discord menolak: {m}") };
                    break;
                }
                3 => {
                    if let Some(tx) = self.tx.lock().unwrap().as_ref() {
                        let _ = tx.send((4, msg));
                    }
                }
                _ => {}
            }
        }
        self.fail(gen, &reason);
    }

    fn on_frame(self: &Arc<Self>, gen: u64, msg: Value) {
        let cmd = s(&msg, "cmd");
        let evt = s(&msg, "evt");
        let data = msg.get("data").cloned().unwrap_or(Value::Null);
        if let Some(n) = msg.get("nonce").and_then(Value::as_str) {
            if let Some(p) = self.pending.lock().unwrap().remove(n) {
                let _ = p.send(if evt == "ERROR" { Err(error_text(&data)) } else { Ok(data) });
                return;
            }
        }
        if cmd != "DISPATCH" {
            return;
        }
        match evt.as_str() {
            "READY" => {
                let me = self.clone();
                tokio::spawn(async move { me.after_ready(gen).await });
            }
            "VOICE_SETTINGS_UPDATE" => {
                self.apply_voice(&data);
                self.live_changed();
            }
            "VOICE_CHANNEL_SELECT" => {
                let me = self.clone();
                tokio::spawn(async move {
                    me.refresh_channel().await;
                    me.live_changed();
                });
            }
            _ => {}
        }
    }

    async fn after_ready(self: Arc<Self>, gen: u64) {
        let mut cfg = self.config();
        if cfg.access_token.is_empty() {
            return self.set_state("needAuth", "");
        }
        // Refresh a token that expires within a day.
        if cfg.expires_at < now_ms() + 86_400_000 && !cfg.refresh_token.is_empty() {
            match self.token(&[("grant_type", "refresh_token"), ("refresh_token", &cfg.refresh_token)], &cfg, None).await {
                Ok(t) => cfg = t,
                Err(_) => return self.set_state("needAuth", "Izin Discord kedaluwarsa, izinkan lagi"),
            }
        }
        if self.gen.load(Ordering::SeqCst) != gen {
            return;
        }
        self.authenticate(&cfg.access_token).await;
    }

    async fn authenticate(self: &Arc<Self>, token: &str) {
        match self.request("AUTHENTICATE", json!({ "access_token": token }), None, 10).await {
            Ok(d) => {
                let u = d.get("user").cloned().unwrap_or(Value::Null);
                let name = Some(s(&u, "global_name")).filter(|x| !x.is_empty()).unwrap_or_else(|| s(&u, "username"));
                self.inner.lock().unwrap().live.user = name;
                self.set_state("connected", "");
                let _ = self.request("SUBSCRIBE", json!({}), Some("VOICE_SETTINGS_UPDATE"), 10).await;
                let _ = self.request("SUBSCRIBE", json!({}), Some("VOICE_CHANNEL_SELECT"), 10).await;
                if let Ok(v) = self.request("GET_VOICE_SETTINGS", json!({}), None, 10).await {
                    self.apply_voice(&v);
                }
                self.refresh_channel().await;
                self.live_changed();
            }
            Err(e) => self.set_state("needAuth", &format!("Izin Discord ditolak/kedaluwarsa: {e}")),
        }
    }

    fn apply_voice(&self, v: &Value) {
        let mut g = self.inner.lock().unwrap();
        let l = &mut g.live;
        if let Some(m) = v.get("mute").and_then(Value::as_bool) {
            l.mute = m;
        }
        if let Some(d) = v.get("deaf").and_then(Value::as_bool) {
            l.deaf = d;
        }
        if let Some(x) = v.pointer("/input/volume").and_then(Value::as_f64) {
            l.input_volume = x.round();
        }
        if let Some(x) = v.pointer("/output/volume").and_then(Value::as_f64) {
            l.output_volume = x.round();
        }
    }

    async fn refresh_channel(&self) {
        let ch = self.request("GET_SELECTED_VOICE_CHANNEL", json!({}), None, 10).await.unwrap_or(Value::Null);
        let mut g = self.inner.lock().unwrap();
        g.live.channel_id = s(&ch, "id");
        g.live.channel_name = s(&ch, "name");
        g.live.guild_id = s(&ch, "guild_id");
    }

    async fn request(&self, cmd: &str, args: Value, evt: Option<&str>, timeout_s: u64) -> Result<Value, String> {
        let nonce = format!("n{}", self.nonce.fetch_add(1, Ordering::SeqCst) + 1);
        let (tx, rx) = oneshot::channel();
        self.pending.lock().unwrap().insert(nonce.clone(), tx);
        let mut msg = json!({ "cmd": cmd, "args": args, "nonce": nonce });
        if let Some(e) = evt {
            msg["evt"] = json!(e);
        }
        let sent = match self.tx.lock().unwrap().as_ref() {
            Some(t) => t.send((1, msg)).is_ok(),
            None => false,
        };
        if !sent {
            self.pending.lock().unwrap().remove(&nonce);
            return Err("Discord belum terhubung".into());
        }
        match tokio::time::timeout(Duration::from_secs(timeout_s), rx).await {
            Ok(Ok(r)) => r,
            Ok(Err(_)) => Err("Koneksi Discord terputus".into()),
            Err(_) => {
                self.pending.lock().unwrap().remove(&nonce);
                Err("Discord tidak menjawab (timeout)".into())
            }
        }
    }

    /// OAuth2 token request; on success stores the tokens and returns the updated config.
    async fn token(&self, form: &[(&str, &str)], cfg: &DiscordCfg, verifier: Option<&str>) -> Result<DiscordCfg, String> {
        let mut f: Vec<(&str, &str)> = form.to_vec();
        let id = cfg.client_id.trim().to_string();
        let secret = cfg.client_secret.trim().to_string();
        f.push(("client_id", &id));
        if !secret.is_empty() {
            f.push(("client_secret", &secret));
        }
        if let Some(v) = verifier {
            f.push(("code_verifier", v));
        }
        let res = self
            .http
            .post("https://discord.com/api/oauth2/token")
            .form(&f)
            .send()
            .await
            .map_err(|e| format!("Gagal menghubungi Discord: {e}"))?;
        let status = res.status();
        let body: Value = res.json().await.unwrap_or(Value::Null);
        if !status.is_success() {
            let desc = Some(s(&body, "error_description")).filter(|x| !x.is_empty()).unwrap_or_else(|| s(&body, "error"));
            return Err(format!("Token Discord ditolak ({status}): {desc}"));
        }
        let access = s(&body, "access_token");
        let refresh = s(&body, "refresh_token");
        let expires = now_ms() + body.get("expires_in").and_then(Value::as_u64).unwrap_or(604_800) * 1000;
        let mut next = cfg.clone();
        next.access_token = access.clone();
        next.refresh_token = refresh.clone();
        next.expires_at = expires;
        self.set_config(next.clone());
        self.emit(DiscordEvent::Tokens(access, refresh, expires));
        Ok(next)
    }

    /// Shows Discord's consent dialog, exchanges the code, authenticates.
    pub async fn authorize(self: &Arc<Self>) -> Result<(), String> {
        let st = self.state();
        if st == "off" || st == "connecting" || st == "error" {
            return Err("Discord belum tersambung. Pastikan Discord terbuka dan Client ID benar.".into());
        }
        let cfg = self.config();
        let verifier = b64url(&rand::random::<[u8; 32]>());
        let challenge = b64url(&Sha256::digest(verifier.as_bytes()));
        self.set_state("authorizing", "");
        let res = self
            .request(
                "AUTHORIZE",
                json!({
                    "client_id": cfg.client_id.trim(), "scopes": SCOPES,
                    "code_challenge": challenge, "code_challenge_method": "S256",
                }),
                None,
                180,
            )
            .await;
        let code = match res {
            Ok(d) => s(&d, "code"),
            Err(e) => {
                self.set_state("needAuth", &e);
                return Err(e);
            }
        };
        let cfg = match self
            .token(&[("grant_type", "authorization_code"), ("code", &code), ("redirect_uri", REDIRECT_URI)], &cfg, Some(&verifier))
            .await
        {
            Ok(c) => c,
            Err(e) => {
                self.set_state("needAuth", &e);
                return Err(e);
            }
        };
        self.authenticate(&cfg.access_token).await;
        if self.state() == "connected" {
            self.emit(DiscordEvent::Notice("Discord terhubung".into()));
            Ok(())
        } else {
            Err(self.inner.lock().unwrap().error.clone())
        }
    }

    fn live(&self) -> Live {
        self.inner.lock().unwrap().live.clone()
    }

    fn need_connected(&self) -> Result<(), String> {
        match self.state() {
            "connected" => Ok(()),
            "needAuth" | "authorizing" => Err("Discord belum diizinkan (Pengaturan → Discord → Izinkan)".into()),
            _ => Err("Discord belum terhubung".into()),
        }
    }

    // ---- actions --------------------------------------------------------------------
    pub async fn set_mute(&self, on: Option<bool>) -> Result<(), String> {
        self.need_connected()?;
        let want = on.unwrap_or(!self.live().mute);
        let v = self.request("SET_VOICE_SETTINGS", json!({ "mute": want }), None, 10).await?;
        self.apply_voice(&v);
        self.live_changed();
        Ok(())
    }

    pub async fn set_deaf(&self, on: Option<bool>) -> Result<(), String> {
        self.need_connected()?;
        let want = on.unwrap_or(!self.live().deaf);
        let v = self.request("SET_VOICE_SETTINGS", json!({ "deaf": want }), None, 10).await?;
        self.apply_voice(&v);
        self.live_changed();
        Ok(())
    }

    /// target: input (0..100) | output (0..200); op: set | up | down
    pub async fn set_volume(&self, target: &str, op: &str, value: f64) -> Result<(), String> {
        self.need_connected()?;
        let l = self.live();
        let (cur, max) = if target == "output" { (l.output_volume, 200.0) } else { (l.input_volume, 100.0) };
        let next = match op {
            "up" => cur + value,
            "down" => cur - value,
            _ => value,
        }
        .clamp(0.0, max);
        let key = if target == "output" { "output" } else { "input" };
        let v = self.request("SET_VOICE_SETTINGS", json!({ key: { "volume": next } }), None, 10).await?;
        self.apply_voice(&v);
        self.live_changed();
        Ok(())
    }

    /// Joins a voice channel (by id), or leaves with an empty id.
    pub async fn select_voice(&self, channel_id: &str) -> Result<(), String> {
        self.need_connected()?;
        let id = if channel_id.is_empty() { Value::Null } else { json!(channel_id) };
        self.request("SELECT_VOICE_CHANNEL", json!({ "channel_id": id, "force": true }), None, 15).await?;
        self.refresh_channel().await;
        self.live_changed();
        Ok(())
    }

    /// Voice channels of the user's servers, for the deck editor.
    pub async fn voice_channels(&self) -> Result<Vec<Value>, String> {
        self.need_connected()?;
        let g = self.request("GET_GUILDS", json!({}), None, 10).await?;
        let mut out = vec![];
        for guild in g.get("guilds").and_then(Value::as_array).cloned().unwrap_or_default() {
            let gid = s(&guild, "id");
            let Ok(c) = self.request("GET_CHANNELS", json!({ "guild_id": gid }), None, 10).await else { continue };
            for ch in c.get("channels").and_then(Value::as_array).cloned().unwrap_or_default() {
                if ch.get("type").and_then(Value::as_i64) == Some(2) {
                    out.push(json!({ "id": s(&ch, "id"), "name": s(&ch, "name"), "guild": s(&guild, "name") }));
                }
            }
        }
        Ok(out)
    }

    /// Posts a message through the configured webhook.
    pub async fn webhook(&self, text: &str) -> Result<(), String> {
        let url = self.config().webhook;
        if url.trim().is_empty() {
            return Err("Webhook Discord belum diisi (Pengaturan → Discord)".into());
        }
        if !url.starts_with("https://discord.com/api/webhooks/") && !url.starts_with("https://discordapp.com/api/webhooks/") {
            return Err("URL webhook Discord tidak valid".into());
        }
        if text.trim().is_empty() {
            return Err("Pesan Discord kosong".into());
        }
        let res = self
            .http
            .post(url.trim())
            .json(&json!({ "content": text, "allowed_mentions": { "parse": ["everyone", "roles", "users"] } }))
            .send()
            .await
            .map_err(|e| format!("Gagal mengirim ke Discord: {e}"))?;
        if res.status().is_success() {
            Ok(())
        } else {
            Err(format!("Discord menolak pesan ({})", res.status()))
        }
    }
}

fn error_text(d: &Value) -> String {
    let m = s(d, "message");
    let code = d.get("code").and_then(Value::as_i64).unwrap_or(0);
    match code {
        4006 => "Discord belum diizinkan".into(),
        5003 => "Sudah berada di voice channel lain".into(),
        _ if m.is_empty() => format!("Error Discord {code}"),
        _ => m,
    }
}
