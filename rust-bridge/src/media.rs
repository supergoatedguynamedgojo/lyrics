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

#[cfg(target_os = "windows")]
mod win_daemon {
    use super::{parse_pipe_record, NowPlaying};
    use std::io::{BufRead, BufReader, BufWriter, Write};
    use std::os::windows::process::CommandExt;
    use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
    use std::sync::{Mutex, OnceLock};

    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    const BOOTSTRAP_PS: &str = r#"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Runtime.WindowsRuntime | Out-Null
$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0]
Function Await($WinRtTask, $ResultType) {
  $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)
  $netTask = $asTask.Invoke($null, @($WinRtTask))
  $netTask.Wait(-1) | Out-Null
  $netTask.Result
}
[Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager,Windows.Media.Control,ContentType=WindowsRuntime] | Out-Null
$mgrType = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]
$propsType = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties]
$mgr = $null
try { $mgr = Await ($mgrType::RequestAsync()) $mgrType } catch { $mgr = $null }
$sig = '[DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);'
$mediaKey = Add-Type -MemberDefinition $sig -Name 'LfMediaKey' -Namespace 'LfWin32' -PassThru

Function EnsureMgr {
  if ($null -eq $script:mgr) {
    try { $script:mgr = Await ($mgrType::RequestAsync()) $mgrType } catch { $script:mgr = $null }
  }
  return $script:mgr
}

Function SendKey([byte]$vk) {
  $mediaKey::keybd_event($vk, 0, 0, [UIntPtr]::Zero)
  $mediaKey::keybd_event($vk, 0, 2, [UIntPtr]::Zero)
}

