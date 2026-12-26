#!/usr/bin/env python3
"""
Carbon Presence for Linux (X11 + Wayland)
Supports Ubuntu, Debian, Fedora, Arch, Mint, Pop!_OS.
Uses MPRIS (playerctl) for media, PipeWire/PulseAudio (pactl) for Discord VC,
psutil for hardware stats, and pywebview (GTK/WebKitGTK) or browser for UI.
"""

import ctypes
import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time
import traceback
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import psutil

APP_VERSION = "2.1.0"
DEFAULT_HUB_URL = "https://carbon-presence.cleverai001.workers.dev/v1/ingest"
DATA_DIR = os.path.join(os.path.expanduser("~"), ".config", "carbon-presence")
CONFIG_FILE = os.path.join(DATA_DIR, "config.json")
USAGE_FILE = os.path.join(DATA_DIR, "app_usage.json")
QUEUE_FILE = os.path.join(DATA_DIR, "presence_queue.json")
AUTOSTART_FILE = os.path.join(os.path.expanduser("~"), ".config", "autostart", "carbon-presence.desktop")
UI_PORT = 41990
UI_URL = f"http://127.0.0.1:{UI_PORT}"

os.makedirs(DATA_DIR, exist_ok=True)

DEFAULT_DISCORD_LINES = {
    "scrolling_detail": "on discord",
    "scrolling_state": "online",
    "afk_detail": "afking",
    "afk_state": "discord",
    "late_night_detail": "late night",
    "late_night_state": "on discord",
    "weekend_detail": "on discord",
    "weekend_state": "weekend",
    "vc_detail": "in vc",
    "vc_music_detail": "in vc · listening",
    "friends_detail": "friends list",
    "friends_state": "on discord",
    "requests_detail": "message requests",
    "requests_state": "on discord",
    "shop_detail": "browsing shop",
    "shop_state": "discord",
    "discover_detail": "browsing servers",
    "discover_state": "discord",
    "settings_detail": "in settings",
    "settings_state": "discord",
    "group_dm_detail": "in group dm",
    "group_dm_afk_detail": "afking in group dm",
    "group_dm_state": "discord",
    "masked_dm_detail": "in a private dm",
    "masked_dm_state": "direct message",
    "return_flash_prefix": "back in",
    "lurking_prefix": "in",
    "afking_prefix": "afking in",
    "dm_prefix": "dm with",
    "late_lurking_prefix": "3am in",
    "typing_prefix": "typing in",
    "post_coding_detail": "off editor",
    "post_coding_state": "on discord",
}

DISCORD_PRESETS = {
    "locked_in": {
        "dm_privacy_mode": "all",
        "mask_dms": True,
        "discord_sticky_note": "locked in",
        "discord_custom_lines": {
            "scrolling_detail": "on discord",
            "scrolling_state": "locked in",
            "masked_dm_detail": "busy right now",
        },
    },
    "ghosting": {
        "dm_privacy_mode": "all",
        "mask_dms": True,
        "discord_sticky_note": "brb",
        "discord_custom_lines": {
            "scrolling_detail": "afking",
            "scrolling_state": "away",
            "masked_dm_detail": "in a private dm",
        },
    },
    "minimal": {
        "dm_privacy_mode": "list",
        "mask_dms": False,
        "discord_minimal_mode": True,
        "discord_sticky_note": "",
        "discord_custom_lines": dict(DEFAULT_DISCORD_LINES),
    },
    "chill": {
        "dm_privacy_mode": "list",
        "mask_dms": False,
        "discord_minimal_mode": False,
        "discord_sticky_note": "",
        "discord_custom_lines": dict(DEFAULT_DISCORD_LINES),
    },
}

DEFAULT_CONFIG = {
    "hub_url": DEFAULT_HUB_URL,
    "token": "",
    "sync_enabled": True,
    "share_music": True,
    "share_watching": True,
    "auto_game_exe": True,
    "workspace_detector": True,
    "afk_idle": True,
    "skip_shorts": True,
    "start_with_login": True,
    "mask_dms": False,
    "dm_privacy_mode": "off",
    "private_dm_users": [],
    "private_dm_aliases": {},
    "dm_auto_mask_enabled": False,
    "dm_auto_mask_start": 23,
    "dm_auto_mask_end": 7,
    "hide_discord": False,
    "discord_minimal_mode": False,
    "discord_late_night": True,
    "discord_weekend": True,
    "discord_smart_verbs": True,
    "discord_high_ping": True,
    "discord_return_flash": True,
    "discord_post_coding_break": True,
    "discord_obs_safe_mode": True,
    "discord_fullscreen_privacy": True,
    "discord_rotate_enabled": False,
    "discord_rotate_mins": 5,
    "discord_rotating_subtitles": ["online", "on discord"],
    "discord_afk_sec": 45,
    "discord_minimized_hold_sec": 180,
    "discord_sticky_note": "",
    "discord_session_clock_mode": "channel",
    "discord_server_nicknames": {},
    "discord_server_moods": {},
    "discord_server_links": {},
    "blocked_discord_servers": [],
    "blocked_discord_channels": [],
    "discord_keyword_redact": ["otp", "password", "bank", "invoice", "secret"],
    "discord_custom_lines": dict(DEFAULT_DISCORD_LINES),
    "snooze_until": 0.0,
    "allowed_apps": [
        "spotify",
        "brave",
        "chromium",
        "chrome",
        "google-chrome",
        "firefox",
        "vlc",
        "mpv",
        "code",
        "cursor",
        "zed",
        "discord",
        "vesktop",
        "webcord",
    ],
}

MUSIC_HINTS = ("spotify", "rhythmbox", "strawberry", "clementine", "cmus", "mpd", "youtube music", "tidal", "feishin")
VIDEO_HINTS = ("vlc", "mpv", "netflix", "prime", "disney", "hotstar", "stremio", "plex", "youtube", "firefox", "chrome", "chromium", "brave")
EDITOR_NAMES = {"code", "code-oss", "codium", "cursor", "zed", "nvim", "vim", "antigravity", "windsurf"}
GAME_ALIASES = {
    "cs2": "Counter-Strike 2",
    "dota2": "Dota 2",
    "valheim": "Valheim",
    "minecraft": "Minecraft",
    "prismlauncher": "Minecraft",
    "sober": "ROBLOX",
    "lutris": "Lutris Game",
    "eldenring": "ELDEN RING",
    "cyberpunk2077": "Cyberpunk 2077",
    "hollow_knight": "Hollow Knight",
    "terraria": "Terraria",
    "stardew": "Stardew Valley",
}
NON_GAME_NAMES = {
    "spotify", "discord", "vesktop", "webcord", "code", "code-oss", "codium", "cursor",
    "zed", "antigravity", "brave", "chrome", "chromium", "firefox", "vlc", "mpv", "obs",
}

