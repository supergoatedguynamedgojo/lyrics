use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::Read;
use std::time::Duration;
use url::{form_urlencoded, Url};

const DEFAULT_UA: &str = "Lyricframe/3.0 (https://lyricframe.local)";
const NETEASE_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

const ALLOWED_ARTWORK_HOSTS: &[&str] = &[
    "mzstatic.com",
    "126.net",
    "163.com",
    "scdn.co",
    "googleusercontent.com",
    "ytimg.com",
    "dzcdn.net",
];

pub fn build_http_agent() -> ureq::Agent {
    ureq::AgentBuilder::new()
        .timeout(Duration::from_secs(7))
        .build()
}

fn parse_retry_after_ms(header: Option<&str>) -> u64 {
    let Some(raw) = header.map(str::trim) else {
        return 1000;
    };
    if let Ok(secs) = raw.parse::<u64>() {
        return (secs * 1000).clamp(200, 4000);
    }
    1000
}

fn fetch_json_inner(
    agent: &ureq::Agent,
    url: &str,
    referer: Option<&str>,
    ua: &str,
    is_lrclib: bool,
    retries_left: u8,
) -> Option<Value> {
    let mut req = agent
        .get(url)
        .set("User-Agent", ua)
        .set("Accept", "application/json");
    if is_lrclib {
        req = req
            .set("X-User-Agent", ua)
            .set("Lrclib-Client", ua);
    }
    if let Some(ref_url) = referer {
        req = req.set("Referer", ref_url);
    }
    match req.call() {
        Ok(resp) => {
            let status = resp.status();
            if status < 200 || status >= 300 {
                return None;
            }
            let ct = resp.content_type().to_lowercase();
            if !ct.is_empty() && !ct.contains("json") {
                return None;
            }
            let text = resp.into_string().ok()?;
            serde_json::from_str(&text).ok()
        }
        Err(ureq::Error::Status(code, resp)) if (code == 429 || code == 503) && retries_left > 0 => {
            let wait_ms = parse_retry_after_ms(resp.header("Retry-After"));
            std::thread::sleep(Duration::from_millis(wait_ms));
            fetch_json_inner(agent, url, referer, ua, is_lrclib, retries_left - 1)
        }
        Err(_) => None,
    }
}

fn fetch_json(agent: &ureq::Agent, url: &str, referer: Option<&str>, ua: &str) -> Option<Value> {
    let is_lrclib = url.starts_with("https://lrclib.net/");
    fetch_json_inner(agent, url, referer, ua, is_lrclib, 1)
}

fn norm_key(title: &str, artist: &str) -> String {
    let clean = |s: &str| -> String {
        let mut out = String::new();
        let mut in_paren = false;
        let mut in_bracket = false;
        for ch in s.to_lowercase().chars() {
            match ch {
                '(' => in_paren = true,
                ')' => in_paren = false,
                '[' => in_bracket = true,
                ']' => in_bracket = false,
                c if !in_paren && !in_bracket => {
                    if c.is_ascii_alphanumeric() {
                        out.push(c);
                    } else if !out.ends_with(' ') {
                        out.push(' ');
                    }
                }
                _ => {}
            }
        }
        out.trim().to_string()
    };
    format!("{}|{}", clean(title), clean(artist))
}

fn safe_https_url(raw: Option<&str>) -> Option<String> {
    let s = raw?.trim();
    if s.is_empty() {
        return None;
    }
    if s.starts_with("https://") {
        Some(s.to_string())
    } else if let Some(rest) = s.strip_prefix("http://") {
        Some(format!("https://{rest}"))
    } else {
        None
    }
}

fn query_encode(pairs: &[(&str, &str)]) -> String {
    let mut ser = form_urlencoded::Serializer::new(String::new());
    for (k, v) in pairs {
        ser.append_pair(k, v);
    }
    ser.finish()
}

fn search_itunes(agent: &ureq::Agent, query: &str) -> Vec<Value> {
    let qs = query_encode(&[
        ("term", query),
        ("media", "music"),
        ("entity", "song"),
        ("limit", "8"),
    ]);
    let url = format!("https://itunes.apple.com/search?{qs}");
    fetch_json(agent, &url, None, DEFAULT_UA)
        .and_then(|v| v.get("results").and_then(Value::as_array).cloned())
        .unwrap_or_default()
}

