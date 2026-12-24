# carbon-presence

Self-hosted, cross-device presence hub and native clients for Windows, Linux, Android, and Android TV.

## Components

- presence-hub/ - Node.js REST, WebSocket, and SVG badge hub with Docker Compose setup
- windows-presence/ - Windows tray app with WebView2 UI, Discord presence parser, game detection, and scrobble queue
- linux-presence/ - Linux tray daemon with MPRIS media support, Discord parser, and systemd install script
- ndroid-presence/ - Android and Android TV client with QR/6-digit pairing and media/Discord detection

## Quick start (hub)

`ash
cd presence-hub
cp .env.example .env
docker compose up -d
`

## License

MIT
