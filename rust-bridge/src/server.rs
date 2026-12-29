use crate::lyrics::{self, FetchLyricsRequest};
use crate::media::{self, NowPlaying};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::io::{ErrorKind, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tungstenite::handshake::server::{Request as WsRequest, Response as WsResponse};
use tungstenite::{accept_hdr, Error as WsError, Message};
use url::Url;

const MAX_HEADER_BYTES: usize = 16 * 1024;
const MAX_BODY_BYTES: usize = 256 * 1024;
const MAX_WS_FRAME_BYTES: usize = 64 * 1024;
const MAX_POSITION_MS: u64 = 3_600_000;

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn timing_safe_eq(a: &str, b: &str) -> bool {
    let ab = a.as_bytes();
    let bb = b.as_bytes();
    if ab.len() != bb.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in ab.iter().zip(bb.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

#[derive(Clone)]
struct LiveState {
    title: String,
    artist: String,
    album: Option<String>,
    position_ms: u64,
    duration_ms: u64,
    is_playing: bool,
    source: String,
    status: String,
    updated_at: u64,
    raw_lyrics: Option<Value>,
    error: Option<String>,
}

impl LiveState {
    fn idle() -> Self {
        Self {
            title: String::new(),
            artist: String::new(),
            album: None,
            position_ms: 0,
            duration_ms: 0,
            is_playing: false,
            source: "Rust standalone server".to_string(),
            status: "idle".to_string(),
            updated_at: now_ms(),
            raw_lyrics: None,
            error: None,
        }
    }

    fn to_json(&self) -> Value {
        json!({
            "title": self.title,
            "artist": self.artist,
            "album": self.album,
            "positionMs": self.position_ms,
            "durationMs": self.duration_ms,
            "isPlaying": self.is_playing,
            "source": self.source,
            "status": self.status,
            "updatedAt": self.updated_at,
            "track": Value::Null,
            "rawLyrics": self.raw_lyrics,
            "error": self.error,
        })
    }
}

struct SharedState {
    live: Mutex<LiveState>,
    fetch_seq: AtomicU64,
    clients: Mutex<Vec<Sender<String>>>,
    agent: ureq::Agent,
    site_dir: Option<PathBuf>,
    optional_token: Option<String>,
    force_sync: AtomicBool,
    watcher_active: AtomicBool,
}

impl SharedState {
    fn verify_token(&self, candidate: &str) -> bool {
        match self.optional_token.as_deref() {
            None => true,
            Some(expected) if expected.is_empty() => true,
            Some(expected) => timing_safe_eq(candidate.trim(), expected),
        }
    }

    fn presence_json(&self) -> Value {
        let viewers = self
            .clients
            .lock()
            .map(|list| list.len())
            .unwrap_or(0);
        let bridge_connected = self.watcher_active.load(Ordering::Relaxed);
        json!({
            "bridgeConnected": bridge_connected,
            "bridgeCount": if bridge_connected { 1 } else { 0 },
            "viewerCount": viewers,
        })
    }

    fn broadcast(&self, text: String) {
        if let Ok(mut list) = self.clients.lock() {
            list.retain(|tx| tx.send(text.clone()).is_ok());
        }
    }

    fn broadcast_state(&self, state: &LiveState) {
        let msg = json!({
            "type": "track",
            "state": state.to_json(),
            "presence": self.presence_json(),
        })
        .to_string();
        self.broadcast(msg);
    }

    fn broadcast_position(&self, position_ms: u64, is_playing: bool) {
        let msg = json!({
            "type": "position",
            "positionMs": position_ms,
            "isPlaying": is_playing,
            "updatedAt": now_ms(),
        })
        .to_string();
        self.broadcast(msg);
    }

    fn broadcast_presence(&self) {
        let mut payload = self.presence_json();
        if let Some(obj) = payload.as_object_mut() {
            obj.insert("type".to_string(), json!("presence"));
        }
        self.broadcast(payload.to_string());
    }

    fn snapshot_live(&self) -> LiveState {
        self.live
            .lock()
            .map(|g| g.clone())
            .unwrap_or_else(|_| LiveState::idle())
    }
}

fn clamp_pos(ms: u64) -> u64 {
    ms.min(MAX_POSITION_MS)
}

fn truncate_str(s: &str, max_chars: usize) -> String {
    s.trim().chars().take(max_chars).collect()
}

fn apply_incoming_track(state: &Arc<SharedState>, incoming: NowPlaying) -> (LiveState, bool) {
    let title = truncate_str(&incoming.title, 160);
    let artist = truncate_str(&incoming.artist, 160);
    let album = incoming
        .album
        .as_deref()
        .map(|a| truncate_str(a, 140))
        .filter(|a| !a.is_empty());
    let position_ms = clamp_pos(incoming.position_ms);
    let duration_ms = incoming.duration_ms.map(clamp_pos).filter(|d| *d > 0);
    let is_playing = incoming.is_playing;
    let source = {
        let s = truncate_str(&incoming.source, 60);
        if s.is_empty() {
            "Rust Bridge".to_string()
        } else {
            s
        }
    };

    if title.is_empty() {
        return (state.snapshot_live(), false);
    }

    let (same_song, has_lyrics, snapshot) = {
        let mut guard = state.live.lock().unwrap_or_else(|e| e.into_inner());
        let same = !guard.title.is_empty()
            && guard.title.eq_ignore_ascii_case(&title)
            && guard.artist.eq_ignore_ascii_case(&artist);
        if same {
            guard.position_ms = position_ms;
            if let Some(d) = duration_ms {
                guard.duration_ms = d;
            }
            guard.is_playing = is_playing;
            guard.source = source.clone();
            guard.updated_at = now_ms();
            (true, guard.raw_lyrics.is_some(), guard.clone())
        } else {
            guard.title = title.clone();
            guard.artist = artist.clone();
            guard.album = album.clone();
            guard.position_ms = position_ms;
            guard.duration_ms = duration_ms.unwrap_or(180_000);
            guard.is_playing = is_playing;
            guard.source = source.clone();
            guard.status = "fetching".to_string();
            guard.updated_at = now_ms();
            guard.raw_lyrics = None;
            guard.error = None;
            (false, false, guard.clone())
        }
    };

    if same_song {
        if has_lyrics {
            state.broadcast_position(position_ms, is_playing);
        } else {
            state.broadcast_state(&snapshot);
        }
        return (snapshot, false);
    }

    // New song: broadcast immediate "fetching" state and fetch raw lyrics asynchronously
    state.broadcast_state(&snapshot);
    let seq = state.fetch_seq.fetch_add(1, Ordering::SeqCst) + 1;
    let state_bg = Arc::clone(state);
    thread::spawn(move || {
        let req = FetchLyricsRequest {
            title: title.clone(),
            artist: artist.clone(),
            album: album.clone(),
            duration_ms,
            ..Default::default()
        };
        let fetched = lyrics::fetch_raw_lyrics(&state_bg.agent, &req);

        if state_bg.fetch_seq.load(Ordering::SeqCst) != seq {
            return; // superseded by a newer song
        }

        let updated = {
            let mut guard = state_bg.live.lock().unwrap_or_else(|e| e.into_inner());
            let elapsed = if guard.is_playing {
                now_ms().saturating_sub(guard.updated_at)
            } else {
                0
            };
            if let Some(raw) = fetched {
                let dur = raw
                    .get("durationMs")
                    .and_then(Value::as_u64)
                    .unwrap_or(guard.duration_ms.max(180_000));
                if let Some(a) = raw
                    .get("artist")
                    .and_then(Value::as_str)
                    .filter(|s| !s.trim().is_empty())
                {
                    guard.artist = a.to_string();
                }
                if let Some(al) = raw
                    .get("album")
                    .and_then(Value::as_str)
                    .filter(|s| !s.trim().is_empty())
                {
                    guard.album = Some(al.to_string());
                }
                guard.duration_ms = dur;
                guard.position_ms = guard.position_ms.saturating_add(elapsed).min(dur);
                guard.status = "ready".to_string();
                guard.raw_lyrics = Some(raw);
                guard.error = None;
                guard.updated_at = now_ms();
            } else {
                guard.status = "error".to_string();
                guard.raw_lyrics = None;
                guard.error = Some(if artist.is_empty() {
                    format!("No synced lyrics found for \"{title}\".")
                } else {
                    format!("No synced lyrics found for \"{title}\" by {artist}.")
                });
                guard.updated_at = now_ms();
            }
            guard.clone()
        };

        state_bg.broadcast_state(&updated);
    });

    (snapshot, true)
}

fn is_valid_command(action: &str) -> bool {
    matches!(
        action,
        "play" | "pause" | "toggle" | "next" | "previous" | "seek"
    )
}

fn execute_and_sync_command(state: &Arc<SharedState>, action: &str, position_ms: Option<u64>) -> bool {
    if !is_valid_command(action) {
        return false;
    }
    let clamped_pos = position_ms.map(clamp_pos);
    // Optimistically reflect state immediately in UI
    let (sync_pos, sync_playing) = {
        let mut guard = state.live.lock().unwrap_or_else(|e| e.into_inner());
        match action {
            "play" => {
                guard.is_playing = true;
                guard.updated_at = now_ms();
            }
            "pause" => {
                guard.is_playing = false;
                guard.updated_at = now_ms();
            }
            "toggle" => {
                guard.is_playing = !guard.is_playing;
                guard.updated_at = now_ms();
            }
            "seek" => {
                if let Some(ms) = clamped_pos {
                    guard.position_ms = ms;
                    guard.updated_at = now_ms();
                }
            }
            _ => {}
        }
        (guard.position_ms, guard.is_playing)
    };
    state.broadcast_position(sync_pos, sync_playing);

    let ok = media::execute_command(action, clamped_pos);
    state.force_sync.store(true, Ordering::Relaxed);
    ok
}

fn spawn_media_watcher(state: Arc<SharedState>, poll_every: Duration) {
    state.watcher_active.store(true, Ordering::Relaxed);
    thread::spawn(move || {
        let mut last_key = String::new();
        let mut last_playing = false;
        let mut last_pos_ms = 0u64;
        let mut last_raw_pos_ms = 0u64;
        let mut last_pos_at = Instant::now();
        let mut last_pos_push = Instant::now() - Duration::from_secs(10);

        loop {
            if let Some(current) = media::detect_now_playing() {
                let key = format!("{}|{}", current.title, current.artist);
                let forced = state.force_sync.swap(false, Ordering::Relaxed);
                let changed = forced || key != last_key || current.is_playing != last_playing;
                let cur_pos = clamp_pos(current.position_ms);

                if changed {
                    println!(
                        "[{}] {} — {} ({})",
                        if current.is_playing { "PLAY" } else { "PAUSE" },
                        current.title,
                        current.artist,
                        current.source
                    );
                    last_key = key;
                    last_playing = current.is_playing;
                    last_pos_ms = cur_pos;
                    last_raw_pos_ms = cur_pos;
                    last_pos_at = Instant::now();
                    last_pos_push = Instant::now();
                    let _ = apply_incoming_track(&state, current);
                } else {
                    // Only treat position as a real jump/sync when the player actually moved it
                    let raw_changed = cur_pos.abs_diff(last_raw_pos_ms) > 400;
                    let expected_pos = if current.is_playing {
                        last_pos_ms.saturating_add(last_pos_at.elapsed().as_millis() as u64)
                    } else {
                        last_pos_ms
                    };
                    let drift = cur_pos.abs_diff(expected_pos);
                    let jumped = raw_changed
                        && if current.is_playing { drift > 1500 } else { drift > 600 };
                    let periodic =
                        current.is_playing && raw_changed && last_pos_push.elapsed() >= Duration::from_secs(2);

                    if jumped || periodic {
                        {
                            let mut guard = state.live.lock().unwrap_or_else(|e| e.into_inner());
                            guard.position_ms = cur_pos;
                            guard.is_playing = current.is_playing;
                            guard.updated_at = now_ms();
                        }
                        state.broadcast_position(cur_pos, current.is_playing);
                        last_pos_ms = cur_pos;
                        last_raw_pos_ms = cur_pos;
                        last_pos_at = Instant::now();
                        last_pos_push = Instant::now();
                    }
                }
            } else {
                state.force_sync.store(false, Ordering::Relaxed);
            }

            thread::sleep(poll_every);
        }
    });
}

fn find_header_end(buf: &[u8]) -> Option<usize> {
    buf.windows(4).position(|w| w == b"\r\n\r\n").map(|p| p + 4)
}

fn parse_headers(raw_head: &str) -> (String, String, HashMap<String, String>) {
    let mut lines = raw_head.split("\r\n");
    let req_line = lines.next().unwrap_or("");
    let mut parts = req_line.split_whitespace();
    let method = parts.next().unwrap_or("").to_uppercase();
    let target = parts.next().unwrap_or("/").to_string();

    let mut headers = HashMap::new();
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_string());
        }
    }
    (method, target, headers)
}

