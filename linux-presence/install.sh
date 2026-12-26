#!/usr/bin/env bash
set -euo pipefail

APP_DIR="$HOME/.local/share/carbon-presence"
SYSTEMD_DIR="$HOME/.config/systemd/user"
DESKTOP_DIR="$HOME/.local/share/applications"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

echo "Installing Carbon Presence for Linux..."

if command -v apt-get >/dev/null 2>&1; then
  sudo apt-get update -y
  sudo apt-get install -y python3 python3-venv playerctl pulseaudio-utils xdotool xprintidle x11-utils
elif command -v dnf >/dev/null 2>&1; then
  sudo dnf install -y python3 playerctl pulseaudio-utils xdotool xprintidle xprop
elif command -v pacman >/dev/null 2>&1; then
  sudo pacman -S --needed --noconfirm python playerctl libpulse xdotool xprintidle xorg-xprop
else
  echo "Warning: install python3, playerctl, pulseaudio-utils (pactl), xdotool, and xprintidle manually."
fi

mkdir -p "$APP_DIR" "$SYSTEMD_DIR" "$DESKTOP_DIR"
cp "$SCRIPT_DIR/carbon_presence_linux.py" "$APP_DIR/carbon_presence_linux.py"
chmod +x "$APP_DIR/carbon_presence_linux.py"

python3 -m venv "$APP_DIR/venv"
"$APP_DIR/venv/bin/pip" install --upgrade pip
"$APP_DIR/venv/bin/pip" install psutil

cat > "$SYSTEMD_DIR/carbon-presence.service" <<EOF
[Unit]
Description=Carbon Presence Linux Daemon
After=network-online.target graphical-session.target

[Service]
Type=simple
ExecStart=$APP_DIR/venv/bin/python $APP_DIR/carbon_presence_linux.py --headless
Restart=always
RestartSec=3

[Install]
WantedBy=default.target
EOF

cat > "$DESKTOP_DIR/carbon-presence.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Carbon Presence
Exec=xdg-open http://127.0.0.1:41990
Terminal=false
Categories=Utility;
EOF

systemctl --user daemon-reload || true
systemctl --user enable --now carbon-presence.service || true

if [ -f "$HOME/.config/carbon-presence/config.json" ]; then
  python3 - <<'PY' 2>/dev/null || true
import json, pathlib
p = pathlib.Path.home() / ".config/carbon-presence/config.json"
d = json.loads(p.read_text(encoding="utf-8"))
u = str(d.get("hub_url", ""))
if "git.carbon.is-a.dev" in u or not u:
    d["hub_url"] = "https://carbon-presence.cleverai001.workers.dev/v1/ingest"
    p.write_text(json.dumps(d, indent=2), encoding="utf-8")
PY
fi

systemctl --user restart carbon-presence.service || true

echo ""
echo "Done. Open http://127.0.0.1:41990 to configure and pair."
echo "Or pair directly: $APP_DIR/venv/bin/python $APP_DIR/carbon_presence_linux.py --pair 123456"
