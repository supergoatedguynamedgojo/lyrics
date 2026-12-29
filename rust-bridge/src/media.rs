use serde::Serialize;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NowPlaying {
    pub title: String,
    pub artist: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub album: Option<String>,
    pub position_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<u64>,
    pub is_playing: bool,
    pub source: String,
}

#[cfg(target_os = "macos")]
pub fn detect_now_playing() -> Option<NowPlaying> {
    use std::process::Command;

    let script = r#"
if application "Spotify" is running then
  tell application "Spotify"
    if player state is playing or player state is paused then
      set st to (player state as string)
      return "Spotify|||" & (name of current track) & "|||" & (artist of current track) & "|||" & (album of current track) & "|||" & ((player position * 1000) as integer) & "|||" & (duration of current track) & "|||" & st
    end if
  end tell
end if
if application "Music" is running then
  tell application "Music"
    if player state is playing or player state is paused then
      set st to (player state as string)
      return "Apple Music|||" & (name of current track) & "|||" & (artist of current track) & "|||" & (album of current track) & "|||" & ((player position * 1000) as integer) & "|||" & (((duration of current track) * 1000) as integer) & "|||" & st
    end if
  end tell
end if
return ""
"#;

    let output = Command::new("osascript").arg("-e").arg(script).output().ok()?;
    if !output.status.success() {
        return None;
    }
    let line = String::from_utf8_lossy(&output.stdout).trim().to_string();
    parse_pipe_record(&line)
}

#[cfg(target_os = "linux")]
pub fn detect_now_playing() -> Option<NowPlaying> {
    use std::process::Command;

    let fmt = "{{playerName}}|||{{title}}|||{{artist}}|||{{album}}|||{{position}}|||{{mpris:length}}|||{{status}}";
    let output = Command::new("playerctl")
        .args(["metadata", "--format", fmt])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let raw = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let parts: Vec<&str> = raw.split("|||").collect();
    if parts.len() < 7 || parts[1].trim().is_empty() {
        return None;
    }
    // MPRIS reports position & length in microseconds
    let pos_ms = parts[4].trim().parse::<u64>().unwrap_or(0) / 1000;
    let dur_ms = parts[5].trim().parse::<u64>().ok().map(|v| v / 1000);
    let playing = parts[6].trim().eq_ignore_ascii_case("playing");
    let album = parts[3].trim();

    Some(NowPlaying {
        source: format!("Rust · {}", parts[0].trim()),
        title: parts[1].trim().to_string(),
        artist: parts[2].trim().to_string(),
        album: if album.is_empty() {
            None
        } else {
            Some(album.to_string())
        },
        position_ms: pos_ms,
        duration_ms: dur_ms,
        is_playing: playing,
    })
}

#[cfg(target_os = "windows")]
pub fn detect_now_playing() -> Option<NowPlaying> {
    use std::process::Command;

    // Reads Windows System Media Transport Controls (Spotify, Chrome, Apple Music, Tidal, etc.)
    let ps_script = r#"
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0]
Function Await($WinRtTask, $ResultType) {
  $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)
  $netTask = $asTask.Invoke($null, @($WinRtTask))
  $netTask.Wait(-1) | Out-Null
  $netTask.Result
}
[Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager,Windows.Media.Control,ContentType=WindowsRuntime] | Out-Null
$mgr = Await ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
$sess = $mgr.GetCurrentSession()
if ($null -eq $sess) { exit 0 }
$props = Await ($sess.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
$info = $sess.GetPlaybackInfo()
$tl = $sess.GetTimelineProperties()
$status = if ($info.PlaybackStatus -eq 'Playing') { 'playing' } else { 'paused' }
$pos = $tl.Position - $tl.StartTime
if ($info.PlaybackStatus -eq 'Playing' -and $tl.LastUpdatedTime.Year -gt 2000) {
  $elapsed = [DateTimeOffset]::UtcNow - $tl.LastUpdatedTime.ToUniversalTime()
  if ($elapsed.TotalMilliseconds -gt 0 -and $elapsed.TotalMilliseconds -lt 600000) {
    $pos = $pos + $elapsed
  }
}
$dur = $tl.EndTime - $tl.StartTime
$posMs = [int64][Math]::Max(0, $pos.TotalMilliseconds)
$durMs = [int64][Math]::Max(0, $dur.TotalMilliseconds)
if ($durMs -gt 0 -and $posMs -gt $durMs) { $posMs = $durMs }
Write-Output ("Windows SMTC|||" + $props.Title + "|||" + $props.Artist + "|||" + $props.AlbumTitle + "|||" + $posMs + "|||" + $durMs + "|||" + $status)
"#;

    let output = Command::new("powershell")
        .args(["-NoProfile", "-NonInteractive", "-Command", ps_script])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let line = String::from_utf8_lossy(&output.stdout).trim().to_string();
    parse_pipe_record(&line)
}

#[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
pub fn detect_now_playing() -> Option<NowPlaying> {
    None
}

#[allow(dead_code)]
fn parse_pipe_record(line: &str) -> Option<NowPlaying> {
    let parts: Vec<&str> = line.split("|||").collect();
    if parts.len() < 7 || parts[1].trim().is_empty() {
        return None;
    }
    let album = parts[3].trim();
    Some(NowPlaying {
        source: format!("Rust · {}", parts[0].trim()),
        title: parts[1].trim().to_string(),
        artist: parts[2].trim().to_string(),
        album: if album.is_empty() {
            None
        } else {
            Some(album.to_string())
        },
        position_ms: parts[4].trim().parse::<u64>().unwrap_or(0),
        duration_ms: parts[5].trim().parse::<u64>().ok().filter(|v| *v > 0),
        is_playing: parts[6].trim().eq_ignore_ascii_case("playing"),
    })
}

