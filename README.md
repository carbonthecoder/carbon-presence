# carbon-presence

Self-hosted, cross-device presence hub and native clients for Windows, Linux, Android, and Android TV.

## Components

- `carbon-presence-rs/` - Native Rust desktop client (`eframe`/`egui`, Win32/SMTC, Linux support) compiled by GitHub Actions
- `presence-hub/` - Node.js REST, WebSocket, and SVG badge hub with Docker Compose setup
- `windows-presence/` - Legacy Python Windows client
- `linux-presence/` - Legacy Python Linux daemon
- `android-presence/` - Android and Android TV client with QR/6-digit pairing and media/Discord detection

## Desktop binary downloads

GitHub Actions builds `CarbonPresence-Windows.exe` and `carbon-presence-linux-x86_64` on every push touching `carbon-presence-rs/`. Open the **Actions** tab (or **Releases** on `v*` tags) to download the built binaries without installing Rust locally.

## Quick start (hub)

```bashs
cd presence-hub
cp .env.example .env
docker compose up -d
```

## License(its cool ikr)

MIT