fn search_lrclib(agent: &ureq::Agent, query: &str) -> Vec<Value> {
    let qs = query_encode(&[("q", query)]);
    let v2_url = format!("https://lrclib.net/api/v2/search?{qs}");
    if let Some(v2_val) = fetch_json(agent, &v2_url, None, DEFAULT_UA) {
        let items = v2_val
            .as_array()
            .cloned()
            .or_else(|| v2_val.get("results").and_then(Value::as_array).cloned())
            .unwrap_or_default();
        if !items.is_empty() {
            return items;
        }
    }
    let url = format!("https://lrclib.net/api/search?{qs}");
    fetch_json(agent, &url, None, DEFAULT_UA)
        .and_then(|v| v.as_array().cloned())
        .unwrap_or_default()
}

fn search_netease(agent: &ureq::Agent, query: &str) -> Vec<Value> {
    let qs = query_encode(&[("s", query), ("type", "1"), ("limit", "6")]);
    let url = format!("https://music.163.com/api/search/get/web?{qs}");
    fetch_json(agent, &url, Some("https://music.163.com/"), NETEASE_UA)
        .and_then(|v| {
            v.get("result")
                .and_then(|r| r.get("songs"))
                .and_then(Value::as_array)
                .cloned()
        })
        .unwrap_or_default()
}

fn b64_val(b: u8) -> Option<u8> {
    match b {
        b'A'..=b'Z' => Some(b - b'A'),
        b'a'..=b'z' => Some(b - b'a' + 26),
        b'0'..=b'9' => Some(b - b'0' + 52),
        b'+' => Some(62),
        b'/' => Some(63),
        _ => None,
    }
}

fn decode_base64_utf8(input: &str) -> Option<String> {
    let mut bytes = Vec::with_capacity(input.len() * 3 / 4);
    let mut buf: u32 = 0;
    let mut bits: u8 = 0;
    for b in input.bytes() {
        if b == b'=' || b == b'\r' || b == b'\n' || b == b' ' {
            continue;
        }
        let v = b64_val(b)?;
        buf = (buf << 6) | (v as u32);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            bytes.push((buf >> bits) as u8);
        }
    }
    String::from_utf8(bytes).ok().map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

fn fetch_kugou_lrc(agent: &ureq::Agent, title: &str, artist: &str, duration_ms: u64) -> Option<String> {
    let kw = if artist.is_empty() {
        title.to_string()
    } else {
        format!("{artist} - {title}")
    };
    let dur_str = duration_ms.max(1000).to_string();
    let qs = query_encode(&[
        ("ver", "1"),
        ("man", "yes"),
        ("client", "pc"),
        ("keyword", &kw),
        ("duration", &dur_str),
        ("hash", ""),
    ]);
    let search_url = format!("https://lyrics.kugou.com/search?{qs}");
    let data = fetch_json(agent, &search_url, None, DEFAULT_UA)?;
    let best = data.get("candidates").and_then(Value::as_array)?.first()?;
    let id = best.get("id").and_then(Value::as_str)?;
    let key = best.get("accesskey").and_then(Value::as_str)?;
    let dl_qs = query_encode(&[
        ("ver", "1"),
        ("client", "pc"),
        ("id", id),
        ("accesskey", key),
        ("fmt", "lrc"),
        ("charset", "utf8"),
    ]);
    let dl_url = format!("https://lyrics.kugou.com/download?{dl_qs}");
    let dl_data = fetch_json(agent, &dl_url, None, DEFAULT_UA)?;
    let b64 = dl_data.get("content").and_then(Value::as_str)?;
    decode_base64_utf8(b64)
}

fn fetch_qq_music_lrc(agent: &ureq::Agent, title: &str, artist: &str) -> Option<String> {
    let q = if artist.is_empty() {
        title.to_string()
    } else {
        format!("{title} {artist}")
    };
    let qs = query_encode(&[("w", &q), ("format", "json"), ("p", "1"), ("n", "3")]);
    let search_url = format!("https://c.y.qq.com/soso/fcgi-bin/client_search_cp?{qs}");
    let search_data = fetch_json(agent, &search_url, Some("https://y.qq.com/"), DEFAULT_UA)?;
    let songmid = search_data
        .get("data")
        .and_then(|d| d.get("song"))
        .and_then(|s| s.get("list"))
        .and_then(Value::as_array)?
        .first()?
        .get("songmid")
        .and_then(Value::as_str)?;
    let lyr_qs = query_encode(&[("songmid", songmid), ("format", "json"), ("nobase64", "0")]);
    let lyr_url = format!("https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg?{lyr_qs}");
    let lyr_data = fetch_json(agent, &lyr_url, Some("https://y.qq.com/"), DEFAULT_UA)?;
    let b64 = lyr_data.get("lyric").and_then(Value::as_str)?;
    decode_base64_utf8(b64)
}

