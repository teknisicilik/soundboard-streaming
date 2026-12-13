// obs-websocket v5 client. Besides the per-pad scene switch and the "now playing"
// text it keeps a live picture of OBS (scenes, outputs, audio inputs, sources of
// the program scene, stats) so the phone can act as an OBS remote.

use crate::store::ObsCfg;
use base64::Engine;
use futures_util::{future::join_all, SinkExt, StreamExt};
use serde::Serialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tokio::sync::{mpsc, oneshot};
use tokio_tungstenite::tungstenite::{self, client::IntoClientRequest, http::HeaderValue, Message};

// Event subscriptions: Scenes | Inputs | Transitions | Outputs | SceneItems | Ui
const EVENTS: u32 = (1 << 2) | (1 << 3) | (1 << 4) | (1 << 6) | (1 << 7) | (1 << 10);

fn sha256b64(s: &str) -> String {
    base64::engine::general_purpose::STANDARD.encode(Sha256::digest(s.as_bytes()))
}

#[derive(Clone, Serialize, Default, Debug)]
pub struct StreamSt {
    pub active: bool,
    pub reconnecting: bool,
    pub time: i64,
    pub kbps: i64,
    pub dropped: f64,
}
#[derive(Clone, Serialize, Default, Debug)]
pub struct RecordSt {
    pub active: bool,
    pub paused: bool,
    pub time: i64,
}
#[derive(Clone, Serialize, Default, Debug)]
pub struct OutputSt {
    pub available: bool,
    pub active: bool,
}
#[derive(Clone, Serialize, Debug)]
pub struct InputSt {
    pub name: String,
    pub muted: bool,
    pub vol: f64,
}
#[derive(Clone, Serialize, Debug)]
pub struct ItemSt {
    pub id: i64,
    pub name: String,
    pub enabled: bool,
    pub group: bool,
}
#[derive(Clone, Serialize, Default, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Stats {
    pub cpu: f64,
    pub fps: f64,
    pub render_missed: i64,
    pub output_skipped: i64,
}

#[derive(Clone, Serialize, Default, Debug)]
pub struct Live {
    pub scenes: Vec<String>, // display order (top of the OBS list first)
    pub program: String,
    pub preview: String,
    pub studio: bool,
    pub stream: StreamSt,
    pub record: RecordSt,
    pub replay: OutputSt,
    pub vcam: OutputSt,
    pub inputs: Vec<InputSt>,
    pub items: Vec<ItemSt>,
    pub stats: Stats,
}

pub enum ObsEvent {
    Status,
    Live(Value),
    Program(String),
    Notice(String),
}

#[derive(Default)]
struct Inner {
    state: &'static str, // off | connecting | connected | error
    error: String,
    scenes: Vec<String>,
    text_sources: Vec<String>,
    live: Live,
    last_bytes: Option<(i64, Instant)>,
    last_text: Option<String>,
    poll_n: u64,
}

type Pending = HashMap<String, oneshot::Sender<Result<Value, String>>>;

pub struct Obs {
    cfg: Mutex<ObsCfg>,
    inner: Mutex<Inner>,
    tx: Mutex<Option<mpsc::UnboundedSender<Message>>>,
    pending: Mutex<Pending>,
    req_id: AtomicU64,
    /// Bumped on every connect/disconnect/failure; tasks of an older connection stop.
    gen: AtomicU64,
    live_timer: AtomicBool,
    handler: OnceLock<Box<dyn Fn(ObsEvent) + Send + Sync>>,
}

fn s(v: &Value, k: &str) -> String {
    v.get(k).and_then(Value::as_str).unwrap_or("").to_string()
}
fn b(v: &Value, k: &str) -> bool {
    v.get(k).and_then(Value::as_bool).unwrap_or(false)
}
fn f(v: &Value, k: &str) -> f64 {
    v.get(k).and_then(Value::as_f64).unwrap_or(0.0)
}
fn i(v: &Value, k: &str) -> i64 {
    v.get(k).and_then(Value::as_f64).unwrap_or(0.0) as i64
}

