# Lyricframe Rust 2-Way Live Bridge

Standalone Rust CLI that reads your currently playing track (Windows SMTC, macOS Spotify / Apple Music, Linux `playerctl`), connects over a **2-way realtime WebSocket** (`/ws/live?role=bridge`) to Lyricframe `/live`, and executes playback commands sent from the website (`play`, `pause`, `toggle`, `next`, `previous`, `seek`).

## Cross-compile to Windows (`.exe`) from Linux or macOS

```bash
# Install MinGW linker once:
#   Ubuntu/Debian: sudo apt install mingw-w64
#   macOS:         brew install mingw-w64
rustup target add x86_64-pc-windows-gnu
cargo build --release --target x86_64-pc-windows-gnu
```

Or run `./build-windows.sh`. Output:
`target/x86_64-pc-windows-gnu/release/lyricframe-bridge.exe`

## Build natively on Windows

```powershell
.\build-windows.ps1
```

Output:
`target\x86_64-pc-windows-msvc\release\lyricframe-bridge.exe`

## Usage

> **PowerShell tip:** Always prefix the executable with `.\` in the current folder.

Watch your active media player over 2-way WebSocket (Windows PowerShell):

```powershell
.\lyricframe-bridge.exe --url https://your-app-url
```

On macOS / Linux:

```bash
./lyricframe-bridge --url https://your-app-url
```

Push a single track manually via instant HTTP:

```powershell
.\lyricframe-bridge.exe --url https://your-app-url --track "Starlight Meridian" --artist "Kaelen North"
```

If `LIVE_BRIDGE_TOKEN` is configured on the server, pass `--token YOUR_TOKEN` or set `LIVE_BRIDGE_TOKEN` in your environment.