fn write_http_response(
    stream: &mut TcpStream,
    status: u16,
    reason: &str,
    content_type: &str,
    body: &[u8],
    extra_headers: &[(&str, &str)],
) {
    let mut head = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n",
        body.len()
    );
    for (k, v) in extra_headers {
        head.push_str(&format!("{k}: {v}\r\n"));
    }
    head.push_str("\r\n");
    let _ = stream.write_all(head.as_bytes());
    if !body.is_empty() {
        let _ = stream.write_all(body);
    }
    let _ = stream.flush();
}

fn write_json(stream: &mut TcpStream, status: u16, reason: &str, value: &Value) {
    let body = value.to_string();
    write_http_response(
        stream,
        status,
        reason,
        "application/json; charset=utf-8",
        body.as_bytes(),
        &[("Cache-Control", "no-store")],
    );
}

fn status_reason(code: u16) -> &'static str {
    match code {
        200 => "OK",
        202 => "Accepted",
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        413 => "Payload Too Large",
        415 => "Unsupported Media Type",
        500 => "Internal Server Error",
        502 => "Bad Gateway",
        _ => "OK",
    }
}

fn mime_for_path(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .as_deref()
    {
        Some("html") => "text/html; charset=utf-8",
        Some("js") | Some("mjs") => "application/javascript; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("json") => "application/json; charset=utf-8",
        Some("svg") => "image/svg+xml",
        Some("png") => "image/png",
        Some("jpg") | Some("jpeg") => "image/jpeg",
        Some("webp") => "image/webp",
        Some("ico") => "image/x-icon",
        Some("woff2") => "font/woff2",
        Some("woff") => "font/woff",
        Some("wasm") => "application/wasm",
        Some("txt") => "text/plain; charset=utf-8",
        Some("webmanifest") => "application/manifest+json",
        _ => "application/octet-stream",
    }
}