fn fetch_netease_lyrics(
    agent: &ureq::Agent,
    song_id: u64,
) -> (Option<String>, Option<String>, Option<String>) {
    let url = format!(
        "https://music.163.com/api/song/lyric?id={song_id}&lv=1&kv=1&tv=-1&yv=1"
    );
    if let Some(data) = fetch_json(agent, &url, Some("https://music.163.com/"), NETEASE_UA) {
        let yrc = data
            .get("yrc")
            .and_then(|o| o.get("lyric"))
            .and_then(Value::as_str)
            .map(str::to_string)
            .filter(|s| !s.trim().is_empty());
        let klyric = data
            .get("klyric")
            .and_then(|o| o.get("lyric"))
            .and_then(Value::as_str)
            .map(str::to_string)
            .filter(|s| !s.trim().is_empty());
        let lrc = data
            .get("lrc")
            .and_then(|o| o.get("lyric"))
            .and_then(Value::as_str)
            .map(str::to_string)
            .filter(|s| !s.trim().is_empty());
        return (yrc, klyric, lrc);
    }
    (None, None, None)
}

fn fetch_lrclib_by_id(agent: &ureq::Agent, id: u64) -> Option<Value> {
    let url = format!("https://lrclib.net/api/get/{id}");
    fetch_json(agent, &url, None, DEFAULT_UA)
}

fn resolve_lrclib_record(agent: &ureq::Agent, rec: Value) -> Value {
    let has_body = rec.get("syncedLyrics").and_then(Value::as_str).is_some()
        || rec.get("plainLyrics").and_then(Value::as_str).is_some()
        || rec.get("lyricsfile").and_then(Value::as_str).is_some();
    if has_body {
        return rec;
    }
    if let Some(id) = rec.get("id").and_then(Value::as_u64).filter(|i| *i > 0) {
        if let Some(full) = fetch_lrclib_by_id(agent, id) {
            return full;
        }
    }
    rec
}

fn record_has_word_timing(r: &Value) -> bool {
    r.get("hasWordSync").and_then(Value::as_bool).unwrap_or(false)
        || r.get("lyricsfile")
            .and_then(Value::as_str)
            .map(|s| s.contains("words:"))
            .unwrap_or(false)
        || r.get("syncedLyrics")
            .and_then(Value::as_str)
            .map(|s| !s.trim().is_empty() && s.contains('<') && s.contains('>'))
            .unwrap_or(false)
}

fn fetch_lrclib_match(agent: &ureq::Agent, title: &str, artist: &str) -> Option<Value> {
    let exact = if !artist.is_empty() {
        let qs = query_encode(&[("track_name", title), ("artist_name", artist)]);
        let url = format!("https://lrclib.net/api/get?{qs}");
        fetch_json(agent, &url, None, DEFAULT_UA)
    } else {
        None
    };

    if let Some(ref ex) = exact {
        if record_has_word_timing(ex) {
            return exact;
        }
    }

    let q = if artist.is_empty() {
        title.to_string()
    } else {
        format!("{title} {artist}")
    };
    let list = search_lrclib(agent, &q);
    if let Some(word_hit) = list.iter().find(|r| record_has_word_timing(r)) {
        return Some(resolve_lrclib_record(agent, word_hit.clone()));
    }

    if let Some(ref ex) = exact {
        let has_sync = ex
            .get("syncedLyrics")
            .and_then(Value::as_str)
            .map(|s| !s.trim().is_empty())
            .unwrap_or(false)
            || ex
                .get("lyricsfile")
                .and_then(Value::as_str)
                .map(|s| !s.trim().is_empty())
                .unwrap_or(false);
        if has_sync {
            return exact;
        }
    }

    if let Some(sync_hit) = list.iter().find(|r| {
        r.get("hasSyncedLyrics").and_then(Value::as_bool).unwrap_or(false)
            || r.get("syncedLyrics")
                .and_then(Value::as_str)
                .map(|s| !s.trim().is_empty())
                .unwrap_or(false)
            || r.get("lyricsfile")
                .and_then(Value::as_str)
                .map(|s| !s.trim().is_empty())
                .unwrap_or(false)
    }) {
        return Some(resolve_lrclib_record(agent, sync_hit.clone()));
    }

    if let Some(ex) = exact.filter(|e| {
        e.get("plainLyrics")
            .and_then(Value::as_str)
            .map(|s| !s.trim().is_empty())
            .unwrap_or(false)
    }) {
        return Some(ex);
    }

    list.into_iter()
        .find(|r| {
            r.get("hasPlainLyrics").and_then(Value::as_bool).unwrap_or(false)
                || r.get("plainLyrics")
                    .and_then(Value::as_str)
                    .map(|s| !s.trim().is_empty())
                    .unwrap_or(false)
        })
        .map(|r| resolve_lrclib_record(agent, r))
}

