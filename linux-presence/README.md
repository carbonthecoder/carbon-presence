# Carbon Presence for Linux

Cross-distro presence client for Ubuntu, Debian, Fedora, Arch, Mint, and Pop!_OS (X11 and Wayland).

## Features
- **Media:** MPRIS over `playerctl` (Spotify, Brave, Chrome, Firefox, VLC, mpv).
- **Discord & VC:** Active window title (`xdotool` on X11, `hyprctl` on Hyprland, `swaymsg` on Sway) + active mic detection via `pactl list source-outputs` (PipeWire / PulseAudio). Keeps VC live while gaming or minimized.
- **Hardware & Screen Time:** CPU, RAM, disk, battery, uptime, active screen time, and daily streak via `psutil`.
- **Strict Scrobbling:** Requires 98% track completion and 90% real active playback before queueing.
- **Web UI:** Serves the monochrome dashboard at `http://127.0.0.1:41990` (or native window when `pywebview` is installed).

## Install
```bash
chmod +x install.sh
./install.sh
```

## Pair with Your Hub
Generate a 6-digit code at `https://carbon.is-a.dev/presence/pair` (`pc / linux` -> `linux`), then either enter it at `http://127.0.0.1:41990` or run:
```bash
~/.local/share/carbon-presence/venv/bin/python ~/.local/share/carbon-presence/carbon_presence_linux.py --pair 123456
```

## Uninstall
```bash
systemctl --user disable --now carbon-presence.service
rm -rf ~/.local/share/carbon-presence ~/.config/systemd/user/carbon-presence.service ~/.local/share/applications/carbon-presence.desktop
```