fn serve_static(stream: &mut TcpStream, site_dir: Option<&Path>, raw_path: &str) {
    let Some(root) = site_dir else {
        let msg = b"<!doctype html><html><body style='background:#03050c;color:#e2e8f0;font-family:system-ui;padding:48px'><h1>Lyricframe Rust Server Running</h1><p>Unzip <strong>site.zip</strong> into a folder named <code>site</code> next to <code>lyricframe-bridge.exe</code>, then refresh this page.</p><p>API and WebSocket at <code>/ws/live</code> are already active.</p></body></html>";
        write_http_response(
            stream,
            200,
            "OK",
            "text/html; charset=utf-8",
            msg,
            &[("Cache-Control", "no-store")],
        );
        return;
    };

    if raw_path.contains('\0') {
        write_json(stream, 400, "Bad Request", &json!({ "error": "Invalid path." }));
        return;
    }

    let decoded = percent_encoding::percent_decode_str(raw_path)
        .decode_utf8_lossy()
        .to_string();
    if decoded.contains('\0') {
        write_json(stream, 400, "Bad Request", &json!({ "error": "Invalid path." }));
        return;
    }

    let rel_str = decoded.trim_start_matches('/');
    let mut candidate = root.to_path_buf();
    for comp in Path::new(rel_str).components() {
        match comp {
            Component::Normal(seg) => candidate.push(seg),
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                write_json(stream, 403, "Forbidden", &json!({ "error": "Path not allowed." }));
                return;
            }
        }
    }

    // Resolve file or SPA fallback to index.html for extension-less routes like /live
    let target_file = if candidate.is_file() {
        candidate
    } else if Path::new(rel_str).extension().is_none() {
        root.join("index.html")
    } else {
        write_json(stream, 404, "Not Found", &json!({ "error": "File not found." }));
        return;
    };

    let Ok(canonical_root) = fs::canonicalize(root) else {
        write_json(stream, 500, "Internal Server Error", &json!({ "error": "Site folder unavailable." }));
        return;
    };
    let Ok(canonical_file) = fs::canonicalize(&target_file) else {
        write_json(stream, 404, "Not Found", &json!({ "error": "File not found." }));
        return;
    };
    if !canonical_file.starts_with(&canonical_root) {
        write_json(stream, 403, "Forbidden", &json!({ "error": "Access denied." }));
        return;
    }

    match fs::read(&canonical_file) {
        Ok(bytes) => {
            let ct = mime_for_path(&canonical_file);
            let cache = if canonical_file.file_name().and_then(|n| n.to_str()) == Some("index.html") {
                "no-cache"
            } else {
                "public, max-age=3600"
            };
            write_http_response(
                stream,
                200,
                "OK",
                ct,
                &bytes,
                &[("Cache-Control", cache)],
            );
        }
        Err(_) => {
            write_json(stream, 404, "Not Found", &json!({ "error": "File not found." }));
        }
    }
}