fn fetch_lyrics_ovh(agent: &ureq::Agent, title: &str, artist: &str) -> Option<String> {
    if title.is_empty() || artist.is_empty() {
        return None;
    }
    let enc_artist = percent_encoding::utf8_percent_encode(artist, percent_encoding::NON_ALPHANUMERIC);
    let enc_title = percent_encoding::utf8_percent_encode(title, percent_encoding::NON_ALPHANUMERIC);
    let url = format!("https://api.lyrics.ovh/v1/{enc_artist}/{enc_title}");
    fetch_json(agent, &url, None, DEFAULT_UA)
        .and_then(|v| v.get("lyrics").and_then(Value::as_str).map(str::to_string))
        .filter(|s| s.trim().len() > 10)
}

/// Multi-provider song search endpoint backing GET /api/lyrics/search
pub fn search_songs(agent: &ureq::Agent, raw_query: &str) -> Value {
    let query = raw_query.trim();
    if query.is_empty() {
        return json!({ "results": [] });
    }

    let mut map: HashMap<String, Value> = HashMap::new();

    for r in search_lrclib(agent, query).into_iter().take(10) {
        if r.get("instrumental").and_then(Value::as_bool).unwrap_or(false) {
            continue;
        }
        let title = r
            .get("trackName")
            .or_else(|| r.get("name"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        let artist = r
            .get("artistName")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        if title.is_empty() || artist.is_empty() {
            continue;
        }
        let id = r.get("id").and_then(Value::as_u64).unwrap_or(0);
        let synced = r.get("syncedLyrics").and_then(Value::as_str).unwrap_or("");
        let has_sync = r.get("hasSyncedLyrics").and_then(Value::as_bool).unwrap_or(false)
            || r.get("hasWordSync").and_then(Value::as_bool).unwrap_or(false)
            || !synced.trim().is_empty()
            || r.get("lyricsfile").and_then(Value::as_str).map(|s| !s.trim().is_empty()).unwrap_or(false);
        let has_syll = record_has_word_timing(&r);
        let dur_ms = (r.get("duration").and_then(Value::as_f64).unwrap_or(180.0) * 1000.0) as u64;
        let album = r.get("albumName").and_then(Value::as_str).unwrap_or("").trim();
        let key = norm_key(&title, &artist);
        map.entry(key).or_insert_with(|| {
            json!({
                "id": format!("lrc-{id}"),
                "title": title,
                "artist": artist,
                "album": album,
                "durationMs": dur_ms,
                "hasSyncedLyrics": has_sync,
                "hasSyllableHint": has_syll,
                "providers": ["LRCLIB"],
                "lrclibId": id,
            })
        });
    }

    for n in search_netease(agent, query).into_iter().take(6) {
        let title = n.get("name").and_then(Value::as_str).unwrap_or("").trim().to_string();
        let artists_arr = n.get("artists").or_else(|| n.get("ar")).and_then(Value::as_array);
        let artist = artists_arr
            .map(|arr| {
                arr.iter()
                    .filter_map(|a| a.get("name").and_then(Value::as_str))
                    .collect::<Vec<_>>()
                    .join(", ")
            })
            .unwrap_or_default();
        if title.is_empty() || artist.is_empty() {
            continue;
        }
        let id = n.get("id").and_then(Value::as_u64).unwrap_or(0);
        let album_obj = n.get("album").or_else(|| n.get("al"));
        let album = album_obj
            .and_then(|a| a.get("name"))
            .and_then(Value::as_str)
            .unwrap_or("");
        let art = safe_https_url(album_obj.and_then(|a| a.get("picUrl")).and_then(Value::as_str));
        let dur_ms = n
            .get("duration")
            .or_else(|| n.get("dt"))
            .and_then(Value::as_u64)
            .unwrap_or(180_000);
        let key = norm_key(&title, &artist);
        if let Some(existing) = map.get_mut(&key) {
            if let Some(obj) = existing.as_object_mut() {
                obj.insert("neteaseId".into(), json!(id));
                obj.insert("hasSyncedLyrics".into(), json!(true));
                obj.insert("hasSyllableHint".into(), json!(true));
                if obj.get("artworkUrl").is_none() {
                    if let Some(a) = art {
                        obj.insert("artworkUrl".into(), json!(a));
                    }
                }
                if let Some(provs) = obj.get_mut("providers").and_then(Value::as_array_mut) {
                    if !provs.iter().any(|p| p == "NetEase") {
                        provs.push(json!("NetEase"));
                    }
                }
            }
        } else {
            map.insert(
                key,
                json!({
                    "id": format!("ne-{id}"),
                    "title": title,
                    "artist": artist,
                    "album": album,
                    "durationMs": dur_ms,
                    "artworkUrl": art,
                    "hasSyncedLyrics": true,
                    "hasSyllableHint": true,
                    "providers": ["NetEase"],
                    "neteaseId": id,
                }),
            );
        }
    }

    for it in search_itunes(agent, query).into_iter().take(8) {
        let title = it
            .get("trackName")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        let artist = it
            .get("artistName")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        if title.is_empty() || artist.is_empty() {
            continue;
        }
        let id = it.get("trackId").and_then(Value::as_u64).unwrap_or(0);
        let album = it.get("collectionName").and_then(Value::as_str).unwrap_or("");
        let dur_ms = it.get("trackTimeMillis").and_then(Value::as_u64).unwrap_or(180_000);
        let art = safe_https_url(
            it.get("artworkUrl100")
                .and_then(Value::as_str)
                .map(|s| s.replace("100x100bb", "600x600bb"))
                .as_deref(),
        );
        let preview = safe_https_url(it.get("previewUrl").and_then(Value::as_str));
        let key = norm_key(&title, &artist);
        if let Some(existing) = map.get_mut(&key) {
            if let Some(obj) = existing.as_object_mut() {
                if obj.get("artworkUrl").and_then(Value::as_str).is_none() {
                    if let Some(a) = art {
                        obj.insert("artworkUrl".into(), json!(a));
                    }
                }
                if obj.get("previewUrl").and_then(Value::as_str).is_none() {
                    if let Some(p) = preview {
                        obj.insert("previewUrl".into(), json!(p));
                    }
                }
                if let Some(provs) = obj.get_mut("providers").and_then(Value::as_array_mut) {
                    if !provs.iter().any(|p| p == "iTunes") {
                        provs.push(json!("iTunes"));
                    }
                }
            }
        } else {
            map.insert(
                key,
                json!({
                    "id": format!("it-{id}"),
                    "title": title,
                    "artist": artist,
                    "album": album,
                    "durationMs": dur_ms,
                    "artworkUrl": art,
                    "previewUrl": preview,
                    "hasSyncedLyrics": false,
                    "hasSyllableHint": false,
                    "providers": ["iTunes"],
                }),
            );
        }
    }

    let mut list: Vec<Value> = map.into_values().collect();
    list.sort_by(|a, b| {
        let score = |x: &Value| -> f64 {
            (if x.get("hasSyllableHint").and_then(Value::as_bool).unwrap_or(false) { 5.0 } else { 0.0 })
                + (if x.get("hasSyncedLyrics").and_then(Value::as_bool).unwrap_or(false) { 4.0 } else { 0.0 })
                + (if x.get("previewUrl").and_then(Value::as_str).is_some() { 1.0 } else { 0.0 })
                + x.get("providers").and_then(Value::as_array).map(|p| p.len() as f64 * 0.6).unwrap_or(0.0)
        };
        score(b).partial_cmp(&score(a)).unwrap_or(std::cmp::Ordering::Equal)
    });
    list.truncate(12);
    json!({ "results": list })
}

#[derive(Default)]
pub struct FetchLyricsRequest {
    pub title: String,
    pub artist: String,
    pub album: Option<String>,
    pub duration_ms: Option<u64>,
    pub lrclib_id: Option<u64>,
    pub netease_id: Option<u64>,
    pub artwork_url: Option<String>,
    pub preview_url: Option<String>,
}

/// Fetches the best raw lyrics payload (NetEase YRC -> LRCLIB ELRC/LRC -> Lyrics.ovh plain)
/// plus iTunes artwork & preview. Returned as `rawLyrics` so the web client parses syllables,
/// mood & highlights using the exact shared analyzer.
pub fn fetch_raw_lyrics(agent: &ureq::Agent, req: &FetchLyricsRequest) -> Option<Value> {
    let title = req.title.trim();
    if title.is_empty() {
        return None;
    }
    let artist = req.artist.trim();
    let query = if artist.is_empty() {
        title.to_string()
    } else {
        format!("{title} {artist}")
    };

    let itunes_list = if req.artwork_url.is_some() && req.preview_url.is_some() {
        Vec::new()
    } else {
        search_itunes(agent, &query)
    };
    let itunes_best = itunes_list.first();

    let lrc_record = match req.lrclib_id {
        Some(id) if id > 0 => fetch_lrclib_by_id(agent, id),
        _ => fetch_lrclib_match(agent, title, artist),
    };

    let ne_id = req.netease_id.filter(|id| *id > 0).or_else(|| {
        search_netease(agent, &query)
            .first()
            .and_then(|s| s.get("id"))
            .and_then(Value::as_u64)
    });

    let (ne_yrc, ne_klyric, ne_lrc) = match ne_id {
        Some(id) => fetch_netease_lyrics(agent, id),
        None => (None, None, None),
    };

    let lrc_lyricsfile = lrc_record
        .as_ref()
        .and_then(|r| r.get("lyricsfile"))
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .map(str::to_string);
    let lrc_synced = lrc_record
        .as_ref()
        .and_then(|r| r.get("syncedLyrics"))
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .map(str::to_string);
    let lrc_plain = lrc_record
        .as_ref()
        .and_then(|r| r.get("plainLyrics"))
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .map(str::to_string);

    let resolved_artist = if !artist.is_empty() {
        artist.to_string()
    } else {
        lrc_record
            .as_ref()
            .and_then(|r| r.get("artistName"))
            .and_then(Value::as_str)
            .or_else(|| itunes_best.and_then(|i| i.get("artistName")).and_then(Value::as_str))
            .unwrap_or("Unknown Artist")
            .trim()
            .to_string()
    };

    let resolved_album = req
        .album
        .clone()
        .filter(|s| !s.trim().is_empty())
        .or_else(|| {
            lrc_record
                .as_ref()
                .and_then(|r| r.get("albumName"))
                .and_then(Value::as_str)
                .map(str::to_string)
        })
        .or_else(|| {
            itunes_best
                .and_then(|i| i.get("collectionName"))
                .and_then(Value::as_str)
                .map(str::to_string)
        });

    let resolved_dur = req
        .duration_ms
        .filter(|d| *d >= 10_000)
        .or_else(|| {
            lrc_record
                .as_ref()
                .and_then(|r| r.get("duration"))
                .and_then(Value::as_f64)
                .map(|s| (s * 1000.0) as u64)
        })
        .or_else(|| {
            itunes_best
                .and_then(|i| i.get("trackTimeMillis"))
                .and_then(Value::as_u64)
        })
        .unwrap_or(180_000);

    let artwork_url = safe_https_url(req.artwork_url.as_deref()).or_else(|| {
        let raw = itunes_best
            .and_then(|i| i.get("artworkUrl100"))
            .and_then(Value::as_str)?;
        safe_https_url(Some(&raw.replace("100x100bb", "600x600bb")))
    });

    let preview_url = safe_https_url(req.preview_url.as_deref()).or_else(|| {
        safe_https_url(
            itunes_best
                .and_then(|i| i.get("previewUrl"))
                .and_then(Value::as_str),
        )
    });

    let qq_lrc = fetch_qq_music_lrc(agent, title, &resolved_artist);
    let kugou_lrc = fetch_kugou_lrc(agent, title, &resolved_artist, resolved_dur);

    let has_lyricsfile_words = lrc_lyricsfile
        .as_deref()
        .map(|s| s.contains("words:"))
        .unwrap_or(false);
    let has_elrc = lrc_synced
        .as_deref()
        .map(|s| s.contains('<') && s.contains('>'))
        .unwrap_or(false);
    let has_ne_elrc = ne_lrc
        .as_deref()
        .map(|s| s.contains('<') && s.contains('>'))
        .unwrap_or(false);
    let has_qq_elrc = qq_lrc
        .as_deref()
        .map(|s| s.contains('<') && s.contains('>'))
        .unwrap_or(false);

    let mut plain_final = lrc_plain;
    let mut source = if ne_yrc.is_some() {
        "NetEase YRC"
    } else if has_lyricsfile_words {
        "LRCLIB Lyricsfile"
    } else if ne_klyric.is_some() {
        "NetEase KLyric"
    } else if has_elrc {
        "LRCLIB ELRC"
    } else if has_ne_elrc {
        "NetEase ELRC"
    } else if has_qq_elrc {
        "QQ Music ELRC"
    } else if lrc_synced.is_some() {
        "LRCLIB"
    } else if ne_lrc.is_some() {
        "NetEase LRC"
    } else if qq_lrc.is_some() {
        "QQ Music"
    } else if kugou_lrc.is_some() {
        "KuGou LRC"
    } else if lrc_lyricsfile.is_some() {
        "LRCLIB Lyricsfile"
    } else if plain_final.is_some() {
        "LRCLIB Plain"
    } else {
        plain_final = fetch_lyrics_ovh(agent, title, &resolved_artist);
        "Lyrics.ovh"
    };

    if ne_yrc.is_none()
        && ne_klyric.is_none()
        && lrc_lyricsfile.is_none()
        && lrc_synced.is_none()
        && ne_lrc.is_none()
        && qq_lrc.is_none()
        && kugou_lrc.is_none()
        && plain_final.is_none()
    {
        return None;
    }

    if source == "Lyrics.ovh" && plain_final.is_none() {
        source = "Unknown";
    }

    let enhanced_lrc = if has_elrc {
        lrc_synced.clone()
    } else if has_ne_elrc {
        ne_lrc.clone()
    } else if has_qq_elrc {
        qq_lrc.clone()
    } else {
        None
    };

    Some(json!({
        "title": title,
        "artist": resolved_artist,
        "album": resolved_album,
        "durationMs": resolved_dur,
        "artworkUrl": artwork_url,
        "previewUrl": preview_url,
        "source": source,
        "yrc": ne_yrc,
        "klyric": ne_klyric,
        "lyricsfile": lrc_lyricsfile,
        "enhancedLrc": enhanced_lrc,
        "lrc": lrc_synced.or(ne_lrc),
        "qqLrc": qq_lrc,
        "kugouLrc": kugou_lrc,
        "plain": plain_final,
    }))
}

fn is_allowed_artwork_host(host: &str) -> bool {
    let lower = host.to_lowercase();
    ALLOWED_ARTWORK_HOSTS
        .iter()
        .any(|d| lower == *d || lower.ends_with(&format!(".{d}")))
}

/// Allowlisted HTTPS image proxy backing GET /api/artwork-proxy?url=...
pub fn proxy_artwork(agent: &ureq::Agent, raw_url: &str) -> Result<(String, Vec<u8>), (u16, &'static str)> {
    let trimmed = raw_url.trim();
    if trimmed.is_empty() || trimmed.len() > 600 {
        return Err((400, "Invalid artwork URL."));
    }
    let parsed = Url::parse(trimmed).map_err(|_| (400, "Malformed artwork URL."))?;
    if parsed.scheme() != "https" {
        return Err((403, "Artwork URL must use HTTPS."));
    }
    let host = parsed.host_str().unwrap_or("");
    if !is_allowed_artwork_host(host) {
        return Err((403, "Artwork host not permitted."));
    }

    let resp = agent
        .get(parsed.as_str())
        .set("User-Agent", DEFAULT_UA)
        .call()
        .map_err(|_| (502, "Failed to proxy artwork."))?;

    if resp.status() < 200 || resp.status() >= 300 {
        return Err((502, "Upstream artwork unavailable."));
    }

    let ct = resp.content_type().to_string();
    if !ct.starts_with("image/") {
        return Err((415, "Upstream resource is not an image."));
    }

    let mut bytes = Vec::new();
    let max_bytes: u64 = 4 * 1024 * 1024;
    resp.into_reader()
        .take(max_bytes + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| (502, "Failed reading artwork stream."))?;
    if bytes.len() as u64 > max_bytes {
        return Err((413, "Artwork exceeds size limit."));
    }

    Ok((ct, bytes))
}
