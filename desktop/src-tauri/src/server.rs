// Remote-control server: one HTTP server (web remote + upload) with a WebSocket
// endpoint on the same port, plus a UDP responder so phones can find this PC on
// the LAN. Connections from loopback (USB through `adb reverse`, or this PC) are
// trusted; everything else must present the 6-digit PIN.

use crate::core::Core;
use crate::util::{basename, js_string, str_or};
use axum::body::Body;
use axum::extract::ws::{CloseFrame, Message, WebSocket, WebSocketUpgrade};
use axum::extract::{ConnectInfo, Query, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::Router;
use futures_util::{SinkExt, StreamExt};
use http_body_util::BodyExt;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::mpsc;

pub const PROTOCOL_VERSION: u32 = 1;
const MAX_UPLOAD: usize = 100 * 1024 * 1024;
const DISCOVER_MSG: &str = "SBS_DISCOVER";

static REMOTE_HTML: &str = include_str!("../../src/web/remote.html");
static MANIFEST: &str = include_str!("../../src/web/manifest.json");
static DECK_JS: &str = include_str!("../../src/web/deck.js");
static DECK_CSS: &str = include_str!("../../src/web/deck.css");
static ICON: &[u8] = include_bytes!("../../src/web/icon.png");

pub struct Client {
    pub name: String,
    pub kind: String,
    pub usb: bool,
    pub tx: mpsc::UnboundedSender<Message>,
    pub alive: Arc<AtomicBool>,
}

pub fn hostname() -> String {
    gethostname::gethostname().to_string_lossy().into_owned()
}

/// LAN IPv4 addresses, best candidates first (real Wi-Fi/Ethernet before virtual adapters).
pub fn lan_addresses() -> Vec<Value> {
    let virt = ["vethernet", "virtualbox", "vmware", "hyper-v", "wsl", "docker", "loopback", "tailscale", "zerotier", "hamachi", "vpn"];
    let mut out: Vec<(i32, String, String)> = vec![];
    for (name, ip) in local_ip_address::list_afinet_netifas().unwrap_or_default() {
        let std::net::IpAddr::V4(v4) = ip else { continue };
        if v4.is_loopback() || v4.is_link_local() || v4.is_unspecified() {
            continue;
        }
        let n = name.to_lowercase();
        let addr = v4.to_string();
        let mut score = if virt.iter().any(|v| n.contains(v)) { 0 } else { 10 };
        if n.contains("wi-fi") || n.contains("wifi") || n.contains("wlan") || n.contains("wireless") {
            score += 3;
        }
        if n.contains("ethernet") {
            score += 2;
        }
        if addr.starts_with("192.168.") {
            score += 2;
        } else if addr.starts_with("10.") {
            score += 1;
        }
        if !out.iter().any(|o| o.2 == addr) {
            out.push((score, name, addr));
        }
    }
    out.sort_by(|a, b| b.0.cmp(&a.0));
    out.into_iter().map(|(score, name, address)| json!({ "name": name, "address": address, "score": score })).collect()
}

/// `{ t, ...obj }`
pub fn tagged(t: &str, obj: Value) -> Value {
    let mut m = serde_json::Map::new();
    m.insert("t".into(), json!(t));
    if let Value::Object(o) = obj {
        m.extend(o);
    }
    Value::Object(m)
}

pub async fn start(core: Arc<Core>) {
    let (port, discovery_port) = {
        let st = core.store.lock().unwrap();
        (st.settings().port, st.settings().discovery_port)
    };
    let app = Router::new()
        .route("/", get(remote_page))
        .route("/index.html", get(remote_page))
        .route("/manifest.json", get(|| async { ([(header::CONTENT_TYPE, "application/manifest+json")], MANIFEST) }))
        .route("/icon.png", get(|| async { ([(header::CONTENT_TYPE, "image/png")], ICON) }))
        .route("/deck.js", get(|| async { ([(header::CONTENT_TYPE, "text/javascript; charset=utf-8")], DECK_JS) }))
        .route("/deck.css", get(|| async { ([(header::CONTENT_TYPE, "text/css; charset=utf-8")], DECK_CSS) }))
        .route("/info", get(info))
        .route("/upload", post(upload))
        .route("/ws", get(ws_upgrade))
        .fallback(|| async { (StatusCode::NOT_FOUND, [(header::CONTENT_TYPE, "text/plain")], "Not found") })
        .layer(axum::middleware::map_response(|mut res: Response| async move {
            res.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
            res
        }))
        .with_state(core.clone());

    let err = match tokio::net::TcpListener::bind(("0.0.0.0", port)).await {
        Ok(listener) => {
            tokio::spawn(async move {
                let _ = axum::serve(listener, app.into_make_service_with_connect_info::<SocketAddr>()).await;
            });
            String::new()
        }
        Err(e) if e.kind() == std::io::ErrorKind::AddrInUse => format!("Port {port} sudah dipakai aplikasi lain"),
        Err(e) => e.to_string(),
    };
    *core.server.lock().unwrap() = (port, err);
    core.push_status();

    tokio::spawn(discovery(port, discovery_port));

    let hb = core.clone();
    tokio::spawn(async move {
        let mut iv = tokio::time::interval(Duration::from_secs(10));
        iv.tick().await;
        loop {
            iv.tick().await;
            heartbeat(&hb);
        }
    });
}

async fn discovery(port: u16, discovery_port: u16) {
    use socket2::{Domain, Protocol, Socket, Type};
    let make = || -> std::io::Result<tokio::net::UdpSocket> {
        let s = Socket::new(Domain::IPV4, Type::DGRAM, Some(Protocol::UDP))?;
        s.set_reuse_address(true)?;
        s.bind(&SocketAddr::from(([0, 0, 0, 0], discovery_port)).into())?;
        s.set_nonblocking(true)?;
        tokio::net::UdpSocket::from_std(s.into())
    };
    let Ok(sock) = make() else { return }; // discovery is best effort
    let reply = json!({ "t": "sbs", "name": hostname(), "port": port, "version": PROTOCOL_VERSION }).to_string();
    let mut buf = [0u8; 512];
    loop {
        match sock.recv_from(&mut buf).await {
            Ok((n, from)) => {
                if String::from_utf8_lossy(&buf[..n]).trim() == DISCOVER_MSG {
                    let _ = sock.send_to(reply.as_bytes(), from).await;
                }
            }
            // Windows reports ICMP "port unreachable" from an earlier reply as an error here.
            Err(_) => tokio::time::sleep(Duration::from_millis(50)).await,
        }
    }
}

fn heartbeat(core: &Arc<Core>) {
    let mut dropped = false;
    core.clients.lock().unwrap().retain(|_, c| {
        if !c.alive.swap(false, Ordering::SeqCst) {
            let _ = c.tx.send(Message::Close(None));
            dropped = true;
            return false;
        }
        let _ = c.tx.send(Message::Ping(Default::default()));
        true
    });
    if dropped {
        core.push_status();
    }
}

async fn remote_page() -> impl IntoResponse {
    ([(header::CONTENT_TYPE, "text/html; charset=utf-8")], REMOTE_HTML)
}

async fn info(State(core): State<Arc<Core>>) -> impl IntoResponse {
    let port = core.server.lock().unwrap().0;
    axum::Json(json!({
        "t": "sbs", "name": hostname(), "port": port, "version": PROTOCOL_VERSION,
        "app": core.app.package_info().version.to_string(),
    }))
}

fn json_reply(code: StatusCode, v: Value) -> Response {
    (code, axum::Json(v)).into_response()
}

async fn upload(
    State(core): State<Arc<Core>>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(q): Query<HashMap<String, String>>,
    headers: HeaderMap,
    body: Body,
) -> Response {
    let hdr = |k: &str| headers.get(k).and_then(|v| v.to_str().ok()).filter(|s| !s.is_empty()).map(str::to_string);
    let pin = hdr("x-pin").or_else(|| q.get("pin").cloned());
    if !core.authorized(&addr, pin.as_deref()) {
        return json_reply(StatusCode::UNAUTHORIZED, json!({ "ok": false, "error": "PIN salah" }));
    }
    let raw_name = q.get("name").filter(|s| !s.is_empty()).cloned().or_else(|| hdr("x-filename")).unwrap_or_else(|| "upload.mp3".into());
    let name = basename(&raw_name).to_string();
    let bank = q.get("bank").cloned().unwrap_or_default();
    let bytes = match http_body_util::Limited::new(body, MAX_UPLOAD).collect().await {
        Ok(c) => c.to_bytes(),
        Err(e) if e.downcast_ref::<http_body_util::LengthLimitError>().is_some() => {
            return json_reply(StatusCode::PAYLOAD_TOO_LARGE, json!({ "ok": false, "error": "File terlalu besar (maks 100 MB)" }))
        }
        Err(e) => return json_reply(StatusCode::BAD_REQUEST, json!({ "ok": false, "error": e.to_string() })),
    };
    match core.import_upload(&bytes, &name, &bank) {
        Ok(s) => json_reply(StatusCode::OK, json!({ "ok": true, "id": s.id, "name": s.name })),
        Err(e) => json_reply(StatusCode::BAD_REQUEST, json!({ "ok": false, "error": e })),
    }
}

async fn ws_upgrade(
    ws: WebSocketUpgrade,
    State(core): State<Arc<Core>>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
) -> Response {
    ws.max_message_size(1024 * 1024).on_upgrade(move |socket| client_loop(core, socket, addr))
}

fn send(tx: &mpsc::UnboundedSender<Message>, v: &Value) {
    let _ = tx.send(Message::Text(v.to_string().into()));
}

fn close(tx: &mpsc::UnboundedSender<Message>, code: u16, reason: &'static str) {
    let _ = tx.send(Message::Close(Some(CloseFrame { code, reason: reason.into() })));
}

async fn client_loop(core: Arc<Core>, socket: WebSocket, addr: SocketAddr) {
    let (mut sink, mut stream) = socket.split();
    let (tx, mut rx) = mpsc::unbounded_channel::<Message>();
    tokio::spawn(async move {
        while let Some(m) = rx.recv().await {
            let is_close = matches!(m, Message::Close(_));
            if sink.send(m).await.is_err() || is_close {
                break;
            }
        }
    });
    let loopback = addr.ip().is_loopback();
    let alive = Arc::new(AtomicBool::new(true));
    let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
    let mut id: Option<u64> = None;

    loop {
        let next = if id.is_none() {
            match tokio::time::timeout_at(deadline, stream.next()).await {
                Ok(n) => n,
                Err(_) => {
                    close(&tx, 4001, "hello timeout");
                    break;
                }
            }
        } else {
            stream.next().await
        };
        let msg = match next {
            Some(Ok(m)) => m,
            _ => break,
        };
        let text = match msg {
            Message::Text(t) => t.to_string(),
            Message::Pong(_) => {
                alive.store(true, Ordering::SeqCst);
                continue;
            }
            Message::Close(_) => break,
            _ => continue,
        };
        let Ok(msg) = serde_json::from_str::<Value>(&text) else { continue };
        let Some(t) = msg.get("t").and_then(Value::as_str) else { continue };

        if id.is_none() {
            if t != "hello" {
                continue;
            }
            let pin = msg.get("pin").filter(|v| !v.is_null()).map(js_string);
            if !core.authorized(&addr, pin.as_deref()) {
                send(&tx, &json!({ "t": "error", "code": "bad_pin", "message": "PIN salah" }));
                tokio::time::sleep(Duration::from_millis(50)).await;
                close(&tx, 4003, "bad pin");
                break;
            }
            let cid = core.next_client.fetch_add(1, Ordering::SeqCst);
            core.clients.lock().unwrap().insert(
                cid,
                Client {
                    name: str_or(msg.get("name"), "Remote", 40),
                    kind: str_or(msg.get("client"), "unknown", 20),
                    usb: loopback,
                    tx: tx.clone(),
                    alive: alive.clone(),
                },
            );
            id = Some(cid);
            send(
                &tx,
                &json!({ "t": "welcome", "server": hostname(), "version": PROTOCOL_VERSION, "usb": loopback, "features": ["obs", "deck", "sys", "discord"] }),
            );
            for v in core.welcome_messages() {
                send(&tx, &v);
            }
            core.push_status();
            continue;
        }

        if t == "ping" {
            send(&tx, &json!({ "t": "pong", "ts": msg.get("ts").cloned().unwrap_or(Value::Null) }));
            continue;
        }
        let reply_tx = tx.clone();
        core.on_remote_command(msg, Box::new(move |v| send(&reply_tx, &v)));
    }

    if let Some(cid) = id {
        if core.clients.lock().unwrap().remove(&cid).is_some() {
            core.push_status();
        }
    }
}