fn parse_query_params(raw_target: &str) -> (String, HashMap<String, String>) {
    let fake = format!("http://localhost{raw_target}");
    if let Ok(parsed) = Url::parse(&fake) {
        let params: HashMap<String, String> = parsed
            .query_pairs()
            .map(|(k, v)| (k.into_owned(), v.into_owned()))
            .collect();
        (parsed.path().to_string(), params)
    } else {
        let (p, _) = raw_target.split_once('?').unwrap_or((raw_target, ""));
        (p.to_string(), HashMap::new())
    }
}

fn handle_ws_connection(
    stream: TcpStream,
    state: Arc<SharedState>,
    is_bridge: bool,
) {
    let _ = stream.set_read_timeout(Some(Duration::from_millis(80)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));

    let ws_result = accept_hdr(stream, |_req: &WsRequest, resp: WsResponse| Ok(resp));
    let Ok(mut ws) = ws_result else {
        return;
    };

    let (tx, rx): (Sender<String>, Receiver<String>) = mpsc::channel();
    if let Ok(mut clients) = state.clients.lock() {
        clients.push(tx);
    }

    // Send initial full state snapshot immediately on connect
    let initial = json!({
        "type": "state",
        "state": state.snapshot_live().to_json(),
        "presence": state.presence_json(),
    })
    .to_string();
    let _ = ws.send(Message::Text(initial));
    state.broadcast_presence();

    let mut last_ping = Instant::now();
    'ws: loop {
        // 1. Flush any queued outbound broadcast frames first
        while let Ok(out) = rx.try_recv() {
            if ws.send(Message::Text(out)).is_err() {
                break 'ws;
            }
        }

        // 2. Read incoming client messages without blocking outbound broadcasts
        match ws.read() {
            Ok(Message::Text(text)) => {
                if text.len() > MAX_WS_FRAME_BYTES {
                    let _ = ws.send(Message::Text(
                        json!({ "type": "error", "error": "Frame too large." }).to_string(),
                    ));
                    continue;
                }
                let Ok(val) = serde_json::from_str::<Value>(&text) else {
                    let _ = ws.send(Message::Text(
                        json!({ "type": "error", "error": "Invalid JSON frame." }).to_string(),
                    ));
                    continue;
                };
                let msg_type = val.get("type").and_then(Value::as_str).unwrap_or("");
                match msg_type {
                    "ping" => {
                        let _ = ws.send(Message::Text(
                            json!({ "type": "pong", "ts": now_ms() }).to_string(),
                        ));
                    }
                    "request_sync" => {
                        state.force_sync.store(true, Ordering::Relaxed);
                        let snap = json!({
                            "type": "state",
                            "state": state.snapshot_live().to_json(),
                            "presence": state.presence_json(),
                        })
                        .to_string();
                        let _ = ws.send(Message::Text(snap));
                    }
                    "command" => {
                        let action = val.get("action").and_then(Value::as_str).unwrap_or("");
                        let pos = val.get("positionMs").and_then(Value::as_u64);
                        if !is_valid_command(action) {
                            let _ = ws.send(Message::Text(
                                json!({ "type": "error", "error": "Unsupported command." })
                                    .to_string(),
                            ));
                        } else {
                            let ok = execute_and_sync_command(&state, action, pos);
                            let _ = ws.send(Message::Text(
                                json!({
                                    "type": "command_ack",
                                    "ok": true,
                                    "action": action,
                                    "delivered": if ok { 1 } else { 0 },
                                })
                                .to_string(),
                            ));
                        }
                    }
                    "track_update" if is_bridge => {
                        let title = val
                            .get("title")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .trim()
                            .to_string();
                        if !title.is_empty() {
                            let np = NowPlaying {
                                title,
                                artist: val
                                    .get("artist")
                                    .and_then(Value::as_str)
                                    .unwrap_or("")
                                    .to_string(),
                                album: val
                                    .get("album")
                                    .and_then(Value::as_str)
                                    .map(str::to_string),
                                position_ms: val
                                    .get("positionMs")
                                    .and_then(Value::as_u64)
                                    .unwrap_or(0),
                                duration_ms: val.get("durationMs").and_then(Value::as_u64),
                                is_playing: val
                                    .get("isPlaying")
                                    .and_then(Value::as_bool)
                                    .unwrap_or(true),
                                source: val
                                    .get("source")
                                    .and_then(Value::as_str)
                                    .unwrap_or("Rust WS Bridge")
                                    .to_string(),
                            };
                            let (_st, queued) = apply_incoming_track(&state, np);
                            let _ = ws.send(Message::Text(
                                json!({ "type": "ack", "ok": true, "queued": queued }).to_string(),
                            ));
                        }
                    }
                    "position_sync" if is_bridge => {
                        let pos = clamp_pos(
                            val.get("positionMs").and_then(Value::as_u64).unwrap_or(0),
                        );
                        let playing = val
                            .get("isPlaying")
                            .and_then(Value::as_bool)
                            .unwrap_or(true);
                        {
                            let mut guard = state.live.lock().unwrap_or_else(|e| e.into_inner());
                            guard.position_ms = pos;
                            guard.is_playing = playing;
                            guard.updated_at = now_ms();
                        }
                        state.broadcast_position(pos, playing);
                    }
                    _ => {}
                }
            }
            Ok(Message::Ping(bytes)) => {
                let _ = ws.send(Message::Pong(bytes));
            }
            Ok(Message::Close(_)) => break,
            Ok(_) => {}
            Err(WsError::Io(ref err))
                if err.kind() == ErrorKind::WouldBlock || err.kind() == ErrorKind::TimedOut =>
            {
                // Normal poll slice timeout
            }
            Err(_) => break,
        }

        if last_ping.elapsed() >= Duration::from_secs(25) {
            last_ping = Instant::now();
            if ws.send(Message::Ping(Vec::new())).is_err() {
                break;
            }
        }
    }

    drop(rx);
    state.broadcast_presence();
}

