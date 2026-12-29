mod media;

use clap::Parser;
use media::NowPlaying;
use std::thread;
use std::time::{Duration, Instant};

/// Standalone Rust CLI bridge that sends your currently playing track to Lyricframe /live.
#[derive(Parser, Debug)]
#[command(name = "lyricframe-bridge", version, about)]
struct Cli {
    /// Base URL of your running Lyricframe app
    #[arg(long, default_value = "http://localhost:3000")]
    url: String,

    /// Optional Bearer token matching LIVE_BRIDGE_TOKEN on the server
    #[arg(long, env = "LIVE_BRIDGE_TOKEN")]
    token: Option<String>,

    /// Polling interval in milliseconds when watching active media players
    #[arg(long, default_value_t = 1500)]
    interval: u64,

    /// Send a specific song title directly instead of polling the OS media player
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

    /// Detect and push once, then exit
    #[arg(long, default_value_t = false)]
    once: bool,
}

fn validate_endpoint(base_url: &str) -> Result<String, String> {
    let trimmed = base_url.trim().trim_end_matches('/');
    if !trimmed.starts_with("http://") && !trimmed.starts_with("https://") {
        return Err("URL must begin with http:// or https://".to_string());
    }
    Ok(format!("{trimmed}/api/live/update"))
}

fn push_track(agent: &ureq::Agent, endpoint: &str, token: Option<&str>, payload: &NowPlaying) -> Result<(), String> {
    let mut req = agent
        .post(endpoint)
        .set("Content-Type", "application/json")
        .set("User-Agent", "lyricframe-bridge-rust/1.0");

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

fn main() {
    let cli = Cli::parse();
    let endpoint = match validate_endpoint(&cli.url) {
        Ok(url) => url,
        Err(msg) => {
            eprintln!("error: {msg}");
            std::process::exit(1);
        }
    };

    let agent = ureq::AgentBuilder::new()
        .timeout(Duration::from_secs(6))
        .build();

    // Direct manual push mode (--track "...")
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
        match push_track(&agent, &endpoint, cli.token.as_deref(), &payload) {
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

    println!("Lyricframe Rust Bridge watching active media player -> {endpoint}");
    let poll_every = Duration::from_millis(cli.interval.max(400));
    let mut last_key = String::new();
    let mut last_state = false;
    let mut last_sent = Instant::now() - Duration::from_secs(60);

    loop {
        if let Some(current) = media::detect_now_playing() {
            let key = format!("{}|{}", current.title, current.artist);
            let changed = key != last_key || current.is_playing != last_state;
            let heartbeat_due = current.is_playing && last_sent.elapsed() >= Duration::from_secs(4);

            if changed || heartbeat_due {
                match push_track(&agent, &endpoint, cli.token.as_deref(), &current) {
                    Ok(()) => {
                        if changed {
                            println!(
                                "[{}] {} — {} ({})",
                                if current.is_playing { "PLAY" } else { "PAUSE" },
                                current.title,
                                current.artist,
                                current.source
                            );
                        }
                        last_key = key;
                        last_state = current.is_playing;
                        last_sent = Instant::now();
                    }
                    Err(err) => {
                        eprintln!("Sync failed: {err}");
                    }
                }
            }
        }

        if cli.once {
            break;
        }
        thread::sleep(poll_every);
    }
}