_dc_afk_tracker = {"was_afk": False, "returned_until": 0.0}
_dc_recent_history = []
_usage_last_tick = time.time()


def _run(cmd, timeout=1.5):
    try:
        res = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
        if res.returncode == 0:
            return res.stdout.strip()
    except Exception:
        pass
    return ""


def _has(bin_name):
    return shutil.which(bin_name) is not None


def load_config():
    cfg = dict(DEFAULT_CONFIG)
    if os.path.exists(CONFIG_FILE):
        try:
            with open(CONFIG_FILE, "r", encoding="utf-8") as f:
                data = json.load(f)
                if isinstance(data, dict):
                    cfg.update(data)
        except Exception:
            pass
    return cfg


def save_config(cfg):
    try:
        tmp = f"{CONFIG_FILE}.tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(cfg, f, indent=2)
        os.replace(tmp, CONFIG_FILE)
    except Exception as e:
        print("[config] save error:", e, flush=True)


def set_linux_autostart(enabled: bool):
    try:
        os.makedirs(os.path.dirname(AUTOSTART_FILE), exist_ok=True)
        if not enabled:
            if os.path.exists(AUTOSTART_FILE):
                os.remove(AUTOSTART_FILE)
            return
        script = os.path.abspath(__file__)
        entry = (
            "[Desktop Entry]\n"
            "Type=Application\n"
            "Name=Carbon Presence\n"
            f"Exec={sys.executable} {script} --minimized\n"
            "Terminal=false\n"
            "X-GNOME-Autostart-enabled=true\n"
        )
        with open(AUTOSTART_FILE, "w", encoding="utf-8") as f:
            f.write(entry)
    except Exception:
        pass


def _load_queue():
    if not os.path.exists(QUEUE_FILE):
        return []
    try:
        with open(QUEUE_FILE, "r", encoding="utf-8") as f:
            data = json.load(f)
            return data if isinstance(data, list) else []
    except Exception:
        return []


def _save_queue(q):
    try:
        with open(QUEUE_FILE, "w", encoding="utf-8") as f:
            json.dump(q[-100:], f)
    except Exception:
        pass


def is_music_ad(title, artist, duration_ms=0):
    t = (title or "").strip().lower()
    a = (artist or "").strip().lower()
    if not t:
        return True
    if t in ("advertisement", "spotify", "ad") or (duration_ms and 0 < duration_ms < 25000 and not a):
        return True
    return False


def get_linux_uptime_seconds():
    try:
        with open("/proc/uptime", "r", encoding="utf-8") as f:
            return int(float(f.read().split()[0]))
    except Exception:
        return 0


def get_idle_seconds():
    if _has("xprintidle") and os.environ.get("DISPLAY"):
        out = _run(["xprintidle"], timeout=1.0)
        if out.isdigit():
            return int(out) / 1000.0
    if _has("swayidle"):
        return 0.0
    return 0.0


def get_active_window():
    """Returns (proc_name, window_title, is_fullscreen) across Hyprland, Sway, KDE, and X11."""
    # 1. Hyprland (Wayland)
    if os.environ.get("HYPRLAND_INSTANCE_SIGNATURE") and _has("hyprctl"):
        raw = _run(["hyprctl", "activewindow", "-j"], timeout=1.0)
        if raw:
            try:
                j = json.loads(raw)
                cls = str(j.get("class") or j.get("initialClass") or "").lower()
                title = str(j.get("title") or "")
                fs = bool(j.get("fullscreen", False))
                return cls, title, fs
            except Exception:
                pass

    # 2. Sway (Wayland)
    if os.environ.get("SWAYSOCK") and _has("swaymsg"):
        raw = _run(["swaymsg", "-t", "get_tree"], timeout=1.5)
        if raw:
            try:
                def _find_focused(node):
                    if node.get("focused"):
                        return node
                    for ch in (node.get("nodes") or []) + (node.get("floating_nodes") or []):
                        f = _find_focused(ch)
                        if f:
                            return f
                    return None
                f = _find_focused(json.loads(raw))
                if f:
                    app_id = str(f.get("app_id") or (f.get("window_properties") or {}).get("class") or "").lower()
                    title = str(f.get("name") or "")
                    fs = bool(f.get("fullscreen_mode", 0))
                    return app_id, title, fs
            except Exception:
                pass

    # 3. X11 (xdotool / xprop)
    if os.environ.get("DISPLAY") and _has("xdotool"):
        wid = _run(["xdotool", "getactivewindow"], timeout=1.0)
        if wid and wid.isdigit():
            title = _run(["xdotool", "getwindowname", wid], timeout=1.0)
            pid_str = _run(["xdotool", "getwindowpid", wid], timeout=1.0)
            pname = ""
            if pid_str.isdigit():
                try:
                    pname = psutil.Process(int(pid_str)).name().lower()
                except Exception:
                    pass
            fs = False
            if _has("xprop"):
                wm_state = _run(["xprop", "-id", wid, "_NET_WM_STATE"], timeout=1.0)
                fs = "_NET_WM_STATE_FULLSCREEN" in wm_state
            return pname, title, fs

    return "", "", False


def is_discord_running():
    try:
        for p in psutil.process_iter(["name"]):
            n = (p.info.get("name") or "").lower()
            if n in ("discord", "discordcanary", "discordptb", "vesktop", "webcord"):
                return True
    except Exception:
        pass
    return False


def is_discord_mic_in_use():
    """PipeWire / PulseAudio check for active Discord / WebRTC mic capture."""
    if not _has("pactl"):
        return False
    out = _run(["pactl", "list", "source-outputs"], timeout=1.2)
    if not out:
        return False
    low = out.lower()
    return any(tok in low for tok in ("discord", "vesktop", "webcord", "webrtc voiceengine"))