fn handle_connection(mut stream: TcpStream, state: Arc<SharedState>) {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(10)));

    // Peek header first so WebSocket upgrades hand the untouched TcpStream to tungstenite
    let mut peek_buf = vec![0u8; MAX_HEADER_BYTES];
    let mut peek_len = 0usize;
    for _ in 0..20 {
        match stream.peek(&mut peek_buf) {
            Ok(0) => return,
            Ok(n) => {
                peek_len = n;
                if find_header_end(&peek_buf[..n]).is_some() || n >= MAX_HEADER_BYTES {
                    break;
                }
                thread::sleep(Duration::from_millis(12));
            }
            Err(ref e) if e.kind() == ErrorKind::WouldBlock || e.kind() == ErrorKind::TimedOut => {
                return;
            }
            Err(_) => return,
        }
    }

    if peek_len == 0 {
        return;
    }

    if let Some(head_end) = find_header_end(&peek_buf[..peek_len]) {
        let head_str = String::from_utf8_lossy(&peek_buf[..head_end - 4]);
        let (method, target, headers) = parse_headers(&head_str);
        let (pathname, query) = parse_query_params(&target);
        let is_ws = method == "GET"
            && pathname == "/ws/live"
            && headers
                .get("upgrade")
                .map(|v| v.eq_ignore_ascii_case("websocket"))
                .unwrap_or(false);

        if is_ws {
            let is_bridge = query.get("role").map(String::as_str) == Some("bridge");
            if is_bridge {
                let bearer = headers
                    .get("authorization")
                    .and_then(|v| v.strip_prefix("Bearer "))
                    .or_else(|| query.get("token").map(String::as_str))
                    .unwrap_or("");
                if !state.verify_token(bearer) {
                    write_json(
                        &mut stream,
                        401,
                        "Unauthorized",
                        &json!({ "error": "Invalid or missing bridge token." }),
                    );
                    return;
                }
            }
            handle_ws_connection(stream, state, is_bridge);
            return;
        }
    }

    // Standard HTTP/1.1 request read
    let mut raw = Vec::with_capacity(4096);
    let mut temp = [0u8; 4096];
    let head_end = loop {
        match stream.read(&mut temp) {
            Ok(0) => return,
            Ok(n) => {
                raw.extend_from_slice(&temp[..n]);
                if let Some(end) = find_header_end(&raw) {
                    break end;
                }
                if raw.len() > MAX_HEADER_BYTES {
                    write_json(
                        &mut stream,
                        413,
                        "Payload Too Large",
                        &json!({ "error": "Request headers too large." }),
                    );
                    return;
                }
            }
            Err(_) => return,
        }
    };

    let head_str = String::from_utf8_lossy(&raw[..head_end - 4]).to_string();
    let (method, target, headers) = parse_headers(&head_str);
    let (pathname, query) = parse_query_params(&target);

    let content_length = headers
        .get("content-length")
        .and_then(|v| v.parse::<usize>().ok())
        .unwrap_or(0);
    if content_length > MAX_BODY_BYTES {
        write_json(
            &mut stream,
            413,
            "Payload Too Large",
            &json!({ "error": "Request body exceeds 256 KB limit." }),
        );
        return;
    }

    let mut body = raw[head_end..].to_vec();
    while body.len() < content_length {
        match stream.read(&mut temp) {
            Ok(0) => break,
            Ok(n) => body.extend_from_slice(&temp[..n]),
            Err(_) => return,
        }
    }
    body.truncate(content_length);

    match (method.as_str(), pathname.as_str()) {
        ("GET", "/api/health") => {
            let mut resp = state.presence_json();
            if let Some(obj) = resp.as_object_mut() {
                obj.insert("ok".into(), json!(true));
                obj.insert("runtime".into(), json!("rust-standalone"));
                obj.insert("aiAvailable".into(), json!(false));
                obj.insert("siteServing".into(), json!(state.site_dir.is_some()));
            }
            write_json(&mut stream, 200, "OK", &resp);
        }
        ("GET", "/api/live/current") => {
            write_json(&mut stream, 200, "OK", &state.snapshot_live().to_json());
        }
        ("POST", "/api/live/update") => {
            let bearer = headers
                .get("authorization")
                .and_then(|v| v.strip_prefix("Bearer "))
                .unwrap_or("");
            if !state.verify_token(bearer) {
                write_json(
                    &mut stream,
                    401,
                    "Unauthorized",
                    &json!({ "error": "Invalid or missing bridge token." }),
                );
                return;
            }
            let Ok(val) = serde_json::from_slice::<Value>(&body) else {
                write_json(&mut stream, 400, "Bad Request", &json!({ "error": "Invalid JSON body." }));
                return;
            };
            let title = val
                .get("title")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .to_string();
            if title.is_empty() {
                write_json(
                    &mut stream,
                    400,
                    "Bad Request",
                    &json!({ "error": "Field \"title\" is required." }),
                );
                return;
            }
            let np = NowPlaying {
                title,
                artist: val
                    .get("artist")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
                album: val
                    .get("album")
                    .and_then(Value::as_str)
                    .map(str::to_string),
                position_ms: val
                    .get("positionMs")
                    .and_then(Value::as_u64)
                    .unwrap_or(0),
                duration_ms: val.get("durationMs").and_then(Value::as_u64),
                is_playing: val
                    .get("isPlaying")
                    .and_then(Value::as_bool)
                    .unwrap_or(true),
                source: val
                    .get("source")
                    .and_then(Value::as_str)
                    .unwrap_or("Local Push")
                    .to_string(),
            };
            let (updated, queued) = apply_incoming_track(&state, np);
            let status = if queued { 202 } else { 200 };
            write_json(
                &mut stream,
                status,
                status_reason(status),
                &json!({
                    "ok": true,
                    "queued": queued,
                    "state": updated.to_json(),
                    "presence": state.presence_json(),
                }),
            );
        }
        ("POST", "/api/live/command") => {
            let Ok(val) = serde_json::from_slice::<Value>(&body) else {
                write_json(&mut stream, 400, "Bad Request", &json!({ "error": "Invalid JSON body." }));
                return;
            };
            let action = val.get("action").and_then(Value::as_str).unwrap_or("");
            if !is_valid_command(action) {
                write_json(
                    &mut stream,
                    400,
                    "Bad Request",
                    &json!({ "error": "Unsupported playback command." }),
                );
                return;
            }
            let pos = val.get("positionMs").and_then(Value::as_u64);
            let ok = execute_and_sync_command(&state, action, pos);
            write_json(
                &mut stream,
                200,
                "OK",
                &json!({ "ok": true, "delivered": if ok { 1 } else { 0 } }),
            );
        }
        ("GET", "/api/lyrics/search") => {
            let q = query.get("q").map(String::as_str).unwrap_or("").trim();
            if q.is_empty() || q.len() > 140 {
                write_json(
                    &mut stream,
                    400,
                    "Bad Request",
                    &json!({ "error": "Please enter a valid song name (1–140 characters)." }),
                );
                return;
            }
            let resp = lyrics::search_songs(&state.agent, q);
            write_json(&mut stream, 200, "OK", &resp);
        }
        ("POST", "/api/lyrics/fetch") => {
            let Ok(val) = serde_json::from_slice::<Value>(&body) else {
                write_json(&mut stream, 400, "Bad Request", &json!({ "error": "Invalid JSON body." }));
                return;
            };
            let title = val
                .get("title")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .to_string();
            if title.is_empty() {
                write_json(
                    &mut stream,
                    400,
                    "Bad Request",
                    &json!({ "error": "Song title is required." }),
                );
                return;
            }
            let req = FetchLyricsRequest {
                title: title.clone(),
                artist: val
                    .get("artist")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
                album: val
                    .get("album")
                    .and_then(Value::as_str)
                    .map(str::to_string),
                duration_ms: val.get("durationMs").and_then(Value::as_u64),
                lrclib_id: val.get("lrclibId").and_then(Value::as_u64),
                netease_id: val.get("neteaseId").and_then(Value::as_u64),
                artwork_url: val
                    .get("artworkUrl")
                    .and_then(Value::as_str)
                    .map(str::to_string),
                preview_url: val
                    .get("previewUrl")
                    .and_then(Value::as_str)
                    .map(str::to_string),
            };
            match lyrics::fetch_raw_lyrics(&state.agent, &req) {
                Some(raw) => {
                    write_json(&mut stream, 200, "OK", &json!({ "rawLyrics": raw }));
                }
                None => {
                    write_json(
                        &mut stream,
                        404,
                        "Not Found",
                        &json!({
                            "error": format!("No lyrics found for \"{title}\". Try adding the artist name or paste custom lyrics.")
                        }),
                    );
                }
            }
        }
        ("GET", "/api/artwork-proxy") => {
            let raw_url = query.get("url").map(String::as_str).unwrap_or("");
            match lyrics::proxy_artwork(&state.agent, raw_url) {
                Ok((ct, bytes)) => {
                    write_http_response(
                        &mut stream,
                        200,
                        "OK",
                        &ct,
                        &bytes,
                        &[("Cache-Control", "public, max-age=86400")],
                    );
                }
                Err((code, msg)) => {
                    write_json(
                        &mut stream,
                        code,
                        status_reason(code),
                        &json!({ "error": msg }),
                    );
                }
            }
        }
        ("POST", "/api/analyze-song") => {
            write_json(
                &mut stream,
                503,
                "Service Unavailable",
                &json!({ "error": "Local mood detection is active in standalone Rust mode." }),
            );
        }
        ("GET", path) if path.starts_with("/api/") => {
            write_json(&mut stream, 404, "Not Found", &json!({ "error": "API route not found." }));
        }
        ("GET", path) => {
            serve_static(&mut stream, state.site_dir.as_deref(), path);
        }
        _ => {
            write_json(
                &mut stream,
                405,
                "Method Not Allowed",
                &json!({ "error": "Method not allowed." }),
            );
        }
    }
}

