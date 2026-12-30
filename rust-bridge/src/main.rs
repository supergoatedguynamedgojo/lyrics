mod lyrics;
mod media;
mod server;

use clap::Parser;
use media::NowPlaying;
use serde_json::{json, Value};
use std::io::ErrorKind;
use std::thread;
use std::time::{Duration, Instant};
use tungstenite::client::IntoClientRequest;
use tungstenite::http::HeaderValue;
use tungstenite::stream::MaybeTlsStream;
use tungstenite::{connect, Error as WsError, Message};

/// All-in-one standalone Rust server, 2-way WebSocket hub, lyrics API proxy & OS media bridge for Lyricframe.
#[derive(Parser, Debug)]
#[command(name = "lyricframe-bridge", version, about)]
struct Cli {
    /// Host interface to bind in standalone server mode (default: localhost only)
    #[arg(long, default_value = "127.0.0.1")]
    host: String,

    /// Port to serve the website, REST API, and 2-way WebSocket in standalone mode
    #[arg(long, default_value_t = 3000)]
    port: u16,

    /// Folder containing the built website files (falls back to ./dist if missing)
    #[arg(long, default_value = "site")]
    site_dir: String,

    /// Optional remote Lyricframe URL to connect to as a 2-way WebSocket bridge client instead of hosting locally
    #[arg(long, alias = "url")]
    remote: Option<String>,

    /// Optional Bearer token matching LIVE_BRIDGE_TOKEN
    #[arg(long, env = "LIVE_BRIDGE_TOKEN")]
    token: Option<String>,

    /// Polling interval in milliseconds when watching active media players
    #[arg(long, default_value_t = 150)]
    interval: u64,

    /// Send a specific song title directly via HTTP and exit
    #[arg(long)]
    track: Option<String>,

    /// Artist name used alongside --track
    #[arg(long, default_value = "")]
    artist: String,

    /// Album name used alongside --track
    #[arg(long)]
    album: Option<String>,

    /// Starting playback position in milliseconds used alongside --track
    #[arg(long, default_value_t = 0)]
    position_ms: u64,

    /// Mark the pushed track as paused
    #[arg(long, default_value_t = false)]
    paused: bool,

    /// Detect and push once via HTTP, then exit
    #[arg(long, default_value_t = false)]
    once: bool,
}

fn validate_base_url(base_url: &str) -> Result<String, String> {
    let trimmed = base_url.trim().trim_end_matches('/');
    if !trimmed.starts_with("http://") && !trimmed.starts_with("https://") {
        return Err("URL must begin with http:// or https://".to_string());
    }
    Ok(trimmed.to_string())
}

fn to_ws_url(base_http_url: &str) -> String {
    if let Some(rest) = base_http_url.strip_prefix("https://") {
        format!("wss://{rest}/ws/live?role=bridge")
    } else if let Some(rest) = base_http_url.strip_prefix("http://") {
        format!("ws://{rest}/ws/live?role=bridge")
    } else {
        format!("{base_http_url}/ws/live?role=bridge")
    }
}

fn push_track_http(
    agent: &ureq::Agent,
    endpoint: &str,
    token: Option<&str>,
    payload: &NowPlaying,
) -> Result<(), String> {
    let mut req = agent
        .post(endpoint)
        .set("Content-Type", "application/json")
        .set("User-Agent", "lyricframe-bridge-rust/3.0");

    if let Some(tok) = token.map(str::trim).filter(|t| !t.is_empty()) {
        req = req.set("Authorization", &format!("Bearer {tok}"));
    }

    match req.send_json(serde_json::to_value(payload).map_err(|e| e.to_string())?) {
        Ok(resp) => {
            if resp.status() >= 200 && resp.status() < 300 {
                Ok(())
            } else {
                Err(format!("Server returned HTTP {}", resp.status()))
            }
        }
        Err(ureq::Error::Status(code, resp)) => {
            let body = resp.into_string().unwrap_or_default();
            Err(format!("HTTP {code}: {body}"))
        }
        Err(ureq::Error::Transport(err)) => Err(format!("Network error: {err}")),
    }
}

fn configure_client_stream(stream: &MaybeTlsStream<std::net::TcpStream>, timeout: Option<Duration>) {
    match stream {
        MaybeTlsStream::Plain(tcp) => {
            let _ = tcp.set_nodelay(true);
            let _ = tcp.set_read_timeout(timeout);
        }
        MaybeTlsStream::Rustls(tls) => {
            let _ = tls.sock.set_nodelay(true);
            let _ = tls.sock.set_read_timeout(timeout);
        }
        _ => {}
    }
}