def get_linux_media(cfg):
    """Read active MPRIS playback via playerctl."""
    if not _has("playerctl"):
        return None
    if not cfg.get("share_music", True) and not cfg.get("share_watching", True):
        return None
    fmt = "{{playerName}}\t{{status}}\t{{xesam:title}}\t{{xesam:artist}}\t{{xesam:album}}\t{{mpris:length}}\t{{position}}"
    raw = _run(["playerctl", "metadata", "--format", fmt], timeout=1.5)
    if not raw:
        return None
    parts = raw.split("\t")
    if len(parts) < 7:
        return None
    player, status, title, artist, album, length_us, pos_us = [p.strip() for p in parts[:7]]
    if not title:
        return None
    p_low = player.lower()
    is_playing = status.lower() == "playing"
    is_paused = status.lower() == "paused"
    if not is_playing and not is_paused:
        return None
    dur_ms = int(int(length_us) / 1000) if length_us.isdigit() else 0
    pos_ms = int(int(pos_us) / 1000) if pos_us.isdigit() else 0
    if is_music_ad(title, artist, dur_ms):
        return None
    if cfg.get("skip_shorts", True) and ("shorts" in title.lower() or (0 < dur_ms < 62000 and "youtube" in p_low)):
        return None
    kind = "music" if any(h in p_low for h in MUSIC_HINTS) else ("watching" if any(h in p_low for h in VIDEO_HINTS) else "music")
    if kind == "music" and not cfg.get("share_music", True):
        return None
    if kind == "watching" and not cfg.get("share_watching", True):
        return None
    now_ms = int(time.time() * 1000)
    return {
        "kind": kind,
        "app": player,
        "title": title,
        "artist": artist or "Unknown Artist",
        "album": album,
        "isPlaying": is_playing,
        "isPaused": is_paused,
        "isAd": False,
        "positionMs": pos_ms,
        "durationMs": dur_ms or (180000 if kind == "music" else 0),
        "startedAt": now_ms - pos_ms if is_playing else None,
        "pausedAt": now_ms if is_paused else None,
    }


def detect_game(cfg, proc_name, title):
    if not cfg.get("auto_game_exe", True):
        return None
    p_low = (proc_name or "").lower()
    if not p_low or p_low in NON_GAME_NAMES:
        return None
    for k, alias in GAME_ALIASES.items():
        if k in p_low:
            return alias
    # Also detect Steam games via running wine/proton/steamapps process
    try:
        for p in psutil.process_iter(["name", "cmdline"]):
            cmd = " ".join(p.info.get("cmdline") or []).lower()
            if "steamapps/common/" in cmd:
                seg = cmd.split("steamapps/common/", 1)[1].split("/", 1)[0].strip()
                if seg and seg not in ("steamworks shared", "proton"):
                    return seg.title()
    except Exception:
        pass
    return None


def _is_ignored_dc_title(raw_lbl):
    low = (raw_lbl or "").strip().lower()
    if not low or low in ("discord", "home", "discord updater", "updating discord", "starting"):
        return True
    if any(tok in low for tok in ("discord.com/", "discordapp.com/", "http://", "https://", "app?_=", "updater")):
        return True
    return False


def _record_dc_history(kind, label):
    lbl = (label or "").strip()
    if _is_ignored_dc_title(lbl):
        return
    entry = {"kind": kind, "label": lbl}
    for i, item in enumerate(_dc_recent_history):
        if item.get("kind") == kind and item.get("label", "").lower() == lbl.lower():
            _dc_recent_history.pop(i)
            break
    _dc_recent_history.insert(0, entry)
    del _dc_recent_history[10:]


def _update_dc_return_flash(idle_sec):
    now = time.time()
    if idle_sec >= 120.0:
        _dc_afk_tracker["was_afk"] = True
    elif idle_sec < 10.0 and _dc_afk_tracker["was_afk"]:
        _dc_afk_tracker["was_afk"] = False
        _dc_afk_tracker["returned_until"] = now + 10.0
    return now < _dc_afk_tracker["returned_until"]


def _is_hour_in_window(hour, start_h, end_h):
    if start_h == end_h:
        return True
    if start_h < end_h:
        return start_h <= hour < end_h
    return hour >= start_h or hour < end_h


def _smart_discord_verb(chan, lines, is_idle=False, just_returned=False, is_late_night=False, smart_verbs=True):
    if is_idle:
        return lines.get("afking_prefix", "afking in")
    if just_returned:
        return lines.get("return_flash_prefix", "back in")
    if smart_verbs:
        c = (chan or "").lower()
        if re.search(r"(rules|announc|news|changelog|updates|welcome|info)", c):
            return "reading"
        if re.search(r"(dev|code|build|ship|bug|git|repo|tech|backend|frontend)", c):
            return "building in"
        if re.search(r"(meme|shitpost|random|off-topic|offtopic|media|clips)", c):
            return "scrolling"
        if re.search(r"(help|support|ask|question|debug)", c):
            return "asking in"
    return lines.get("late_lurking_prefix", "3am in") if is_late_night else lines.get("lurking_prefix", "in")