fn resolve_site_dir(requested: &str) -> Option<PathBuf> {
    let p = PathBuf::from(requested);
    if p.join("index.html").is_file() {
        return Some(p);
    }
    // Check next to the executable (helpful when launched from another working directory)
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let beside = dir.join(requested);
            if beside.join("index.html").is_file() {
                return Some(beside);
            }
            let fallback_dist = dir.join("dist");
            if fallback_dist.join("index.html").is_file() {
                return Some(fallback_dist);
            }
        }
    }
    let cwd_dist = PathBuf::from("dist");
    if cwd_dist.join("index.html").is_file() {
        return Some(cwd_dist);
    }
    None
}

pub fn run_standalone_server(
    host: &str,
    port: u16,
    site_dir_arg: &str,
    poll_every: Duration,
    token: Option<String>,
) -> Result<(), String> {
    let bind_addr = format!("{host}:{port}");
    let listener = TcpListener::bind(&bind_addr)
        .map_err(|e| format!("Could not bind {bind_addr}: {e}"))?;

    let site_dir = resolve_site_dir(site_dir_arg);
    let state = Arc::new(SharedState {
        live: Mutex::new(LiveState::idle()),
        fetch_seq: AtomicU64::new(0),
        clients: Mutex::new(Vec::new()),
        agent: lyrics::build_http_agent(),
        site_dir: site_dir.clone(),
        optional_token: token
            .map(|t| t.trim().to_string())
            .filter(|t| !t.is_empty()),
        force_sync: AtomicBool::new(true),
        watcher_active: AtomicBool::new(false),
    });

    println!("Lyricframe standalone server ready:");
    println!("  App:  http://{host}:{port}/live");
    println!(
        "  Site: {}",
        site_dir
            .as_ref()
            .map(|p| p.display().to_string())
            .unwrap_or_else(|| format!("missing '{site_dir_arg}/index.html' (download site.zip and extract next to exe)"))
    );
    println!("  WS:   ws://{host}:{port}/ws/live");

    spawn_media_watcher(Arc::clone(&state), poll_every);

    for incoming in listener.incoming() {
        match incoming {
            Ok(stream) => {
                let st = Arc::clone(&state);
                thread::spawn(move || handle_connection(stream, st));
            }
            Err(_) => {
                thread::sleep(Duration::from_millis(20));
            }
        }
    }

    Ok(())
}
