$ErrorActionPreference = "Stop"

Write-Host "Ensuring Windows MSVC Rust target is installed..."
rustup target add x86_64-pc-windows-msvc

Write-Host "Building standalone static lyricframe-bridge.exe..."
cargo build --release --target x86_64-pc-windows-msvc

Write-Host "Done: target\x86_64-pc-windows-msvc\release\lyricframe-bridge.exe"