def parse_discord_status(dc_title, cfg, in_vc=False, is_idle=False, just_returned=False, vc_with_music=False, post_coding=False, obs_active=False, fullscreen_privacy=False):
    minimal = bool(cfg.get("discord_minimal_mode", False))
    lines = dict(DEFAULT_DISCORD_LINES)
    if not minimal and isinstance(cfg.get("discord_custom_lines"), dict):
        for k, v in cfg["discord_custom_lines"].items():
            if isinstance(v, str) and v.strip():
                lines[k] = v.strip()

    unread_m = re.match(r"^\((\d+)\)\s*", dc_title or "")
    unread = int(unread_m.group(1)) if unread_m else 0
    clean = re.sub(r"^\(\d+\)\s*", "", dc_title or "").strip()
    clean = re.sub(r"\s*[-\u2013\u2014]\s*(Discord|Vesktop|WebCord)$", "", clean, flags=re.IGNORECASE).strip()
    channel_key = clean.lower() or "home"

    ist_now = datetime.utcfromtimestamp(time.time() + 19800)
    is_late = bool(cfg.get("discord_late_night", True)) and (0 <= ist_now.hour < 5)
    is_wknd = bool(cfg.get("discord_weekend", True)) and (ist_now.weekday() >= 5)
    safe_mode = bool((obs_active and cfg.get("discord_obs_safe_mode", True)) or (fullscreen_privacy and cfg.get("discord_fullscreen_privacy", True)))

    nick_map = {str(k).lower().strip(): str(v).strip() for k, v in (cfg.get("discord_server_nicknames") or {}).items()}
    mood_map = {str(k).lower().strip(): str(v).strip() for k, v in (cfg.get("discord_server_moods") or {}).items()}
    link_map = {str(k).lower().strip(): str(v).strip() for k, v in (cfg.get("discord_server_links") or {}).items()}
    blk_s = {str(x).lower().strip() for x in (cfg.get("blocked_discord_servers") or []) if str(x).strip()}
    blk_c = {str(x).lower().strip() for x in (cfg.get("blocked_discord_channels") or []) if str(x).strip()}
    redact = [str(w).lower().strip() for w in (cfg.get("discord_keyword_redact") or []) if str(w).strip()]

    priv_mode = str(cfg.get("dm_privacy_mode") or ("all" if cfg.get("mask_dms") else "off")).lower()
    if cfg.get("dm_auto_mask_enabled") and _is_hour_in_window(ist_now.hour, int(cfg.get("dm_auto_mask_start", 23)), int(cfg.get("dm_auto_mask_end", 7))):
        if priv_mode == "off":
            priv_mode = "all"
    if safe_mode:
        priv_mode = "all"

    priv_users = {str(u).lower().strip().lstrip("@") for u in (cfg.get("private_dm_users") or []) if str(u).strip()}
    alias_map = {str(k).lower().strip().lstrip("@"): str(v).strip() for k, v in (cfg.get("private_dm_aliases") or {}).items()}
    sticky = str(cfg.get("discord_sticky_note") or "").strip()

    def _finish(st, dt, srv_url=None):
        if not safe_mode:
            if bool(cfg.get("discord_high_ping", True)) and unread >= 10:
                st = f"getting pinged ({unread})"
            elif unread > 0:
                st = f"{st} · {unread} {'ping' if unread == 1 else 'pings'}"
        if sticky:
            st = f"{st} · {sticky[:28]}"
        return st, dt, channel_key, srv_url

    if redact and clean and any(w in clean.lower() for w in redact):
        return _finish(lines["masked_dm_state"], "in a private chat")

    parts = re.split(r"\s+(?:\||\u2022|[-\u2013\u2014])\s+", clean)
    if len(parts) >= 2:
        if len(parts) >= 3:
            chan, raw_srv = f'"{parts[0].strip()[:30]}"', parts[-1].strip()
        else:
            left, right = parts[0].strip(), parts[1].strip()
            raw_srv, chan = (left, right) if right.startswith("#") and not left.startswith("#") else (right, left)
        _record_dc_history("server", raw_srv)
        _record_dc_history("channel", chan)
        if safe_mode or raw_srv.lower() in blk_s or chan.lower() in blk_c or chan.lower().lstrip("#") in blk_c:
            if in_vc:
                return _finish("discord", lines["vc_music_detail"] if vc_with_music else lines["vc_detail"])
            return _finish(lines["scrolling_state"], lines["scrolling_detail"])
        srv_name = nick_map.get(raw_srv.lower(), raw_srv)[:30]
        srv_url = link_map.get(raw_srv.lower()) or link_map.get(srv_name.lower())
        st_line = (mood_map.get(raw_srv.lower()) or mood_map.get(srv_name.lower()) or f"on {srv_name}")[:38]
        if in_vc:
            return _finish(st_line, lines["vc_music_detail"] if vc_with_music else lines["vc_detail"], srv_url)
        verb = _smart_discord_verb(chan, lines, is_idle=is_idle, just_returned=just_returned and bool(cfg.get("discord_return_flash", True)), is_late_night=is_late, smart_verbs=bool(cfg.get("discord_smart_verbs", True)))
        return _finish(st_line, f"{verb} {chan[:38]}", srv_url)

    if in_vc:
        return _finish("discord", lines["vc_music_detail"] if vc_with_music else lines["vc_detail"])
    low = clean.lower()
    if not clean or _is_ignored_dc_title(low):
        if is_idle:
            return _finish(lines["afk_state"], lines["afk_detail"])
        if post_coding and cfg.get("discord_post_coding_break", True):
            return _finish(lines["post_coding_state"], lines["post_coding_detail"])
        if is_late:
            return _finish(lines["late_night_state"], lines["late_night_detail"])
        if is_wknd:
            return _finish(lines["weekend_state"], lines["weekend_detail"])
        return _finish(lines["scrolling_state"], lines["scrolling_detail"])
    if low == "friends":
        return _finish(lines["friends_state"], lines["friends_detail"])
    if low == "message requests":
        return _finish(lines["requests_state"], lines["requests_detail"])
    if low in ("nitro", "shop", "quests"):
        return _finish(lines["shop_state"], lines["shop_detail"])
    if low in ("discover", "server discovery"):
        return _finish(lines["discover_state"], lines["discover_detail"])
    if "settings" in low:
        return _finish(lines["settings_state"], lines["settings_detail"])
    if clean.startswith("@"):
        uname = clean.lstrip("@").strip().lower()
        _record_dc_history("dm", clean)
        if not safe_mode and uname in alias_map:
            return _finish(lines["masked_dm_state"], alias_map[uname])
        if priv_mode == "all" or (priv_mode == "list" and uname in priv_users):
            return _finish(lines["masked_dm_state"], lines["masked_dm_detail"])
        return _finish("direct message", f"{lines['dm_prefix']} {clean[:34]}")
    if "," in clean:
        if priv_mode != "off":
            return _finish(lines["masked_dm_state"], "in a private group dm")
        return _finish(lines["group_dm_state"], lines["group_dm_afk_detail"] if is_idle else lines["group_dm_detail"])
    _record_dc_history("dm", clean)
    if priv_mode == "all" or (priv_mode == "list" and low in priv_users):
        return _finish(lines["masked_dm_state"], lines["masked_dm_detail"])
    return _finish("direct message", f"dm with {clean[:34]}")