fn track_update_json(current: &NowPlaying) -> String {
    json!({
        "type": "track_update",
        "title": current.title,
        "artist": current.artist,
        "album": current.album,
        "positionMs": current.position_ms,
        "durationMs": current.duration_ms,
        "isPlaying": current.is_playing,
        "source": current.source,
    })
    .to_string()
}

fn position_sync_json(current: &NowPlaying) -> String {
    json!({
        "type": "position_sync",
        "positionMs": current.position_ms,
        "isPlaying": current.is_playing,
    })
    .to_string()
}

fn run_websocket_session(
    ws_url: &str,
    token: Option<&str>,
    poll_every: Duration,
) -> Result<(), String> {
    let mut request = ws_url.into_client_request().map_err(|e| e.to_string())?;
    if let Some(tok) = token.map(str::trim).filter(|t| !t.is_empty()) {
        let hv = HeaderValue::from_str(&format!("Bearer {tok}")).map_err(|e| e.to_string())?;
        request.headers_mut().insert("Authorization", hv);
    }

    let (mut socket, _resp) = connect(request).map_err(|e| format!("WebSocket connect failed: {e}"))?;
    configure_client_stream(socket.get_ref(), Some(Duration::from_millis(12)));

    println!("Connected (2-way WebSocket) -> {ws_url}");
    let mut last_key = String::new();
    let mut last_playing = false;
    let mut last_pos_ms = 0u64;
    let mut last_raw_pos_ms = 0u64;
    let mut last_pos_at = Instant::now();
    let mut last_poll = Instant::now() - poll_every;
    let mut last_pos_push = Instant::now() - Duration::from_secs(10);
    let mut last_ping = Instant::now();
    let mut force_full_sync = true;

    loop {
        // 1. Drain any incoming real-time commands from the website
        loop {
            match socket.read() {
                Ok(Message::Text(text)) => {
                    if let Ok(val) = serde_json::from_str::<Value>(&text) {
                        match val.get("type").and_then(Value::as_str) {
                            Some("command") => {
                                let action = val.get("action").and_then(Value::as_str).unwrap_or("");
                                let pos = val.get("positionMs").and_then(Value::as_u64);
                                let ok = media::execute_command(action, pos);
                                println!(
                                    "[CMD] {action}{} -> {}",
                                    pos.map(|m| format!(" {m}ms")).unwrap_or_default(),
                                    if ok { "ok" } else { "ignored" }
                                );
                                force_full_sync = true;
                            }
                            Some("request_sync") => {
                                force_full_sync = true;
                            }
                            Some("ack") => {}
                            Some("error") => {
                                eprintln!("Server notice: {val}");
                            }
                            _ => {}
                        }
                    }
                }
                Ok(Message::Ping(bytes)) => {
                    let _ = socket.send(Message::Pong(bytes));
                }
                Ok(Message::Close(_)) => {
                    return Err("Connection closed by server".to_string());
                }
                Ok(_) => {}
                Err(WsError::Io(ref err))
                    if err.kind() == ErrorKind::WouldBlock || err.kind() == ErrorKind::TimedOut =>
                {
                    break;
                }
                Err(err) => {
                    return Err(format!("WebSocket read error: {err}"));
                }
            }
        }

        // 2. Poll local media player & stream deltas instantaneously
        if last_poll.elapsed() >= poll_every || force_full_sync {
            last_poll = Instant::now();
            if let Some(current) = media::detect_now_playing() {
                let key = format!("{}|{}", current.title, current.artist);
                let changed = force_full_sync || key != last_key || current.is_playing != last_playing;
                force_full_sync = false;

                if changed {
                    socket
                        .send(Message::Text(track_update_json(&current)))
                        .map_err(|e| format!("Send failed: {e}"))?;
                    println!(
                        "[{}] {} — {} ({})",
                        if current.is_playing { "PLAY" } else { "PAUSE" },
                        current.title,
                        current.artist,
                        current.source
                    );
                    last_key = key;
                    last_playing = current.is_playing;
                    last_pos_ms = current.position_ms;
                    last_raw_pos_ms = current.position_ms;
                    last_pos_at = Instant::now();
                    last_pos_push = Instant::now();
                } else {
                    let raw_changed = current.position_ms.abs_diff(last_raw_pos_ms) > 120;
                    let expected_pos = if current.is_playing {
                        last_pos_ms.saturating_add(last_pos_at.elapsed().as_millis() as u64)
                    } else {
                        last_pos_ms
                    };
                    let drift = current.position_ms.abs_diff(expected_pos);
                    let jumped = raw_changed
                        && if current.is_playing { drift > 350 } else { drift > 200 };
                    let periodic =
                        current.is_playing && raw_changed && last_pos_push.elapsed() >= Duration::from_millis(900);
                    if jumped || periodic {
                        socket
                            .send(Message::Text(position_sync_json(&current)))
                            .map_err(|e| format!("Position send failed: {e}"))?;
                        last_pos_ms = current.position_ms;
                        last_raw_pos_ms = current.position_ms;
                        last_pos_at = Instant::now();
                        last_pos_push = Instant::now();
                    }
                }
            } else {
                force_full_sync = false;
            }
        }

        // 3. Keepalive ping every 20s
        if last_ping.elapsed() >= Duration::from_secs(20) {
            last_ping = Instant::now();
            let _ = socket.send(Message::Text(json!({ "type": "ping" }).to_string()));
        }

        thread::sleep(Duration::from_millis(8));
    }
}

