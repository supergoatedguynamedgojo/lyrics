#!/usr/bin/env bash
set -euo pipefail

echo "Installing Rust Windows GNU target..."
rustup target add x86_64-pc-windows-gnu

if ! command -v x86_64-w64-mingw32-gcc >/dev/null 2>&1; then
  echo "Missing MinGW cross-linker (x86_64-w64-mingw32-gcc)."
  echo "Install it via:"
  echo "  Debian/Ubuntu: sudo apt install mingw-w64"
  echo "  macOS (Homebrew): brew install mingw-w64"
  echo "  Arch: sudo pacman -S mingw-w64-gcc"
  exit 1
fi

echo "Building standalone Windows binary..."
cargo build --release --target x86_64-pc-windows-gnu
echo "Done: target/x86_64-pc-windows-gnu/release/lyricframe-bridge.exe"