/// Executes a remote playback control command received from the website over WebSocket.
#[cfg(target_os = "windows")]
pub fn execute_command(action: &str, position_ms: Option<u64>) -> bool {
    use std::process::Command;

    let (action_ps, fallback_vk) = match action {
        "play" => ("[void](AwaitBool ($sess.TryPlayAsync()))", Some(0xB3u8)),
        "pause" => ("[void](AwaitBool ($sess.TryPauseAsync()))", Some(0xB3u8)),
        "toggle" => ("[void](AwaitBool ($sess.TryTogglePlayPauseAsync()))", Some(0xB3u8)),
        "next" => ("[void](AwaitBool ($sess.TrySkipNextAsync()))", Some(0xB0u8)),
        "previous" => ("[void](AwaitBool ($sess.TrySkipPreviousAsync()))", Some(0xB1u8)),
        "seek" => {
            let ms = position_ms.unwrap_or(0);
            let ticks: i64 = (ms.min(3_600_000) as i64).saturating_mul(10_000);
            let script = format!(
                r#"
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {{ $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' }})[0]
Function AwaitBool($t) {{ $m = $asTaskGeneric.MakeGenericMethod([bool]); $n = $m.Invoke($null, @($t)); $n.Wait(-1) | Out-Null; $n.Result }}
Function AwaitMgr($t) {{ $m = $asTaskGeneric.MakeGenericMethod([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]); $n = $m.Invoke($null, @($t)); $n.Wait(-1) | Out-Null; $n.Result }}
[Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager,Windows.Media.Control,ContentType=WindowsRuntime] | Out-Null
$mgr = AwaitMgr ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync())
$sess = $mgr.GetCurrentSession()
if ($null -eq $sess) {{ exit 1 }}
$tl = $sess.GetTimelineProperties()
$target = [int64]({ticks} + $tl.StartTime.Ticks)
$ok = AwaitBool ($sess.TryChangePlaybackPositionAsync($target))
if (-not $ok) {{ exit 2 }}
"#
            );
            return Command::new("powershell")
                .args(["-NoProfile", "-NonInteractive", "-Command", &script])
                .status()
                .map(|s| s.success())
                .unwrap_or(false);
        }
        _ => return false,
    };

    let ps_script = format!(
        r#"
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {{ $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' }})[0]
Function AwaitBool($t) {{ $m = $asTaskGeneric.MakeGenericMethod([bool]); $n = $m.Invoke($null, @($t)); $n.Wait(-1) | Out-Null; $n.Result }}
Function AwaitMgr($t) {{ $m = $asTaskGeneric.MakeGenericMethod([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]); $n = $m.Invoke($null, @($t)); $n.Wait(-1) | Out-Null; $n.Result }}
[Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager,Windows.Media.Control,ContentType=WindowsRuntime] | Out-Null
$mgr = AwaitMgr ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync())
$sess = $mgr.GetCurrentSession()
if ($null -ne $sess) {{
  {action_ps}
  exit 0
}}
exit 1
"#
    );

    let smtc_ok = Command::new("powershell")
        .args(["-NoProfile", "-NonInteractive", "-Command", &ps_script])
        .status()
        .map(|s| s.success())
        .unwrap_or(false);

    if smtc_ok {
        return true;
    }

    // Fallback to Windows hardware media keys so Chrome/Spotify/VLC always respond
    if let Some(vk) = fallback_vk {
        let vk_script = format!(
            r#"
$sig = '[DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);'
$k = Add-Type -MemberDefinition $sig -Name 'MediaKey' -Namespace 'Win32' -PassThru
$k::keybd_event({vk}, 0, 0, [UIntPtr]::Zero)
$k::keybd_event({vk}, 0, 2, [UIntPtr]::Zero)
"#
        );
        return Command::new("powershell")
            .args(["-NoProfile", "-NonInteractive", "-Command", &vk_script])
            .status()
            .map(|s| s.success())
            .unwrap_or(false);
    }

    false
}

#[cfg(target_os = "macos")]
pub fn execute_command(action: &str, position_ms: Option<u64>) -> bool {
    use std::process::Command;

    let cmd = match action {
        "play" => "play",
        "pause" => "pause",
        "toggle" => "playpause",
        "next" => "next track",
        "previous" => "previous track",
        "seek" => {
            let secs = position_ms.unwrap_or(0) as f64 / 1000.0;
            let script = format!(
                r#"if application "Spotify" is running then
  tell application "Spotify" to set player position to {secs:.2}
else if application "Music" is running then
  tell application "Music" to set player position to {secs:.2}
end if"#
            );
            return Command::new("osascript")
                .arg("-e")
                .arg(&script)
                .status()
                .map(|s| s.success())
                .unwrap_or(false);
        }
        _ => return false,
    };

    let script = format!(
        r#"if application "Spotify" is running then
  tell application "Spotify" to {cmd}
else if application "Music" is running then
  tell application "Music" to {cmd}
end if"#
    );
    Command::new("osascript")
        .arg("-e")
        .arg(&script)
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

#[cfg(target_os = "linux")]
pub fn execute_command(action: &str, position_ms: Option<u64>) -> bool {
    use std::process::Command;

    let args: Vec<String> = match action {
        "play" => vec!["play".into()],
        "pause" => vec!["pause".into()],
        "toggle" => vec!["play-pause".into()],
        "next" => vec!["next".into()],
        "previous" => vec!["previous".into()],
        "seek" => {
            let secs = position_ms.unwrap_or(0) as f64 / 1000.0;
            vec!["position".into(), format!("{secs:.2}")]
        }
        _ => return false,
    };
    Command::new("playerctl")
        .args(&args)
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

#[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
pub fn execute_command(_action: &str, _position_ms: Option<u64>) -> bool {
    false
}
