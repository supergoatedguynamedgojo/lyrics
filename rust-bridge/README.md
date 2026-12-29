# Lyricframe Standalone Rust Server & Bridge (v3)

All-in-one Rust executable that:
1. Serves your built frontend from the `site/` folder (with SPA routing & automatic fallback to `dist/`).
2. Hosts the **2-way realtime WebSocket** hub at `/ws/live` (live track updates + remote `play`/`pause`/`toggle`/`next`/`previous`/`seek` commands).
3. Watches your OS media player natively (Windows SMTC, macOS Spotify / Apple Music, Linux `playerctl`).
4. Exposes local API endpoints directly from Rust (`/api/lyrics/search`, `/api/lyrics/fetch`, `/api/artwork-proxy`, `/api/live/current`, `/api/live/update`, `/api/live/command`, `/api/health`).

## Quick Start (All-in-One Local Mode)

1. Download **both** `lyricframe-bridge-rust.zip` and `site.zip` from **Bridge Setup** in Lyricframe.
2. Build `lyricframe-bridge.exe` (instructions below).
3. Place the extracted `site\` folder right next to `lyricframe-bridge.exe`:

```text
lyricframe/
├── lyricframe-bridge.exe
└── site/
    ├── index.html
    └── assets/...
```

4. Run in **Windows PowerShell** (always prefix local executables with `.\`):

```powershell
.\lyricframe-bridge.exe
```

5. Open `http://127.0.0.1:3000/live` in your browser and play music.

## Options

| Flag | Default | Description |
| --- | --- | --- |
| `--host` | `127.0.0.1` | Bind address (localhost-only by default) |
| `--port` | `3000` | Port for HTTP website, APIs, and `/ws/live` |
| `--site-dir` | `site` | Folder containing the built web app (`index.html`) |
| `--interval` | `800` | Media player polling interval in ms |
| `--remote <URL>` | none | Optional: connect as a remote 2-way WS bridge client instead of hosting locally |
| `--token <TOK>` | env `LIVE_BRIDGE_TOKEN` | Optional Bearer token for bridge/update endpoints |
| `--track "<title>"` | none | One-shot manual track push |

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

## Optional: Remote Cloud Bridge Mode

To push your desktop media session to a hosted Lyricframe URL instead of serving locally:

```powershell
.\lyricframe-bridge.exe --remote https://your-app-url
```