def update_screen_time(active_app, active_game, paused=False):
    global _usage_last_tick
    now = time.time()
    elapsed = min(15.0, max(0.0, now - _usage_last_tick))
    _usage_last_tick = now

    data = {"daily_history": {}, "last_played_game": None, "last_played_at": None}
    if os.path.exists(USAGE_FILE):
        try:
            with open(USAGE_FILE, "r", encoding="utf-8") as f:
                loaded = json.load(f)
                if isinstance(loaded, dict):
                    data.update(loaded)
        except Exception:
            pass

    today_str = datetime.now().strftime("%Y-%m-%d")
    now_dt = datetime.now()
    week_start_str = (now_dt - timedelta(days=(now_dt.weekday() + 1) % 7)).strftime("%Y-%m-%d")
    cutoff_30_str = (now_dt - timedelta(days=30)).strftime("%Y-%m-%d")
    dh = data.setdefault("daily_history", {})
    today_entry = dh.setdefault(today_str, {"apps": {}, "games": {}})

    if not paused:
        if active_app:
            today_entry["apps"][active_app] = today_entry["apps"].get(active_app, 0.0) + elapsed
        if active_game:
            today_entry["games"][active_game] = today_entry["games"].get(active_game, 0.0) + elapsed
            data["last_played_game"] = active_game
            data["last_played_at"] = int(now * 1000)
        try:
            with open(USAGE_FILE, "w", encoding="utf-8") as f:
                json.dump(data, f)
        except Exception:
            pass

    today_min = int(sum(today_entry["apps"].values()) // 60)
    week_apps, week_sec, week_game_sec, month_game_sec = {}, 0.0, 0.0, 0.0
    for d_key, ent in dh.items():
        if d_key >= week_start_str:
            for ak, sv in (ent.get("apps") or {}).items():
                week_apps[ak] = week_apps.get(ak, 0.0) + sv
                week_sec += sv
            for gk, sv in (ent.get("games") or {}).items():
                week_game_sec += sv
        if d_key >= cutoff_30_str:
            for gk, sv in (ent.get("games") or {}).items():
                month_game_sec += sv

    most_used = max(week_apps, key=week_apps.get) if week_apps else active_app
    most_used_min = int(week_apps.get(most_used, 0.0) // 60) if most_used else 0

    streak = 0
    for off in range(0, 60):
        dk = (now_dt - timedelta(days=off)).strftime("%Y-%m-%d")
        ent = dh.get(dk) or {}
        if sum((ent.get("apps") or {}).values()) + sum((ent.get("games") or {}).values()) >= 60:
            streak += 1
        elif off == 0:
            continue
        else:
            break

    return {
        "today_minutes": today_min,
        "week_hours": f"{int(week_sec // 3600)}h {int((week_sec % 3600) // 60):02d}m this week",
        "most_used": most_used,
        "most_used_week_minutes": most_used_min,
        "week_game_minutes": int(week_game_sec // 60),
        "month_game_minutes": int(month_game_sec // 60),
        "active_app": active_app or most_used,
        "last_played_game": data.get("last_played_game"),
        "last_played_at": data.get("last_played_at"),
        "streak_days": streak,
    }


def get_hardware_stats():
    batt = psutil.sensors_battery()
    ram = psutil.virtual_memory()
    disk = psutil.disk_usage("/")
    cpu_pct = round(psutil.cpu_percent(interval=0.2), 1)
    return {
        "battery": {"percent": round(batt.percent) if batt else 100, "charging": bool(batt.power_plugged) if batt else True},
        "ram": {"total_gb": round(ram.total / (1024 ** 3), 1), "used_gb": round(ram.used / (1024 ** 3), 1), "percent": ram.percent},
        "disk": {"total_gb": round(disk.total / (1024 ** 3)), "used_gb": round(disk.used / (1024 ** 3)), "percent": round(disk.percent)},
        "cpu": {"percent": cpu_pct},
        "uptime_seconds": get_linux_uptime_seconds(),
    }


class AppState:
    def __init__(self):
        self.cfg = load_config()
        self.lock = threading.Lock()
        self.stop_event = threading.Event()
        self.status = "starting"
        self.last_ok = False
        self.last_sync_at = ""
        self.live_media = None
        self.live_game = None
        self.live_workspace = None
        self.live_workspace_app = None
        self.live_workspace_detail = None
        self.live_hw = {}
        self.live_idle = "active"
        self.queue_len = len(_load_queue())
        self.show_window_cb = None

    def snapshot(self):
        with self.lock:
            return {
                "version": APP_VERSION,
                "status": self.status,
                "lastOk": self.last_ok,
                "lastSyncAt": self.last_sync_at,
                "queueLen": self.queue_len,
                "media": self.live_media,
                "game": self.live_game,
                "workspace": self.live_workspace,
                "workspaceApp": self.live_workspace_app,
                "workspaceDetail": self.live_workspace_detail,
                "idleState": self.live_idle,
                "hw": self.live_hw,
                "config": dict(self.cfg),
                "discordHistory": list(_dc_recent_history),
            }


def pair_with_code(state: AppState, code: str):
    hub_url = state.cfg.get("hub_url", DEFAULT_HUB_URL).strip()
    base = re.sub(r"/v1/ingest/?$", "", hub_url).rstrip("/")
    req = urllib.request.Request(
        f"{base}/v1/pair/claim",
        data=json.dumps({"code": str(code).strip(), "device": "linux"}).encode("utf-8"),
        headers={"Content-Type": "application/json", "User-Agent": "CarbonPresence-Linux/2.1.0"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=8) as res:
            j = json.loads(res.read().decode("utf-8"))
            if j.get("token"):
                with state.lock:
                    state.cfg["token"] = j["token"]
                    if j.get("hubUrl"):
                        state.cfg["hub_url"] = j["hubUrl"]
                    save_config(state.cfg)
                return {"ok": True}
            return {"ok": False, "error": j.get("error") or "pair failed"}
    except Exception as e:
        return {"ok": False, "error": str(e)}


def _detect_linux_os():
    os_id = "linux"
    os_label = "linux"
    try:
        data = {}
        with open("/etc/os-release", "r", encoding="utf-8") as f:
            for raw in f:
                if "=" in raw:
                    k, v = raw.strip().split("=", 1)
                    data[k] = v.strip().strip('"').strip("'")
        raw_id = (data.get("ID") or "").lower()
        name = (data.get("NAME") or data.get("PRETTY_NAME") or "linux").strip()
        if "endeavour" in raw_id or "endeavour" in name.lower():
            return "endeavouros", "endeavour linux"
        os_id = raw_id or "linux"
        os_label = name.lower()
    except Exception:
        pass
    return os_id, os_label


def sync_worker(state: AppState):
    local_track = None
    last_push = 0.0
    last_sig = None
    last_editor_ts = 0.0
    last_dc_focus_ts = 0.0
    last_dc_title = None
    dc_start_ms = None
    dc_last_key = None

    while not state.stop_event.is_set():
        try:
            with state.lock:
                cfg = dict(state.cfg)
            if not cfg.get("sync_enabled", True):
                with state.lock:
                    state.status = "paused"
                time.sleep(2.0)
                continue

            now_ts = time.time()
            snoozed = cfg.get("snooze_until", 0) > now_ts
            hw = get_hardware_stats()
            proc_name, win_title, is_fs = get_active_window()
            idle_sec = get_idle_seconds()
            is_away = bool(cfg.get("afk_idle", True)) and idle_sec >= 180.0

            m = None if snoozed else get_linux_media(cfg)
            game = None if snoozed else detect_game(cfg, proc_name, win_title)
            if proc_name in EDITOR_NAMES:
                last_editor_ts = now_ts
            post_coding = (now_ts - last_editor_ts) <= 120.0

            dc_hide = bool(cfg.get("hide_discord", False))
            dc_running = is_discord_running()
            dc_in_vc = dc_running and not dc_hide and is_discord_mic_in_use()
            is_dc_focused = proc_name in ("discord", "discordcanary", "discordptb", "vesktop", "webcord")
            if is_dc_focused and not dc_hide:
                last_dc_focus_ts = now_ts
                if win_title:
                    last_dc_title = win_title

            hold_sec = float(cfg.get("discord_minimized_hold_sec", 180) or 180)
            afk_sec = float(cfg.get("discord_afk_sec", 45) or 45)
            dc_active = bool(
                not snoozed
                and not dc_hide
                and not is_away
                and dc_running
                and (dc_in_vc or (not game and (is_dc_focused or (now_ts - last_dc_focus_ts) <= hold_sec)))
            )

            obs_active = any((p.info.get("name") or "").lower() == "obs" for p in psutil.process_iter(["name"]))
            ws_label, ws_app, ws_detail, ws_url = None, None, None, None
            if dc_active:
                dc_state, dc_detail, dc_key, dc_url = parse_discord_status(
                    last_dc_title or "Discord",
                    cfg=cfg,
                    in_vc=dc_in_vc,
                    is_idle=idle_sec >= afk_sec,
                    just_returned=_update_dc_return_flash(idle_sec),
                    vc_with_music=bool(m and m.get("kind") == "music" and m.get("isPlaying")),
                    post_coding=post_coding,
                    obs_active=obs_active,
                    fullscreen_privacy=is_fs and not game,
                )
                ws_app, ws_label, ws_detail, ws_url = "Discord", dc_state, dc_detail, dc_url
                if cfg.get("discord_session_clock_mode") == "session":
                    if not dc_start_ms:
                        dc_start_ms = int(now_ts * 1000)
                elif dc_key != dc_last_key:
                    dc_last_key = dc_key
                    dc_start_ms = int(now_ts * 1000)
            else:
                dc_start_ms = None
                dc_last_key = None

            screen_stats = update_screen_time(proc_name or None, game, paused=is_away)

            # Strict 98% / 90% active playback scrobble queue
            valid_m = bool(m and m.get("kind") == "music" and m.get("title"))
            cur_key = f"{(m.get('artist') or '').lower()}:{(m.get('title') or '').lower()}" if valid_m else ""
            is_act = bool(valid_m and m.get("isPlaying") and not m.get("isPaused"))
            if local_track and (not valid_m or local_track["key"] != cur_key):
                dur_ms = int(local_track["duration_ms"] or 180000)
                tail_ms = int(min(15000, max(0, (now_ts - local_track["last_tick"]) * 1000))) if local_track["is_playing"] else 0
                listened_ms = min(dur_ms, local_track["active_ms"] + tail_ms) if local_track["saw_playing"] else 0
                req_ms = max(30000, min(int(dur_ms * 0.98), dur_ms - 3000))
                min_real_ms = max(30000, int(dur_ms * 0.90))
                if dur_ms > 30000 and local_track["active_ms"] >= min_real_ms and listened_ms >= req_ms:
                    q = _load_queue()
                    q.append({
                        "title": local_track["title"],
                        "artist": local_track["artist"],
                        "durationMs": dur_ms,
                        "listenedMs": listened_ms,
                    })
                    _save_queue(q)
                local_track = None
            if valid_m and cur_key:
                if not local_track or local_track["key"] != cur_key:
                    local_track = {
                        "key": cur_key,
                        "title": m["title"],
                        "artist": m["artist"],
                        "duration_ms": int(m.get("durationMs") or 180000),
                        "active_ms": 0,
                        "last_tick": now_ts,
                        "is_playing": is_act,
                        "saw_playing": is_act,
                    }
                else:
                    if local_track["is_playing"] and is_act:
                        local_track["active_ms"] += int(min(15000, max(0, (now_ts - local_track["last_tick"]) * 1000)))
                    if is_act:
                        local_track["saw_playing"] = True
                    local_track["last_tick"] = now_ts
                    local_track["is_playing"] = is_act

            q = _load_queue()
            token = str(cfg.get("token") or "").strip()
            hub_url = str(cfg.get("hub_url") or DEFAULT_HUB_URL).strip()
            ok = False
            sig = json.dumps(
                [
                    m.get("kind") if m else None,
                    m.get("title") if m else None,
                    m.get("isPaused") if m else None,
                    bool(game),
                    game,
                    ws_app,
                    ws_label,
                    ws_detail,
                    is_away,
                    hw["battery"].get("percent"),
                    hw["battery"].get("charging"),
                ],
                sort_keys=False,
            )
            if token and hub_url and (sig != last_sig or now_ts - last_push >= 20.0 or q):
                os_id, os_label = _detect_linux_os()
                payload = {
                    "device": "laptop",
                    "os": os_id,
                    "osLabel": os_label,
                    "activeApp": screen_stats.get("active_app"),
                    "workspace": ws_label,
                    "workspaceApp": ws_app,
                    "workspaceDetail": ws_detail,
                    "workspaceUrl": ws_url,
                    "workspaceStartedAt": dc_start_ms if ws_app == "Discord" else None,
                    "discordRunning": bool(dc_running and not dc_hide),
                    "idleState": "away" if is_away else "active",
                    "game": game,
                    "battery": hw["battery"],
                    "cpu": hw["cpu"],
                    "ram": hw["ram"],
                    "disk": hw["disk"],
                    "uptimeSeconds": hw["uptime_seconds"],
                    "screenTime": screen_stats,
                    "media": m,
                }
                if q:
                    payload["completedTrack"] = q[0]
                req = urllib.request.Request(
                    hub_url,
                    data=json.dumps(payload).encode("utf-8"),
                    headers={"Content-Type": "application/json", "x-device-token": token, "User-Agent": "CarbonPresence-Linux/2.1.0"},
                    method="POST",
                )
                try:
                    with urllib.request.urlopen(req, timeout=5) as res:
                        ok = 200 <= res.status < 300
                        if ok and q:
                            q.pop(0)
                            _save_queue(q)
                except Exception:
                    ok = False
                last_push = now_ts
                last_sig = sig

            with state.lock:
                state.live_media = m
                state.live_game = game
                state.live_workspace = ws_label
                state.live_workspace_app = ws_app
                state.live_workspace_detail = ws_detail
                state.live_hw = hw
                state.live_idle = "away" if is_away else "active"
                state.queue_len = len(q)
                state.last_ok = ok
                state.status = "unpaired" if not token else ("online" if ok else "retrying...")
                if ok:
                    state.last_sync_at = datetime.now().strftime("%H:%M:%S")
        except Exception:
            print("[sync] error:", traceback.format_exc(), flush=True)
        time.sleep(1.5)


UI_HTML = """<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Carbon Presence (Linux)</title>
<style>
  :root { --bg:#050505; --card:#0b0b0c; --border:#27272a; --text:#f4f4f5; --muted:#a1a1aa; }
  * { box-sizing:border-box; margin:0; padding:0; }
  body { background:var(--bg); color:var(--text); font-family:system-ui,-apple-system,sans-serif; padding:18px; }
  .mono { font-family:ui-monospace,SFMono-Regular,Menlo,monospace; }
  .hdr { display:flex; justify-content:space-between; align-items:center; padding-bottom:14px; border-bottom:1px dotted var(--border); margin-bottom:14px; }
  .card { background:var(--card); border:1px solid var(--border); padding:14px; margin-bottom:12px; }
  .head { font-size:10px; text-transform:uppercase; letter-spacing:.08em; color:var(--muted); margin-bottom:8px; display:flex; justify-content:space-between; }
  .row { display:flex; gap:8px; margin-bottom:8px; }
  input { flex:1; min-width:0; background:#000; color:var(--text); border:1px solid var(--border); padding:7px 10px; font-size:12px; outline:none; }
  input:focus { border-color:#f4f4f5; }
  button { background:#18181b; color:var(--text); border:1px solid var(--border); padding:7px 11px; font-size:11px; cursor:pointer; text-transform:uppercase; }
  button.primary { background:#f4f4f5; color:#000; font-weight:700; border-color:#f4f4f5; }
  .tabs { display:flex; gap:6px; margin-bottom:12px; }
  .tabs button.on { background:#f4f4f5; color:#000; font-weight:700; }
  .grid { display:grid; grid-template-columns:1fr 1fr; gap:6px; }
  .tog { display:flex; justify-content:space-between; align-items:center; border:1px solid var(--border); padding:7px 9px; font-size:11px; cursor:pointer; }
</style>
</head>
<body>
  <div class="hdr">
    <div>
      <div class="mono" style="font-weight:700">CARBON PRESENCE · LINUX</div>
      <div id="st" class="mono" style="font-size:11px;color:var(--muted)">starting...</div>
    </div>
    <button class="mono" onclick="post('/api/snooze')">pause 30m</button>
  </div>
  <div class="tabs mono">
    <button id="tGen" class="on" onclick="sw('g')">general</button>
    <button id="tDc" onclick="sw('d')">discord</button>
  </div>
  <div id="gPane">
    <div class="card">
      <div class="head mono"><span>live</span><span id="sync">--</span></div>
      <div id="liveMain" style="font-weight:700;font-size:14px">idle</div>
      <div id="liveHw" class="mono" style="font-size:11px;color:var(--muted);margin-top:6px">--</div>
    </div>
    <div class="card">
      <div class="head mono"><span>toggles</span></div>
      <div id="togs" class="grid mono"></div>
    </div>
    <div class="card">
      <div class="head mono"><span>pair (6-digit code)</span></div>
      <div class="row">
        <input id="pCode" class="mono" maxlength="6" placeholder="000000" />
        <button class="primary mono" onclick="doPair()">pair</button>
      </div>
      <div class="row" style="margin-bottom:0">
        <input id="hUrl" class="mono" placeholder="hub url" />
        <input id="hTok" class="mono" type="password" placeholder="device token" />
        <button class="mono" onclick="saveConn()">save</button>
      </div>
    </div>
  </div>
  <div id="dPane" style="display:none">
    <div class="card">
      <div class="head mono"><span>discord privacy &amp; presets</span></div>
      <div class="row" style="flex-wrap:wrap">
        <button onclick="preset('locked_in')">locked in</button>
        <button onclick="preset('ghosting')">ghosting</button>
        <button onclick="preset('minimal')">minimal</button>
        <button onclick="preset('chill')">chill</button>
      </div>
      <div class="row">
        <button id="pmOff" onclick="setPm('off')">off</button>
        <button id="pmList" onclick="setPm('list')">list only</button>
        <button id="pmAll" onclick="setPm('all')">mask all</button>
      </div>
      <input id="privUsers" class="mono" style="width:100%" placeholder="private usernames (comma separated)" />
      <div class="row" style="margin-top:8px;margin-bottom:0">
        <input id="dcSticky" class="mono" placeholder="sticky note (optional)" />
        <button class="primary mono" onclick="saveDc()">save</button>
      </div>
    </div>
  </div>
<script>
let init=false, pm="off";
async function post(u,b={}){return (await fetch(u,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(b)})).json();}
function sw(w){document.getElementById("gPane").style.display=w==="g"?"block":"none";document.getElementById("dPane").style.display=w==="d"?"block":"none";document.getElementById("tGen").className=w==="g"?"on":"";document.getElementById("tDc").className=w==="d"?"on":"";}
async function doPair(){const c=document.getElementById("pCode").value.trim();if(!c)return;await post("/api/pair",{code:c});init=false;load();}
async function saveConn(){await post("/api/conn",{hubUrl:document.getElementById("hUrl").value.trim(),token:document.getElementById("hTok").value.trim()});load();}
async function preset(name){await post("/api/discord/preset",{name});init=false;load();}
function setPm(v){pm=v;["Off","List","All"].forEach(k=>document.getElementById("pm"+k).className=k.toLowerCase()===v?"primary":"");}
async function saveDc(){await post("/api/discord/save",{dm_privacy_mode:pm,private_dm_users:document.getElementById("privUsers").value.split(",").map(x=>x.trim()).filter(Boolean),discord_sticky_note:document.getElementById("dcSticky").value.trim()});load();}
async function load(){
  const r=await fetch("/api/snapshot",{cache:"no-store"});const s=await r.json();const c=s.config||{};
  document.getElementById("st").textContent=s.status+(s.lastSyncAt?" · "+s.lastSyncAt:"");
  document.getElementById("sync").textContent="q:"+(s.queueLen||0);
  const parts=[];if(s.media&&s.media.title)parts.push(s.media.title);if(s.game)parts.push(s.game);if(s.workspaceDetail)parts.push(s.workspaceDetail);
  document.getElementById("liveMain").textContent=parts.join(" · ")||"idle";
  const hw=s.hw||{};document.getElementById("liveHw").textContent=`cpu ${(hw.cpu||{}).percent??"--"}% · ram ${(hw.ram||{}).percent??"--"}% · bat ${(hw.battery||{}).percent??"--"}%`;
  const defs=[["sync_enabled","sync"],["share_music","music"],["share_watching","watching"],["auto_game_exe","games"],["hide_discord","hide discord"],["discord_minimal_mode","minimal mode"],["start_with_login","autostart"]];
  const tg=document.getElementById("togs");tg.innerHTML="";
  defs.forEach(([k,l])=>{const on=Boolean(k==="hide_discord"||k==="discord_minimal_mode"?c[k]:c[k]!==false);const d=document.createElement("div");d.className="tog";d.onclick=async()=>{await post("/api/toggle",{key:k,value:!on});load();};d.innerHTML=`<span>${l}</span><span>${on?"ON":"OFF"}</span>`;tg.appendChild(d);});
  if(!init){document.getElementById("hUrl").value=c.hub_url||"";document.getElementById("hTok").value=c.token||"";document.getElementById("privUsers").value=(c.private_dm_users||[]).join(", ");document.getElementById("dcSticky").value=c.discord_sticky_note||"";setPm(c.dm_privacy_mode||"off");init=true;}
}
load();setInterval(load,2000);
</script>
</body>
</html>
"""


def start_ui_server(state: AppState):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def _json(self, code, obj):
            body = json.dumps(obj).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def _body(self):
            n = int(self.headers.get("Content-Length", "0") or 0)
            if n <= 0:
                return {}
            try:
                return json.loads(self.rfile.read(n).decode("utf-8"))
            except Exception:
                return {}

        def do_GET(self):
            if self.path == "/" or self.path.startswith("/?"):
                body = UI_HTML.encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
            if self.path == "/api/snapshot":
                return self._json(200, state.snapshot())
            if self.path == "/api/show":
                cb = state.show_window_cb
                if cb:
                    cb()
                return self._json(200, {"ok": True})
            self._json(404, {"error": "not found"})

        def do_POST(self):
            b = self._body()
            if self.path == "/api/toggle":
                k, v = b.get("key"), bool(b.get("value"))
                with state.lock:
                    state.cfg[k] = v
                    save_config(state.cfg)
                if k == "start_with_login":
                    set_linux_autostart(v)
                return self._json(200, {"ok": True})
            if self.path == "/api/pair":
                return self._json(200, pair_with_code(state, b.get("code", "")))
            if self.path == "/api/conn":
                with state.lock:
                    if b.get("hubUrl"):
                        state.cfg["hub_url"] = str(b["hubUrl"]).strip()
                    if b.get("token") is not None:
                        state.cfg["token"] = str(b["token"]).strip()
                    save_config(state.cfg)
                return self._json(200, {"ok": True})
            if self.path == "/api/snooze":
                with state.lock:
                    cur = state.cfg.get("snooze_until", 0)
                    state.cfg["snooze_until"] = 0 if cur > time.time() else time.time() + 1800
                    save_config(state.cfg)
                return self._json(200, {"ok": True})
            if self.path == "/api/discord/preset":
                p = DISCORD_PRESETS.get(str(b.get("name") or "").lower())
                if p:
                    with state.lock:
                        state.cfg.update(p)
                        save_config(state.cfg)
                return self._json(200, {"ok": bool(p)})
            if self.path == "/api/discord/save":
                with state.lock:
                    for k, v in b.items():
                        state.cfg[k] = v
                    save_config(state.cfg)
                return self._json(200, {"ok": True})
            self._json(404, {"error": "not found"})

    ThreadingHTTPServer.allow_reuse_address = True
    srv = ThreadingHTTPServer(("127.0.0.1", UI_PORT), Handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv


def main():
    state = AppState()
    if "--pair" in sys.argv:
        idx = sys.argv.index("--pair")
        if idx + 1 < len(sys.argv):
            print(pair_with_code(state, sys.argv[idx + 1]))
            return

    threading.Thread(target=sync_worker, args=(state,), daemon=True).start()
    start_ui_server(state)
    print(f"[carbon-presence-linux] v{APP_VERSION} running · ui: {UI_URL}", flush=True)

    if "--headless" in sys.argv or (not os.environ.get("DISPLAY") and not os.environ.get("WAYLAND_DISPLAY")):
        try:
            while not state.stop_event.is_set():
                time.sleep(2.0)
        except KeyboardInterrupt:
            state.stop_event.set()
        return

    try:
        import webview

        start_hidden = "--minimized" in sys.argv
        win = webview.create_window(
            f"Carbon Presence v{APP_VERSION}",
            UI_URL,
            width=560,
            height=720,
            min_size=(460, 560),
            background_color="#050505",
            hidden=start_hidden,
        )

        def _on_close():
            if state.stop_event.is_set():
                return True
            try:
                win.hide()
            except Exception:
                pass
            return False

        win.events.closing += _on_close
        state.show_window_cb = lambda: threading.Thread(target=lambda: (win.show(), win.restore()), daemon=True).start()
        webview.start()
    except Exception:
        print("[ui] webview unavailable; running background server at", UI_URL, flush=True)
        try:
            while not state.stop_event.is_set():
                time.sleep(2.0)
        except KeyboardInterrupt:
            state.stop_event.set()


if __name__ == "__main__":
    main()