/// `on: true/false` sets that state, absent/null toggles.
fn on_of(c: &Value) -> Option<bool> {
    c.get("on").and_then(Value::as_bool)
}

impl Obs {
    pub fn new(cfg: ObsCfg) -> Arc<Obs> {
        Arc::new(Obs {
            cfg: Mutex::new(cfg),
            inner: Mutex::new(Inner { state: "off", ..Default::default() }),
            tx: Mutex::new(None),
            pending: Mutex::new(HashMap::new()),
            req_id: AtomicU64::new(0),
            gen: AtomicU64::new(0),
            live_timer: AtomicBool::new(false),
            handler: OnceLock::new(),
        })
    }

    pub fn set_handler(&self, h: Box<dyn Fn(ObsEvent) + Send + Sync>) {
        let _ = self.handler.set(h);
    }

    fn emit(&self, e: ObsEvent) {
        if let Some(h) = self.handler.get() {
            h(e);
        }
    }

    pub fn set_config(&self, cfg: ObsCfg) {
        *self.cfg.lock().unwrap() = cfg;
    }

    fn config(&self) -> ObsCfg {
        self.cfg.lock().unwrap().clone()
    }

    pub fn status(&self) -> Value {
        let g = self.inner.lock().unwrap();
        json!({ "state": g.state, "error": g.error, "scenes": g.scenes, "textSources": g.text_sources })
    }

    /// Snapshot sent to remotes and the desktop OBS panel.
    pub fn snapshot(&self) -> Value {
        let cfg = self.config();
        let g = self.inner.lock().unwrap();
        let mut v = serde_json::to_value(&g.live).unwrap();
        let m = v.as_object_mut().unwrap();
        m.insert("enabled".into(), json!(cfg.enabled));
        m.insert("state".into(), json!(g.state));
        m.insert("error".into(), json!(g.error));
        m.insert("sceneSounds".into(), json!(cfg.scene_sounds)); // scene name (or '*') -> sound id
        v
    }

    fn set_state(self: &Arc<Self>, state: &'static str, error: &str) {
        {
            let mut g = self.inner.lock().unwrap();
            g.state = state;
            g.error = error.to_string();
        }
        self.emit(ObsEvent::Status);
        self.live_changed(true);
    }

    pub fn refresh_snapshot(self: &Arc<Self>) {
        self.live_changed(true);
    }