while (($cmd = [Console]::In.ReadLine()) -ne $null) {
  $cmd = $cmd.Trim()
  if ($cmd -eq 'QUIT') { break }
  try {
    $m = EnsureMgr
    $sess = if ($null -ne $m) { $m.GetCurrentSession() } else { $null }
    if ($cmd -eq 'POLL') {
      if ($null -eq $sess) {
        [Console]::Out.WriteLine('NONE')
      } else {
        $props = Await ($sess.TryGetMediaPropertiesAsync()) $propsType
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
        [Console]::Out.WriteLine('Windows SMTC|||' + $props.Title + '|||' + $props.Artist + '|||' + $props.AlbumTitle + '|||' + $posMs + '|||' + $durMs + '|||' + $status)
      }
    } elseif ($cmd -eq 'PLAY') {
      $ok = $false
      if ($null -ne $sess) { $ok = [bool](Await ($sess.TryPlayAsync()) ([bool])) }
      if (-not $ok) { SendKey 0xB3; $ok = $true }
      [Console]::Out.WriteLine($(if ($ok) { 'OK' } else { 'ERR' }))
    } elseif ($cmd -eq 'PAUSE') {
      $ok = $false
      if ($null -ne $sess) { $ok = [bool](Await ($sess.TryPauseAsync()) ([bool])) }
      if (-not $ok) { SendKey 0xB3; $ok = $true }
      [Console]::Out.WriteLine($(if ($ok) { 'OK' } else { 'ERR' }))
    } elseif ($cmd -eq 'TOGGLE') {
      $ok = $false
      if ($null -ne $sess) { $ok = [bool](Await ($sess.TryTogglePlayPauseAsync()) ([bool])) }
      if (-not $ok) { SendKey 0xB3; $ok = $true }
      [Console]::Out.WriteLine($(if ($ok) { 'OK' } else { 'ERR' }))
    } elseif ($cmd -eq 'NEXT') {
      $ok = $false
      if ($null -ne $sess) { $ok = [bool](Await ($sess.TrySkipNextAsync()) ([bool])) }
      if (-not $ok) { SendKey 0xB0; $ok = $true }
      [Console]::Out.WriteLine($(if ($ok) { 'OK' } else { 'ERR' }))
    } elseif ($cmd -eq 'PREV') {
      $ok = $false
      if ($null -ne $sess) { $ok = [bool](Await ($sess.TrySkipPreviousAsync()) ([bool])) }
      if (-not $ok) { SendKey 0xB1; $ok = $true }
      [Console]::Out.WriteLine($(if ($ok) { 'OK' } else { 'ERR' }))
    } elseif ($cmd.StartsWith('SEEK ')) {
      $ticks = [int64]($cmd.Substring(5))
      $ok = $false
      if ($null -ne $sess) {
        $tl = $sess.GetTimelineProperties()
        $target = [int64]($ticks + $tl.StartTime.Ticks)
        $ok = [bool](Await ($sess.TryChangePlaybackPositionAsync($target)) ([bool]))
      }
      [Console]::Out.WriteLine($(if ($ok) { 'OK' } else { 'ERR' }))
    } else {
      [Console]::Out.WriteLine('ERR')
    }
  } catch {
    $script:mgr = $null
    [Console]::Out.WriteLine('NONE')
  }
  [Console]::Out.Flush()
}
"#;

    struct PsWorker {
        _child: Child,
        stdin: BufWriter<ChildStdin>,
        stdout: BufReader<ChildStdout>,
    }

    impl PsWorker {
        fn spawn() -> Option<Self> {
            let mut child = Command::new("powershell")
                .args([
                    "-NoProfile",
                    "-NonInteractive",
                    "-ExecutionPolicy",
                    "Bypass",
                    "-Command",
                    BOOTSTRAP_PS,
                ])
                .creation_flags(CREATE_NO_WINDOW)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .spawn()
                .ok()?;

            let stdin = BufWriter::new(child.stdin.take()?);
            let stdout = BufReader::new(child.stdout.take()?);
            Some(Self {
                _child: child,
                stdin,
                stdout,
            })
        }

        fn send_line(&mut self, line: &str) -> Option<String> {
            self.stdin.write_all(line.as_bytes()).ok()?;
            self.stdin.write_all(b"\n").ok()?;
            self.stdin.flush().ok()?;
            let mut resp = String::new();
            let n = self.stdout.read_line(&mut resp).ok()?;
            if n == 0 {
                return None;
            }
            Some(resp.trim().to_string())
        }
    }

    // Separate warm workers so Play/Pause/Seek commands NEVER wait behind a media poll
    static POLL_WORKER: OnceLock<Mutex<Option<PsWorker>>> = OnceLock::new();
    static CMD_WORKER: OnceLock<Mutex<Option<PsWorker>>> = OnceLock::new();

    fn run_on(slot: &'static OnceLock<Mutex<Option<PsWorker>>>, line: &str) -> Option<String> {
        let mutex = slot.get_or_init(|| Mutex::new(None));
        let mut guard = mutex.lock().unwrap_or_else(|e| e.into_inner());
        if guard.is_none() {
            *guard = PsWorker::spawn();
        }
        if let Some(worker) = guard.as_mut() {
            if let Some(resp) = worker.send_line(line) {
                return Some(resp);
            }
        }
        // Broken pipe / crashed helper: respawn once transparently
        *guard = PsWorker::spawn();
        guard.as_mut()?.send_line(line)
    }

    pub fn detect() -> Option<NowPlaying> {
        let resp = run_on(&POLL_WORKER, "POLL")?;
        if resp.is_empty() || resp == "NONE" {
            return None;
        }
        parse_pipe_record(&resp)
    }

    pub fn execute(action: &str, position_ms: Option<u64>) -> bool {
        let cmd = match action {
            "play" => "PLAY".to_string(),
            "pause" => "PAUSE".to_string(),
            "toggle" => "TOGGLE".to_string(),
            "next" => "NEXT".to_string(),
            "previous" => "PREV".to_string(),
            "seek" => {
                let ticks: i64 = (position_ms.unwrap_or(0).min(3_600_000) as i64).saturating_mul(10_000);
                format!("SEEK {ticks}")
            }
            _ => return false,
        };
        matches!(run_on(&CMD_WORKER, &cmd).as_deref(), Some("OK"))
    }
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
    win_daemon::detect()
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
    win_daemon::execute(action, position_ms)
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