fn main() {
    let cli = Cli::parse();
    let poll_every = Duration::from_millis(cli.interval.max(50));

    // Direct manual push mode (--track "...") or single detection push (--once)
    if cli.track.is_some() || cli.once {
        let target_base = cli
            .remote
            .clone()
            .unwrap_or_else(|| format!("http://127.0.0.1:{}", cli.port));
        let base_url = match validate_base_url(&target_base) {
            Ok(url) => url,
            Err(msg) => {
                eprintln!("error: {msg}");
                std::process::exit(1);
            }
        };
        let http_endpoint = format!("{base_url}/api/live/update");
        let agent = ureq::AgentBuilder::new()
            .timeout(Duration::from_secs(10))
            .build();

        if let Some(title) = cli.track {
            let payload = NowPlaying {
                title: title.trim().to_string(),
                artist: cli.artist.trim().to_string(),
                album: cli.album.clone(),
                position_ms: cli.position_ms,
                duration_ms: None,
                is_playing: !cli.paused,
                source: "Rust CLI Push".to_string(),
            };
            match push_track_http(&agent, &http_endpoint, cli.token.as_deref(), &payload) {
                Ok(()) => {
                    println!(
                        "Pushed: {} {}",
                        payload.title,
                        if payload.artist.is_empty() {
                            String::new()
                        } else {
                            format!("— {}", payload.artist)
                        }
                    );
                }
                Err(err) => {
                    eprintln!("Push failed: {err}");
                    std::process::exit(1);
                }
            }
            return;
        }

        if let Some(current) = media::detect_now_playing() {
            match push_track_http(&agent, &http_endpoint, cli.token.as_deref(), &current) {
                Ok(()) => println!("[SENT] {} — {}", current.title, current.artist),
                Err(err) => {
                    eprintln!("Push failed: {err}");
                    std::process::exit(1);
                }
            }
        } else {
            println!("No active media player detected.");
        }
        return;
    }

    // Optional remote push-to-cloud 2-way WebSocket client mode (--remote https://...)
    if let Some(remote_url) = cli.remote {
        let base_url = match validate_base_url(&remote_url) {
            Ok(url) => url,
            Err(msg) => {
                eprintln!("error: {msg}");
                std::process::exit(1);
            }
        };
        let http_endpoint = format!("{base_url}/api/live/update");
        let ws_url = to_ws_url(&base_url);
        let agent = ureq::AgentBuilder::new()
            .timeout(Duration::from_secs(10))
            .build();

        println!("Lyricframe Rust 2-Way Bridge starting -> {ws_url}");
        let mut backoff_secs = 1u64;
        loop {
            match run_websocket_session(&ws_url, cli.token.as_deref(), poll_every) {
                Ok(()) => break,
                Err(err) => {
                    eprintln!("Socket disconnected ({err}). Reconnecting in {backoff_secs}s...");
                    if let Some(current) = media::detect_now_playing() {
                        let _ = push_track_http(&agent, &http_endpoint, cli.token.as_deref(), &current);
                    }
                    thread::sleep(Duration::from_secs(backoff_secs));
                    backoff_secs = (backoff_secs * 2).min(10);
                }
            }
        }
        return;
    }

    // Default: All-in-one standalone Rust server serving ./site + /ws/live + /api/* + OS media watcher
    if let Err(err) = server::run_standalone_server(
        &cli.host,
        cli.port,
        &cli.site_dir,
        poll_every,
        cli.token,
    ) {
        eprintln!("Server failed: {err}");
        std::process::exit(1);
    }
}