    /// Coalesces bursts of events into one live update.
    fn live_changed(self: &Arc<Self>, now: bool) {
        if now {
            self.live_timer.store(false, Ordering::SeqCst);
            self.emit(ObsEvent::Live(self.snapshot()));
            return;
        }
        if self.live_timer.swap(true, Ordering::SeqCst) {
            return;
        }
        let me = self.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(40)).await;
            if me.live_timer.swap(false, Ordering::SeqCst) {
                me.emit(ObsEvent::Live(me.snapshot()));
            }
        });
    }

    fn with_live<R>(&self, f: impl FnOnce(&mut Live) -> R) -> R {
        f(&mut self.inner.lock().unwrap().live)
    }

    fn state(&self) -> &'static str {
        self.inner.lock().unwrap().state
    }

    pub fn reconfigure(self: &Arc<Self>) {
        self.disconnect();
        if self.config().enabled {
            self.connect();
        }
    }

    fn drop_connection(&self) {
        self.gen.fetch_add(1, Ordering::SeqCst);
        if let Some(tx) = self.tx.lock().unwrap().take() {
            let _ = tx.send(Message::Close(None));
        }
        for (_, p) in self.pending.lock().unwrap().drain() {
            let _ = p.send(Err("disconnected".into()));
        }
        let mut g = self.inner.lock().unwrap();
        g.live = Live::default();
        g.last_bytes = None;
    }

    pub fn disconnect(self: &Arc<Self>) {
        self.drop_connection();
        self.set_state("off", "");
    }

    pub fn connect(self: &Arc<Self>) {
        let cfg = self.config();
        if !cfg.enabled {
            return;
        }
        self.drop_connection();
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
        if self.config().enabled {
            let gen = self.gen.load(Ordering::SeqCst);
            let me = self.clone();
            tokio::spawn(async move {
                tokio::time::sleep(Duration::from_secs(5)).await;
                if me.gen.load(Ordering::SeqCst) == gen {
                    me.connect();
                }
            });
        }
    }

    async fn run(self: Arc<Self>, gen: u64, cfg: ObsCfg) {
        let mut req = match cfg.url.as_str().into_client_request() {
            Ok(r) => r,
            Err(e) => return self.fail(gen, &format!("URL OBS tidak valid: {e}")),
        };
        req.headers_mut().insert("Sec-WebSocket-Protocol", HeaderValue::from_static("obswebsocket.json"));
        let ws = match tokio::time::timeout(Duration::from_secs(4), tokio_tungstenite::connect_async(req)).await {
            Err(_) => return self.fail(gen, "OBS tidak menjawab (timeout)"),
            Ok(Err(tungstenite::Error::Io(e))) if e.kind() == std::io::ErrorKind::ConnectionRefused => {
                return self.fail(gen, "OBS tidak berjalan / WebSocket server OBS mati")
            }
            Ok(Err(e)) => return self.fail(gen, &e.to_string()),
            Ok(Ok((ws, _))) => ws,
        };
        if self.gen.load(Ordering::SeqCst) != gen {
            return;
        }
        let (mut sink, mut stream) = ws.split();
        let (tx, mut rx) = mpsc::unbounded_channel::<Message>();
        *self.tx.lock().unwrap() = Some(tx);
        tokio::spawn(async move {
            while let Some(m) = rx.recv().await {
                let close = matches!(m, Message::Close(_));
                if sink.send(m).await.is_err() || close {
                    break;
                }
            }
            let _ = sink.close().await;
        });
        let mut reason = String::from("Koneksi OBS terputus");
        while let Some(msg) = stream.next().await {
            if self.gen.load(Ordering::SeqCst) != gen {
                return;
            }
            match msg {
                Ok(Message::Text(t)) => self.on_message(gen, t.as_str()),
                Ok(Message::Close(frame)) => {
                    if let Some(fr) = frame {
                        if u16::from(fr.code) == 4009 {
                            reason = "Password OBS salah".into();
                        } else if !fr.reason.is_empty() {
                            reason = fr.reason.to_string();
                        }
                    }
                    break;
                }
                Ok(_) => {}
                Err(e) => {
                    reason = e.to_string();
                    break;
                }
            }
        }
        let st = self.state();
        if st == "connected" || st == "connecting" {
            self.fail(gen, &reason);
        }
    }

    fn send(&self, v: Value) -> bool {
        match self.tx.lock().unwrap().as_ref() {
            Some(tx) => tx.send(Message::text(v.to_string())).is_ok(),
            None => false,
        }
    }

    fn on_message(self: &Arc<Self>, gen: u64, raw: &str) {
        let Ok(msg) = serde_json::from_str::<Value>(raw) else { return };
        let d = msg.get("d").cloned().unwrap_or(Value::Null);
        match msg.get("op").and_then(Value::as_i64) {
            Some(0) => {
                // Hello
                let mut identify = json!({ "rpcVersion": 1, "eventSubscriptions": EVENTS });
                if let Some(auth) = d.get("authentication") {
                    let secret = sha256b64(&format!("{}{}", self.config().password, s(auth, "salt")));
                    identify["authentication"] = json!(sha256b64(&format!("{secret}{}", s(auth, "challenge"))));
                }
                self.send(json!({ "op": 1, "d": identify }));
            }
            Some(2) => {
                // Identified
                self.set_state("connected", "");
                let me = self.clone();
                tokio::spawn(async move { me.refresh_all().await });
                let me = self.clone();
                tokio::spawn(async move {
                    let mut iv = tokio::time::interval(Duration::from_secs(1));
                    iv.tick().await;
                    loop {
                        iv.tick().await;
                        if me.gen.load(Ordering::SeqCst) != gen {
                            break;
                        }
                        me.poll().await;
                    }
                });
            }
            Some(5) => {
                let ty = s(&d, "eventType");
                let data = d.get("eventData").cloned().unwrap_or(json!({}));
                self.on_event(&ty, &data);
            }
            Some(7) => {
                let id = s(&d, "requestId");
                let Some(p) = self.pending.lock().unwrap().remove(&id) else { return };
                let st = d.get("requestStatus");
                if st.map(|x| b(x, "result")).unwrap_or(false) {
                    let _ = p.send(Ok(d.get("responseData").cloned().unwrap_or(json!({}))));
                } else {
                    let comment = st.map(|x| s(x, "comment")).filter(|c| !c.is_empty());
                    let _ = p.send(Err(comment.unwrap_or_else(|| "OBS request gagal".into())));
                }
            }
            _ => {}
        }
    }

    fn on_event(self: &Arc<Self>, ty: &str, e: &Value) {
        match ty {
            "CurrentProgramSceneChanged" => {
                let scene = s(e, "sceneName");
                let changed = self.with_live(|l| {
                    let c = l.program != scene;
                    l.program = scene.clone();
                    c
                });
                if changed {
                    self.emit(ObsEvent::Program(scene));
                }
                self.spawn_refresh_items();
            }
            "CurrentPreviewSceneChanged" => self.with_live(|l| l.preview = s(e, "sceneName")),
            "StudioModeStateChanged" => {
                let on = b(e, "studioModeEnabled");
                self.with_live(|l| l.studio = on);
                if on {
                    let me = self.clone();
                    tokio::spawn(async move {
                        if let Ok(r) = me.request("GetCurrentPreviewScene", None).await {
                            let name = Some(s(&r, "currentPreviewSceneName")).filter(|x| !x.is_empty()).unwrap_or_else(|| s(&r, "sceneName"));
                            me.with_live(|l| l.preview = name);
                            me.live_changed(false);
                        }
                    });
                }
            }
            "SceneListChanged" | "SceneCreated" | "SceneRemoved" | "SceneNameChanged" => {
                self.spawn_refresh_lists();
                return;
            }
            "InputCreated" | "InputRemoved" | "InputNameChanged" => {
                self.spawn_refresh_lists();
                self.spawn_refresh_items();
                return;
            }
            "InputMuteStateChanged" => self.with_live(|l| {
                if let Some(i) = l.inputs.iter_mut().find(|x| x.name == s(e, "inputName")) {
                    i.muted = b(e, "inputMuted");
                }
            }),
            "InputVolumeChanged" => self.with_live(|l| {
                if let Some(i) = l.inputs.iter_mut().find(|x| x.name == s(e, "inputName")) {
                    i.vol = f(e, "inputVolumeMul");
                }
            }),
            "StreamStateChanged" => {
                let mut g = self.inner.lock().unwrap();
                let st = &mut g.live.stream;
                st.active = b(e, "outputActive");
                st.reconnecting = s(e, "outputState") == "OBS_WEBSOCKET_OUTPUT_RECONNECTING";
                if !st.active {
                    st.time = 0;
                    st.kbps = 0;
                    g.last_bytes = None;
                }
            }
            "RecordStateChanged" => self.with_live(|l| {
                let r = &mut l.record;
                r.active = b(e, "outputActive");
                match s(e, "outputState").as_str() {
                    "OBS_WEBSOCKET_OUTPUT_PAUSED" => r.paused = true,
                    "OBS_WEBSOCKET_OUTPUT_RESUMED" | "OBS_WEBSOCKET_OUTPUT_STARTED" => r.paused = false,
                    _ => {}
                }
                if !r.active {
                    r.paused = false;
                    r.time = 0;
                }
            }),
            "ReplayBufferStateChanged" => self.with_live(|l| l.replay.active = b(e, "outputActive")),
            "ReplayBufferSaved" => self.emit(ObsEvent::Notice("Replay disimpan".into())),
            "VirtualcamStateChanged" => self.with_live(|l| l.vcam.active = b(e, "outputActive")),
            "SceneItemEnableStateChanged" => self.with_live(|l| {
                if s(e, "sceneName") == l.program {
                    let id = i(e, "sceneItemId");
                    if let Some(it) = l.items.iter_mut().find(|x| x.id == id) {
                        it.enabled = b(e, "sceneItemEnabled");
                    }
                }
            }),
            "SceneItemCreated" | "SceneItemRemoved" | "SceneItemListReindexed" => {
                if self.with_live(|l| s(e, "sceneName") == l.program) {
                    self.spawn_refresh_items();
                }
                return;
            }
            _ => return,
        }
        self.live_changed(false);
    }

    pub async fn request(&self, ty: &str, data: Option<Value>) -> Result<Value, String> {
        if self.state() != "connected" || self.tx.lock().unwrap().is_none() {
            return Err("OBS belum terhubung".into());
        }
        let id = (self.req_id.fetch_add(1, Ordering::SeqCst) + 1).to_string();
        let (tx, rx) = oneshot::channel();
        self.pending.lock().unwrap().insert(id.clone(), tx);
        let mut d = json!({ "requestType": ty, "requestId": id });
        if let Some(data) = data {
            d["requestData"] = data;
        }
        if !self.send(json!({ "op": 6, "d": d })) {
            self.pending.lock().unwrap().remove(&id);
            return Err("OBS belum terhubung".into());
        }
        match tokio::time::timeout(Duration::from_secs(4), rx).await {
            Ok(Ok(r)) => r,
            Ok(Err(_)) => Err("disconnected".into()),
            Err(_) => {
                self.pending.lock().unwrap().remove(&id);
                Err("OBS timeout".into())
            }
        }
    }

    fn spawn_refresh_lists(self: &Arc<Self>) {
        let me = self.clone();
        tokio::spawn(async move { me.refresh_lists().await });
    }

    fn spawn_refresh_items(self: &Arc<Self>) {
        let me = self.clone();
        tokio::spawn(async move { me.refresh_items().await });
    }

    pub async fn refresh_all(self: &Arc<Self>) {
        self.refresh_lists().await;
        tokio::join!(self.refresh_outputs(), self.refresh_items());
    }

    async fn refresh_lists(self: &Arc<Self>) {
        let Ok(sl) = self.request("GetSceneList", None).await else { return };
        let mut scenes: Vec<(i64, String)> = sl
            .get("scenes")
            .and_then(Value::as_array)
            .map(|a| a.iter().map(|x| (i(x, "sceneIndex"), s(x, "sceneName"))).collect())
            .unwrap_or_default();
        scenes.sort_by(|a, b| b.0.cmp(&a.0));
        let scenes: Vec<String> = scenes.into_iter().map(|x| x.1).collect();
        {
            let mut g = self.inner.lock().unwrap();
            g.scenes = scenes.clone();
            g.live.scenes = scenes;
            let prog = s(&sl, "currentProgramSceneName");
            if !prog.is_empty() {
                g.live.program = prog;
            }
            g.live.preview = s(&sl, "currentPreviewSceneName");
        }
        let Ok(il) = self.request("GetInputList", None).await else { return };
        let inputs: Vec<Value> = il.get("inputs").and_then(Value::as_array).cloned().unwrap_or_default();
        let text_sources: Vec<String> = inputs
            .iter()
            .filter(|x| s(x, "inputKind").to_lowercase().contains("text"))
            .map(|x| s(x, "inputName"))
            .collect();
        // Audio inputs are the ones that answer GetInputMute.
        let audio = join_all(inputs.iter().map(|x| {
            let name = s(x, "inputName");
            async move {
                let m = self.request("GetInputMute", Some(json!({ "inputName": name }))).await.ok()?;
                let v = self
                    .request("GetInputVolume", Some(json!({ "inputName": name })))
                    .await
                    .unwrap_or_else(|_| json!({ "inputVolumeMul": 1 }));
                Some(InputSt { name, muted: b(&m, "inputMuted"), vol: f(&v, "inputVolumeMul") })
            }
        }))
        .await;
        {
            let mut g = self.inner.lock().unwrap();
            g.text_sources = text_sources;
            g.live.inputs = audio.into_iter().flatten().collect();
        }
        self.emit(ObsEvent::Status);
        self.live_changed(false);
    }

    async fn refresh_items(self: &Arc<Self>) {
        let scene = self.with_live(|l| l.program.clone());
        if scene.is_empty() {
            return;
        }
        let Ok(r) = self.request("GetSceneItemList", Some(json!({ "sceneName": scene }))).await else { return };
        let mut list: Vec<Value> = r.get("sceneItems").and_then(Value::as_array).cloned().unwrap_or_default();
        list.sort_by(|a, b| i(b, "sceneItemIndex").cmp(&i(a, "sceneItemIndex")));
        let items: Vec<ItemSt> = list
            .iter()
            .map(|x| ItemSt { id: i(x, "sceneItemId"), name: s(x, "sourceName"), enabled: b(x, "sceneItemEnabled"), group: b(x, "isGroup") })
            .collect();
        let same = self.with_live(|l| {
            if l.program == scene {
                l.items = items;
                true
            } else {
                false
            }
        });
        if same {
            self.live_changed(false);
        }
    }

    async fn refresh_outputs(self: &Arc<Self>) {
        let (studio, stream, record, replay, vcam) = tokio::join!(
            self.request("GetStudioModeEnabled", None),
            self.request("GetStreamStatus", None),
            self.request("GetRecordStatus", None),
            self.request("GetReplayBufferStatus", None),
            self.request("GetVirtualCamStatus", None),
        );
        {
            let mut g = self.inner.lock().unwrap();
            if let Ok(st) = &studio {
                g.live.studio = b(st, "studioModeEnabled");
            }
            if let Ok(st) = &stream {
                apply_stream(&mut g, st);
            }
            if let Ok(r) = &record {
                apply_record(&mut g.live, r);
            }
            g.live.replay = OutputSt { available: replay.is_ok(), active: replay.as_ref().map(|r| b(r, "outputActive")).unwrap_or(false) };
            g.live.vcam = OutputSt { available: vcam.is_ok(), active: vcam.as_ref().map(|r| b(r, "outputActive")).unwrap_or(false) };
        }
        self.live_changed(false);
    }

    async fn poll(self: &Arc<Self>) {
        if self.state() != "connected" {
            return;
        }
        let n = {
            let mut g = self.inner.lock().unwrap();
            g.poll_n += 1;
            g.poll_n
        };
        let stats_fut = async {
            if n % 2 == 1 {
                self.request("GetStats", None).await.ok()
            } else {
                None
            }
        };
        let (stream, record, stats) =
            tokio::join!(self.request("GetStreamStatus", None), self.request("GetRecordStatus", None), stats_fut);
        {
            let mut g = self.inner.lock().unwrap();
            if let Ok(st) = &stream {
                apply_stream(&mut g, st);
            }
            if let Ok(r) = &record {
                apply_record(&mut g.live, r);
            }
            if let Some(st) = stats {
                g.live.stats = Stats {
                    cpu: (f(&st, "cpuUsage") * 10.0).round() / 10.0,
                    fps: (f(&st, "activeFps") * 10.0).round() / 10.0,
                    render_missed: i(&st, "renderSkippedFrames"),
                    output_skipped: i(&st, "outputSkippedFrames"),
                };
            }
        }
        self.live_changed(false);
    }

    // ---- actions -------------------------------------------------------------
    /// Runs a remote/desktop command. Returns an error message or "".
    pub async fn command(self: &Arc<Self>, c: &Value) -> String {
        match self.command_inner(c).await {
            Ok(()) => String::new(),
            Err(e) => e,
        }
    }

    async fn toggle(&self, on: Option<bool>, start: &str, stop: &str, cur: bool) -> Result<(), String> {
        let want = on.unwrap_or(!cur);
        if want == cur {
            return Ok(());
        }
        self.request(if want { start } else { stop }, None).await.map(|_| ())
    }

    async fn command_inner(self: &Arc<Self>, c: &Value) -> Result<(), String> {
        let l = self.with_live(|l| l.clone());
        let on = on_of(c);
        match s(c, "a").as_str() {
            "scene" => {
                let name = json!({ "sceneName": s(c, "name") });
                if l.studio && b(c, "preview") {
                    self.request("SetCurrentPreviewScene", Some(name)).await?;
                } else {
                    self.request("SetCurrentProgramScene", Some(name)).await?;
                }
            }
            "transition" => {
                self.request("TriggerStudioModeTransition", None).await?;
            }
            "studio" => {
                self.request("SetStudioModeEnabled", Some(json!({ "studioModeEnabled": on.unwrap_or(!l.studio) }))).await?;
            }
            "stream" => self.toggle(on, "StartStream", "StopStream", l.stream.active).await?,
            "record" => self.toggle(on, "StartRecord", "StopRecord", l.record.active).await?,
            "recordPause" => {
                self.request(if l.record.paused { "ResumeRecord" } else { "PauseRecord" }, None).await?;
            }
            "replay" => self.toggle(on, "StartReplayBuffer", "StopReplayBuffer", l.replay.active).await?,
            "replaySave" => {
                self.request("SaveReplayBuffer", None).await?;
            }
            "vcam" => self.toggle(on, "StartVirtualCam", "StopVirtualCam", l.vcam.active).await?,
            "mute" => {
                let name = s(c, "name");
                let cur = l.inputs.iter().find(|x| x.name == name).map(|x| x.muted).unwrap_or(false);
                let muted = on.unwrap_or(!cur);
                self.request("SetInputMute", Some(json!({ "inputName": name, "inputMuted": muted }))).await?;
                let hit = self.with_live(|l| l.inputs.iter_mut().find(|x| x.name == name).map(|x| x.muted = muted).is_some());
                if hit {
                    self.live_changed(false);
                }
            }
            "volume" => {
                let name = s(c, "name");
                let v = c.get("v").and_then(crate::util::num).unwrap_or(0.0).clamp(0.0, 1.0);
                self.request("SetInputVolume", Some(json!({ "inputName": name, "inputVolumeMul": v }))).await?;
                self.with_live(|l| {
                    if let Some(x) = l.inputs.iter_mut().find(|x| x.name == name) {
                        x.vol = v;
                    }
                });
            }
            "item" => {
                let id = c.get("id").and_then(crate::util::num).unwrap_or(f64::NAN) as i64;
                let cur = l.items.iter().find(|x| x.id == id).map(|x| x.enabled).unwrap_or(false);
                let want = on.unwrap_or(!cur);
                self.request(
                    "SetSceneItemEnabled",
                    Some(json!({ "sceneName": l.program, "sceneItemId": id, "sceneItemEnabled": want })),
                )
                .await?;
                let hit = self.with_live(|l| l.items.iter_mut().find(|x| x.id == id).map(|x| x.enabled = want).is_some());
                if hit {
                    self.live_changed(false);
                }
            }
            "itemByName" => {
                // Deck buttons store scene + source names (ids differ per scene).
                let scene = Some(s(c, "scene")).filter(|x| !x.is_empty()).unwrap_or(l.program.clone());
                let r = self.request("GetSceneItemId", Some(json!({ "sceneName": scene, "sourceName": s(c, "source") }))).await?;
                let id = i(&r, "sceneItemId");
                let want = match on {
                    Some(o) => o,
                    None => {
                        let cur = self.request("GetSceneItemEnabled", Some(json!({ "sceneName": scene, "sceneItemId": id }))).await?;
                        !b(&cur, "sceneItemEnabled")
                    }
                };
                self.request("SetSceneItemEnabled", Some(json!({ "sceneName": scene, "sceneItemId": id, "sceneItemEnabled": want })))
                    .await?;
                let hit = self.with_live(|l| {
                    scene == l.program && l.items.iter_mut().find(|x| x.id == id).map(|x| x.enabled = want).is_some()
                });
                if hit {
                    self.live_changed(false);
                }
            }
            "refresh" => self.refresh_all().await,
            _ => return Err("Perintah OBS tidak dikenal".into()),
        }
        Ok(())
    }

    /// Source names of any scene (for the deck editor).
    pub async fn scene_sources(&self, scene: &str) -> Vec<String> {
        let scene = if scene.is_empty() { self.with_live(|l| l.program.clone()) } else { scene.to_string() };
        match self.request("GetSceneItemList", Some(json!({ "sceneName": scene }))).await {
            Ok(r) => {
                let mut list: Vec<Value> = r.get("sceneItems").and_then(Value::as_array).cloned().unwrap_or_default();
                list.sort_by(|a, b| i(b, "sceneItemIndex").cmp(&i(a, "sceneItemIndex")));
                list.iter().map(|x| s(x, "sourceName")).collect()
            }
            Err(_) => vec![],
        }
    }

    pub async fn switch_scene(&self, scene: &str) {
        if !scene.is_empty() {
            let _ = self.request("SetCurrentProgramScene", Some(json!({ "sceneName": scene }))).await;
        }
    }

    pub async fn set_now_playing(&self, text: String) {
        let src = self.config().now_playing_source;
        {
            let mut g = self.inner.lock().unwrap();
            if src.is_empty() || g.last_text.as_deref() == Some(text.as_str()) {
                return;
            }
            g.last_text = Some(text.clone());
        }
        let _ = self.request("SetInputSettings", Some(json!({ "inputName": src, "inputSettings": { "text": text } }))).await;
    }
}

fn apply_stream(g: &mut Inner, s_: &Value) {
    let now = Instant::now();
    let bytes = i(s_, "outputBytes");
    let st = &mut g.live.stream;
    st.active = b(s_, "outputActive");
    st.reconnecting = b(s_, "outputReconnecting");
    st.time = (f(s_, "outputDuration") / 1000.0).round() as i64;
    let total = f(s_, "outputTotalFrames");
    st.dropped = if total > 0.0 { f(s_, "outputSkippedFrames") / total } else { 0.0 };
    if st.active {
        if let Some((prev, at)) = g.last_bytes {
            if bytes >= prev {
                let dt = now.duration_since(at).as_secs_f64();
                if dt > 0.2 {
                    st.kbps = (((bytes - prev) as f64 * 8.0) / 1000.0 / dt).round() as i64;
                }
            }
        }
        g.last_bytes = Some((bytes, now));
    } else {
        g.last_bytes = None;
        st.kbps = 0;
    }
}

fn apply_record(l: &mut Live, r: &Value) {
    l.record.active = b(r, "outputActive");
    l.record.paused = b(r, "outputPaused");
    l.record.time = (f(r, "outputDuration") / 1000.0).round() as i64;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stream_bitrate_from_byte_counter() {
        let mut g = Inner::default();
        apply_stream(&mut g, &json!({ "outputActive": true, "outputBytes": 0, "outputDuration": 1500 }));
        assert_eq!(g.live.stream.time, 2);
        g.last_bytes = Some((0, Instant::now() - Duration::from_secs(1)));
        apply_stream(&mut g, &json!({ "outputActive": true, "outputBytes": 750_000, "outputTotalFrames": 100, "outputSkippedFrames": 5 }));
        assert!((5900..=6100).contains(&g.live.stream.kbps), "{}", g.live.stream.kbps);
        assert_eq!(g.live.stream.dropped, 0.05);
        apply_stream(&mut g, &json!({ "outputActive": false }));
        assert_eq!(g.live.stream.kbps, 0);
        assert!(on_of(&json!({ "on": null })).is_none());
    }
}
