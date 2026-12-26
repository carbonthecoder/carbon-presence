import asyncio
import ctypes
import ctypes.wintypes
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import io
import json
import os
import re
import shutil
import socket
import struct
import subprocess
import sys
import tempfile
import threading
import time
import traceback
import urllib.error
import urllib.parse
import urllib.request
import webbrowser
from datetime import datetime, timedelta, timezone

import psutil
from PIL import Image, ImageDraw
import pystray

try:
    from winrt.windows.media.control import (
        GlobalSystemMediaTransportControlsSessionManager as MediaSessionManager,
    )
    HAS_WINRT_SMTC = True
except Exception:
    HAS_WINRT_SMTC = False

APP_VERSION = "2.1.0"
APP_VERSION_CODE = 4
UI_PORT = 41990
UI_URL = f"http://127.0.0.1:{UI_PORT}"
DEFAULT_HUB_URL = "https://git.carbon.is-a.dev/presence/v1/ingest"
PAIR_CLAIM_URL = "https://git.carbon.is-a.dev/presence/v1/pair/claim"
VERSION_JSON_URL = "https://carbon.is-a.dev/downloads/version.json"

DATA_DIR = os.path.join(os.environ.get("APPDATA", os.path.expanduser("~")), "CarbonPresence")
os.makedirs(DATA_DIR, exist_ok=True)
CONFIG_FILE = os.path.join(DATA_DIR, "config.json")
USAGE_FILE = os.path.join(DATA_DIR, "app_usage.json")
QUEUE_FILE = os.path.join(DATA_DIR, "presence_queue.json")
LOG_FILE = os.path.join(DATA_DIR, "desktop.log")
ICONS_DIR = os.path.join(DATA_DIR, "icons")
os.makedirs(ICONS_DIR, exist_ok=True)

if sys.stdout is None or sys.stderr is None:
    try:
        _log_fp = open(LOG_FILE, "a", encoding="utf-8", buffering=1)
        sys.stdout = _log_fp
        sys.stderr = _log_fp
    except Exception:
        sys.stdout = open(os.devnull, "w")
        sys.stderr = open(os.devnull, "w")

user32 = ctypes.windll.user32
version_dll = ctypes.windll.version
kernel32 = ctypes.windll.kernel32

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
    "skip_localhost": True,
    "start_with_windows": True,
    "mask_dms": False,
    "dm_privacy_mode": "off",
    "private_dm_users": [],
    "private_dm_aliases": {},
    "dm_auto_mask_enabled": False,
    "dm_auto_mask_start": 23,
    "dm_auto_mask_end": 7,
    "hide_discord": False,
    "discord_late_night": True,
    "discord_weekend": False,
    "discord_smart_verbs": True,
    "discord_high_ping": True,
    "discord_return_flash": True,
    "discord_post_coding_break": True,
    "discord_obs_safe_mode": True,
    "discord_typing_flip": True,
    "discord_hotkey_enabled": True,
    "discord_fullscreen_privacy": True,
    "discord_minimal_mode": False,
    "discord_session_clock_mode": "channel",
    "discord_rotate_enabled": False,
    "discord_rotate_mins": 5,
    "discord_rotating_subtitles": ["procrastinating", "avoiding responsibilities", "ignoring notifications"],
    "discord_afk_sec": 45,
    "discord_minimized_hold_sec": 180,
    "discord_sticky_note": "",
    "discord_server_nicknames": {
        "prometheus": "home turf",
    },
    "discord_server_moods": {},
    "discord_server_links": {},
    "blocked_discord_servers": [],
    "blocked_discord_channels": [],
    "discord_keyword_redact": ["otp", "password", "bank", "invoice", "secret"],
    "discord_custom_lines": dict(DEFAULT_DISCORD_LINES),
    "snooze_until": 0.0,
    "allowed_apps": [
        "spotify.exe",
        "metrolist.exe",
        "brave.exe",
        "chrome.exe",
        "msedge.exe",
        "vlc.exe",
        "mpv.exe",
        "code.exe",
        "cursor.exe",
        "antigravity.exe",
        "robloxplayerbeta.exe",
        "discord.exe",
        "rustcord.exe",
    ],
    "app_kinds": {
        "metrolist.exe": "music",
        "spotify.exe": "music",
    },
}

GAME_PROCESS_ALIASES = {
    "robloxplayerbeta": "ROBLOX",
    "endfield": "Arknights: Endfield",
    "genshinimpact": "Genshin Impact",
    "starrail": "Honkai: Star Rail",
    "zenlesszonezero": "Zenless Zone Zero",
    "valorant-win64-shipping": "VALORANT",
    "valorant": "VALORANT",
    "cs2": "Counter-Strike 2",
    "gta5": "Grand Theft Auto V",
    "eldenring": "ELDEN RING",
    "cyberpunk2077": "Cyberpunk 2077",
    "minecraft": "Minecraft",
    "tlauncher": "Minecraft",
    "prismlauncher": "Minecraft",
    "wutheringwaves": "Wuthering Waves",
    "fortniteclient-win64-shipping": "Fortnite",
    "league of legends": "League of Legends",
    "overwatch": "Overwatch 2",
    "rocketleague": "Rocket League",
    "terraria": "Terraria",
    "stardew": "Stardew Valley",
    "hollow_knight": "Hollow Knight",
    "palworld": "Palworld",
    "osu!": "osu!",
    "apex": "Apex Legends",
    "r5apex": "Apex Legends",
}

GAME_PATH_MARKERS = [
    "steamapps\\common",
    "\\epic games\\",
    "\\riot games\\",
    "\\hoyoverse\\",
    "\\hoyoplay\\",
    "\\roblox\\",
    "\\xboxgames\\",
    "\\minecraft\\",
]

LAUNCHER_EXCLUSIONS = [
    "epicgameslauncher",
    "riotclient",
    "steamwebhelper",
    "steam",
    "hoyoplay",
    "crashreporter",
    "updater",
    "installer",
    "javaw",
    "java",
    "python",
    "node",
]

EDITOR_TITLES = ("code.exe", "cursor.exe", "antigravity.exe")
MUSIC_APP_HINTS = ("spotify", "metrolist", "youtube.music", "youtube music", "apple.music", "tidal", "foobar", "aimp", "soundcloud")
VIDEO_APP_HINTS = ("vlc", "mpv", "netflix", "prime", "disney", "hotstar", "stremio", "plex", "kodi", "youtube", "chrome", "brave", "msedge", "firefox")


class LASTINPUTINFO(ctypes.Structure):
    _fields_ = [("cbSize", ctypes.wintypes.UINT), ("dwTime", ctypes.wintypes.DWORD)]


def load_config():
    cfg = dict(DEFAULT_CONFIG)
    if os.path.exists(CONFIG_FILE):
        try:
            with open(CONFIG_FILE, "r", encoding="utf-8-sig") as f:
                loaded = json.load(f)
                if isinstance(loaded, dict):
                    cfg.update(loaded)
        except Exception:
            pass
    # Fallback seed from local .env.local ONLY when running uncompiled dev script locally
    if not cfg.get("token") and not getattr(sys, "frozen", False):
        env_path = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), ".env.local")
        if os.path.exists(env_path):
            try:
                with open(env_path, "r", encoding="utf-8") as f:
                    for raw in f:
                        if raw.strip().startswith("PRESENCE_TOKEN_LAPTOP="):
                            val = raw.split("=", 1)[1].strip().strip('"').strip("'")
                            if val:
                                cfg["token"] = val
                                break
            except Exception:
                pass
    cfg["allowed_apps"] = sorted(list(set(str(x).lower() for x in cfg.get("allowed_apps", []))))
    return cfg


def save_config(cfg):
    try:
        with open(CONFIG_FILE, "w", encoding="utf-8") as f:
            json.dump(cfg, f, indent=2)
    except Exception:
        pass


def set_windows_startup(enabled):
    try:
        import winreg
        key_path = r"Software\Microsoft\Windows\CurrentVersion\Run"
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, key_path, 0, winreg.KEY_SET_VALUE) as key:
            if enabled:
                if getattr(sys, "frozen", False):
                    cmd = f'"{sys.executable}" --watchdog'
                else:
                    cmd = f'"{sys.executable}" "{os.path.abspath(__file__)}" --watchdog'
                winreg.SetValueEx(key, "CarbonPresenceDesktop", 0, winreg.REG_SZ, cmd)
                for old_val in ("CarbonPresencePCTracker", "PCTelemetryTracker"):
                    try:
                        winreg.DeleteValue(key, old_val)
                    except FileNotFoundError:
                        pass
            else:
                try:
                    winreg.DeleteValue(key, "CarbonPresenceDesktop")
                except FileNotFoundError:
                    pass
        return True
    except Exception:
        return False


SESSION_WAKE_FILE = os.path.join(DATA_DIR, "session_wake.json")
_SESSION_WAKE_TS = None
_LAST_UPTIME_TICK_TS = None


def _detect_last_wake_ts():
    try:
        out = subprocess.check_output(
            [
                "wevtutil", "qe", "System",
                "/q:*[System[(Provider[@Name='Microsoft-Windows-Power-Troubleshooter'] and EventID=1) or (Provider[@Name='Microsoft-Windows-Kernel-General'] and EventID=12)]]",
                "/c:1", "/rd:true", "/f:text",
            ],
            stdin=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            timeout=8.0,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        ).decode("utf-8", errors="ignore")
        m = re.search(r"Date:\s*(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})", out)
        if m:
            dt = datetime.fromisoformat(m.group(1)).replace(tzinfo=timezone.utc)
            ts = dt.timestamp()
            if 0 < time.time() - ts < 7 * 86400:
                return ts
    except Exception:
        pass
    try:
        if os.path.exists(SESSION_WAKE_FILE):
            with open(SESSION_WAKE_FILE, "r", encoding="utf-8") as f:
                saved = float(json.load(f).get("wake_ts", 0))
                if saved > 0 and time.time() - saved < 7 * 86400:
                    return saved
    except Exception:
        pass
    return time.time()


_LAST_WAKE_FLUSH_TS = 0.0


def get_active_uptime_seconds():
    # Real hardware uptime since boot (matches Windows Task Manager; avoids psutil.users().started TZ offset bug)
    try:
        kernel32.GetTickCount64.restype = ctypes.c_uint64
        ms = int(kernel32.GetTickCount64())
        if ms > 0:
            return ms / 1000.0
    except Exception:
        pass
    try:
        return max(0.0, time.time() - psutil.boot_time())
    except Exception:
        return 0.0


def get_idle_seconds():
    try:
        lii = LASTINPUTINFO()
        lii.cbSize = ctypes.sizeof(LASTINPUTINFO)
        if user32.GetLastInputInfo(ctypes.byref(lii)):
            elapsed_ms = (kernel32.GetTickCount() - lii.dwTime) & 0xFFFFFFFF
            return elapsed_ms / 1000.0
    except Exception:
        pass
    return 0.0


def is_workstation_locked():
    try:
        hwnd = user32.GetForegroundWindow()
        if not hwnd:
            return True
        _, _, proc_name = get_foreground_details(hwnd_override=hwnd)
        if proc_name and proc_name.lower() in ("lockapp.exe", "logonui.exe"):
            return True
    except Exception:
        pass
    return False


def _read_window_title(hwnd):
    try:
        length = user32.GetWindowTextLengthW(hwnd)
        if length <= 0:
            return ""
        buf = ctypes.create_unicode_buffer(length + 1)
        user32.GetWindowTextW(hwnd, buf, length + 1)
        return (buf.value or "").strip()
    except Exception:
        return ""


def get_foreground_details(hwnd_override=None):
    try:
        hwnd = hwnd_override or user32.GetForegroundWindow()
        if not hwnd:
            return None, None, None
        pid = ctypes.c_ulong()
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        if not pid.value:
            return None, None, None
        proc = psutil.Process(pid.value)
        exe_path = proc.exe()
        proc_name = proc.name()
        p_low = (proc_name or "").lower()
        if p_low in APP_FRIENDLY_NAMES:
            return APP_FRIENDLY_NAMES[p_low], exe_path, proc_name
        if p_low == "explorer.exe":
            return "File Explorer", exe_path, proc_name
        size = version_dll.GetFileVersionInfoSizeW(exe_path, None)
        if size:
            res = ctypes.create_string_buffer(size)
            if version_dll.GetFileVersionInfoW(exe_path, None, size, res):
                p_desc = ctypes.c_void_p()
                desc_len = ctypes.wintypes.UINT()
                for sub_block in [r"\StringFileInfo\040904b0\FileDescription", r"\StringFileInfo\040904e4\FileDescription"]:
                    if version_dll.VerQueryValueW(res, sub_block, ctypes.byref(p_desc), ctypes.byref(desc_len)):
                        desc = ctypes.wstring_at(p_desc.value)
                        if desc and desc.strip():
                            clean_desc = desc.strip()
                            if "explorer" in clean_desc.lower():
                                return "File Explorer", exe_path, proc_name
                            return clean_desc, exe_path, proc_name
        clean_name = proc_name.replace(".exe", "").capitalize()
        return clean_name, exe_path, proc_name
    except Exception:
        return None, None, None


APP_FRIENDLY_NAMES = {
    "code.exe": "VS Code",
    "cursor.exe": "Cursor",
    "antigravity.exe": "Antigravity",
    "zed.exe": "Zed",
    "windsurf.exe": "Windsurf",
    "brave.exe": "Brave",
    "chrome.exe": "Chrome",
    "msedge.exe": "Edge",
    "firefox.exe": "Firefox",
    "arc.exe": "Arc",
    "windowsterminal.exe": "Terminal",
    "powershell.exe": "PowerShell",
    "pwsh.exe": "PowerShell",
    "cmd.exe": "Command Prompt",
    "figma.exe": "Figma",
    "blender.exe": "Blender",
    "obs64.exe": "OBS Studio",
    "discord.exe": "Discord",
    "rustcord.exe": "Discord",
    "spotify.exe": "Spotify",
    "notion.exe": "Notion",
    "obsidian.exe": "Obsidian",
    "postman.exe": "Postman",
    "docker desktop.exe": "Docker",
    "githubdesktop.exe": "GitHub Desktop",
    "slack.exe": "Slack",
}

SENSITIVE_TITLE_WORDS = (".env", "password", "secret", "token", "key", "auth", "cookie", "credential", "private")


def _clean_window_title(title: str) -> str:
    if not title:
        return ""
    if any(bad in title.lower() for bad in SENSITIVE_TITLE_WORDS):
        return ""
    return title.strip()


def _detect_lang_and_branch(project: str, active_file: str):
    lang = None
    if active_file and "." in active_file:
        ext = active_file.rsplit(".", 1)[-1].lower()
        if 1 <= len(ext) <= 6 and ext.isalnum():
            lang = ext
    branch = None
    if project:
        candidates = [
            os.path.join(os.path.expanduser("~"), ".gemini", "antigravity", "scratch", project, ".git", "HEAD"),
            os.path.join(os.path.expanduser("~"), "Projects", project, ".git", "HEAD"),
            os.path.join(os.path.expanduser("~"), "Desktop", project, ".git", "HEAD"),
            os.path.join(os.path.expanduser("~"), project, ".git", "HEAD"),
        ]
        for head_path in candidates:
            if os.path.exists(head_path):
                try:
                    with open(head_path, "r", encoding="utf-8", errors="ignore") as f:
                        content = f.read().strip()
                    if content.startswith("ref: refs/heads/"):
                        branch = content.replace("ref: refs/heads/", "", 1)[:28]
                    elif content:
                        branch = content[:7]
                    break
                except Exception:
                    pass
    return lang, branch


def _is_discord_mic_in_use():
    try:
        import winreg
        running_exes = set()
        for p in psutil.process_iter(["name", "exe"]):
            if (p.info.get("name") or "").lower() == "discord.exe" and p.info.get("exe"):
                running_exes.add(p.info["exe"].replace("\\", "#").lower())
        if not running_exes:
            return False
        base = r"SOFTWARE\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\microphone\NonPackaged"
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, base) as root:
            i = 0
            while True:
                try:
                    sub = winreg.EnumKey(root, i)
                    i += 1
                    if sub.lower() in running_exes:
                        with winreg.OpenKey(root, sub) as sk:
                            val, _ = winreg.QueryValueEx(sk, "LastUsedTimeStop")
                            if int(val) == 0:
                                return True
                except OSError:
                    break
    except Exception:
        pass
    return False


_dc_afk_tracker = {"was_afk": False, "returned_until": 0.0}
_dc_recent_history = []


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


DISCORD_PROCS = {"discord.exe", "discordcanary.exe", "discordptb.exe", "rustcord.exe"}


def _is_discord_proc(proc_name):
    return (proc_name or "").lower() in DISCORD_PROCS


def _is_foreground_fullscreen():
    try:
        hwnd = user32.GetForegroundWindow()
        if not hwnd:
            return False
        pid = ctypes.wintypes.DWORD()
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        if pid.value:
            pname = psutil.Process(pid.value).name().lower()
            if pname in DISCORD_PROCS or pname in ("explorer.exe", "searchhost.exe", "shellexperiencehost.exe"):
                return False
        rect = ctypes.wintypes.RECT()
        if not user32.GetWindowRect(hwnd, ctypes.byref(rect)):
            return False
        sw = user32.GetSystemMetrics(0)
        sh = user32.GetSystemMetrics(1)
        return rect.left <= 0 and rect.top <= 0 and rect.right >= sw and rect.bottom >= sh
    except Exception:
        return False


def _is_user_typing_in_discord(proc_name):
    if not _is_discord_proc(proc_name):
        return False
    try:
        for vk in list(range(0x41, 0x5B)) + [0x20, 0x08, 0x0D]:
            if user32.GetAsyncKeyState(vk) & 0x8000:
                return True
    except Exception:
        pass
    return False


def _start_discord_hotkey_listener(state: DesktopAppState):
    def _hk_thread():
        try:
            # Ctrl + Shift + D (0x0002 | 0x0004, 0x44)
            if not user32.RegisterHotKey(None, 1, 0x0002 | 0x0004, 0x44):
                return
            msg = ctypes.wintypes.MSG()
            while not state.stop_event.is_set() and user32.GetMessageW(ctypes.byref(msg), None, 0, 0) > 0:
                if msg.message == 0x0312 and msg.wParam == 1:
                    with state.lock:
                        if state.cfg.get("discord_hotkey_enabled", True):
                            cur = str(state.cfg.get("dm_privacy_mode") or "off").lower()
                            nxt = "off" if cur == "all" else "all"
                            state.cfg["dm_privacy_mode"] = nxt
                            state.cfg["mask_dms"] = nxt == "all"
                            save_config(state.cfg)
                            _WAKE_EVENT.set()
                            if state.tray_icon is not None:
                                try:
                                    state.tray_icon.notify(
                                        "DM Privacy: Mask All" if nxt == "all" else "DM Privacy: Off",
                                        "Carbon Presence",
                                    )
                                except Exception:
                                    pass
        except Exception:
            pass

    threading.Thread(target=_hk_thread, daemon=True).start()


def _smart_discord_channel_verb(chan, lines, is_idle=False, just_returned=False, is_late_night=False, smart_verbs=True, is_typing=False):
    if is_idle:
        return lines.get("afking_prefix", "afking in")
    if is_typing:
        return lines.get("typing_prefix", "chatting in")
    if just_returned:
        return lines.get("return_flash_prefix", "back in")
    if smart_verbs:
        c = (chan or "").lower()
        if re.search(r"(rules|announc|news|changelog|updates|welcome|info)", c):
            return "reading"
        if re.search(r"(dev|code|build|ship|bug|git|repo|tech|backend|frontend)", c):
            return "building in"
        if re.search(r"(meme|shitpost|random|off-topic|offtopic|media|clips)", c):
            return "doomscrolling"
        if re.search(r"(help|support|ask|question|debug)", c):
            return "asking in"
    return lines.get("late_lurking_prefix", "3am lurking in") if is_late_night else lines.get("lurking_prefix", "lurking in")


def _parse_discord_status(
    dc_title,
    cfg=None,
    in_vc=False,
    is_idle=False,
    mask_dms=False,
    just_returned=False,
    server_nicknames=None,
    vc_with_music=False,
    post_coding=False,
    obs_active=False,
    is_typing=False,
    fullscreen_privacy=False,
):
    cfg = cfg or {}
    minimal_mode = bool(cfg.get("discord_minimal_mode", False))
    lines = dict(DEFAULT_DISCORD_LINES)
    if not minimal_mode and isinstance(cfg.get("discord_custom_lines"), dict):
        for k, v in cfg["discord_custom_lines"].items():
            if isinstance(v, str) and v.strip():
                lines[k] = v.strip()

    unread_match = re.match(r"^\((\d+)\)\s*", dc_title or "")
    unread_count = int(unread_match.group(1)) if unread_match else 0
    clean_dc = re.sub(r"^\(\d+\)\s*", "", dc_title or "").strip()
    clean_dc = re.sub(r"\s*[-–—]\s*Discord$", "", clean_dc, flags=re.IGNORECASE).strip()
    channel_key = clean_dc.lower() or "home"
    ist_now = datetime.utcfromtimestamp(time.time() + 19800)
    is_late_night = bool(cfg.get("discord_late_night", True)) and (0 <= ist_now.hour < 5)
    is_weekend = bool(cfg.get("discord_weekend", True)) and (ist_now.weekday() >= 5)
    smart_verbs = bool(cfg.get("discord_smart_verbs", True))
    high_ping = bool(cfg.get("discord_high_ping", True))
    just_returned = just_returned and bool(cfg.get("discord_return_flash", True))
    is_typing = is_typing and bool(cfg.get("discord_typing_flip", True))
    safe_mode = bool((obs_active and cfg.get("discord_obs_safe_mode", True)) or (fullscreen_privacy and cfg.get("discord_fullscreen_privacy", True)))

    raw_nicks = server_nicknames if server_nicknames is not None else cfg.get("discord_server_nicknames")
    nick_map = {str(k).lower().strip(): str(v).strip() for k, v in (raw_nicks or {}).items()} if isinstance(raw_nicks, dict) else {}
    mood_map = {str(k).lower().strip(): str(v).strip() for k, v in (cfg.get("discord_server_moods") or {}).items()} if isinstance(cfg.get("discord_server_moods"), dict) else {}
    link_map = {str(k).lower().strip(): str(v).strip() for k, v in (cfg.get("discord_server_links") or {}).items()} if isinstance(cfg.get("discord_server_links"), dict) else {}
    blocked_servers = {str(x).lower().strip() for x in (cfg.get("blocked_discord_servers") or []) if str(x).strip()}
    blocked_channels = {str(x).lower().strip() for x in (cfg.get("blocked_discord_channels") or []) if str(x).strip()}
    redact_words = [str(w).lower().strip() for w in (cfg.get("discord_keyword_redact") or []) if str(w).strip()]

    priv_mode = str(cfg.get("dm_privacy_mode") or ("all" if (mask_dms or cfg.get("mask_dms")) else "off")).lower()
    if cfg.get("dm_auto_mask_enabled") and _is_hour_in_window(ist_now.hour, int(cfg.get("dm_auto_mask_start", 23)), int(cfg.get("dm_auto_mask_end", 7))):
        if priv_mode == "off":
            priv_mode = "all"
    if safe_mode:
        priv_mode = "all"

    priv_users = {str(u).lower().strip().lstrip("@") for u in (cfg.get("private_dm_users") or []) if str(u).strip()}
    alias_map = {str(k).lower().strip().lstrip("@"): str(v).strip() for k, v in (cfg.get("private_dm_aliases") or {}).items()} if isinstance(cfg.get("private_dm_aliases"), dict) else {}
    sticky_note = str(cfg.get("discord_sticky_note") or "").strip()

    rotating_subs = [str(x).strip() for x in (cfg.get("discord_rotating_subtitles") or []) if str(x).strip()]
    def _pick_sub(default_sub):
        if cfg.get("discord_rotate_enabled") and rotating_subs:
            mins = max(1, int(cfg.get("discord_rotate_mins", 5) or 5))
            return rotating_subs[int(time.time() // (mins * 60)) % len(rotating_subs)]
        return default_sub

    def _map_server(srv):
        s = (srv or "").strip()
        if not s:
            return s, None
        url = link_map.get(s.lower()) or link_map.get(nick_map.get(s.lower(), "").lower())
        return nick_map.get(s.lower(), s)[:30], (None if safe_mode else url)

    def _server_state_line(raw_srv, srv_name):
        custom_mood = mood_map.get(raw_srv.lower()) or mood_map.get(srv_name.lower())
        if custom_mood:
            return custom_mood[:38]
        return f"on {srv_name}" if srv_name else "Discord"

    def _finish(st, dt, srv_url=None):
        if not safe_mode:
            if is_late_night and 1 <= ist_now.hour < 5 and unread_count >= 5:
                st = f"ignoring {unread_count} pings · sleep > alerts"
            elif high_ping and unread_count >= 10:
                st = f"getting pinged ({unread_count})"
            elif unread_count > 0:
                ping_word = "ping" if unread_count == 1 else "pings"
                st = f"{st} · {unread_count} {ping_word}"
        if sticky_note:
            st = f"{st} · {sticky_note[:28]}"
        return st, dt, channel_key, srv_url

    if redact_words and clean_dc:
        low_full = clean_dc.lower()
        if any(w in low_full for w in redact_words):
            return _finish(lines["masked_dm_state"], "in a private chat")

    # Discord uses " | ", " • ", " - ", or " — " between channel and server name depending on build/locale
    sep_match = re.split(r"\s+(?:\||•|[-–—])\s+", clean_dc)
    if len(sep_match) >= 3:
        thread_title, raw_srv = sep_match[0].strip(), sep_match[-1].strip()
        _record_dc_history("server", raw_srv)
        if safe_mode or raw_srv.lower() in blocked_servers:
            if in_vc:
                return _finish("Discord", lines["vc_music_detail"] if vc_with_music else lines["vc_detail"])
            return _finish(_pick_sub(lines["scrolling_state"]), lines["scrolling_detail"])
        srv_name, srv_url = _map_server(raw_srv)
        st_line = _server_state_line(raw_srv, srv_name)
        if in_vc:
            return _finish(st_line, lines["vc_music_detail"] if vc_with_music else lines["vc_detail"], srv_url)
        verb = lines["afking_prefix"] if is_idle else (lines["typing_prefix"] if is_typing else (lines["return_flash_prefix"] if just_returned else "reading"))
        return _finish(st_line, f'{verb} "{thread_title[:30]}"', srv_url)
    if len(sep_match) == 2:
        left, right = sep_match[0].strip(), sep_match[1].strip()
        if right.startswith("#") and not left.startswith("#"):
            raw_srv, chan = left, right
        else:
            chan, raw_srv = left, right
        _record_dc_history("server", raw_srv)
        _record_dc_history("channel", chan)
        if safe_mode or raw_srv.lower() in blocked_servers or chan.lower() in blocked_channels or chan.lower().lstrip("#") in blocked_channels:
            if in_vc:
                return _finish("Discord", lines["vc_music_detail"] if vc_with_music else lines["vc_detail"])
            return _finish(_pick_sub(lines["scrolling_state"]), lines["scrolling_detail"])
        srv_name, srv_url = _map_server(raw_srv)
        st_line = _server_state_line(raw_srv, srv_name)
        if in_vc:
            return _finish(st_line, lines["vc_music_detail"] if vc_with_music else lines["vc_detail"], srv_url)
        verb = _smart_discord_channel_verb(chan, lines, is_idle=is_idle, just_returned=just_returned, is_late_night=is_late_night, smart_verbs=smart_verbs, is_typing=is_typing)
        return _finish(st_line, f"{verb} {chan[:38]}", srv_url)

    if in_vc:
        return _finish("Discord", lines["vc_music_detail"] if vc_with_music else lines["vc_detail"])
    low = clean_dc.lower()
    if not clean_dc or _is_ignored_dc_title(low):
        if is_idle:
            return _finish(_pick_sub(lines["afk_state"]), lines["afk_detail"])
        if post_coding and cfg.get("discord_post_coding_break", True):
            return _finish(lines["post_coding_state"], lines["post_coding_detail"])
        if is_late_night:
            return _finish(lines["late_night_state"], lines["late_night_detail"])
        return _finish(_pick_sub(lines["scrolling_state"]), lines["scrolling_detail"])
    if low == "friends":
        return _finish(lines["friends_state"], lines["friends_detail"])
    if low == "message requests":
        return _finish(lines["requests_state"], lines["requests_detail"])
    if low in ("nitro", "shop", "quests"):
        return _finish(lines["shop_state"], lines["shop_detail"])
    if low in ("discover", "server discovery", "app directory"):
        return _finish(lines["discover_state"], lines["discover_detail"])
    if "settings" in low:
        return _finish(lines["settings_state"], lines["settings_detail"])
    if clean_dc.startswith("@"):
        uname = clean_dc.lstrip("@").strip().lower()
        _record_dc_history("dm", clean_dc)
        if not safe_mode and uname in alias_map:
            return _finish(lines["masked_dm_state"], alias_map[uname])
        if priv_mode == "all" or (priv_mode == "list" and uname in priv_users):
            return _finish(lines["masked_dm_state"], f"{lines['afking_prefix']} private DM" if is_idle else lines["masked_dm_detail"])
        verb = f"{lines['afking_prefix']} DM with" if is_idle else (f"{lines['return_flash_prefix']} DM with" if just_returned else lines["dm_prefix"])
        return _finish("Direct Message", f"{verb} {clean_dc[:34]}")
    if "," in clean_dc:
        if priv_mode != "off":
            return _finish(lines["masked_dm_state"], f"{lines['afking_prefix']} private group DM" if is_idle else "in a private group DM")
        return _finish(lines["group_dm_state"], lines["group_dm_afk_detail"] if is_idle else lines["group_dm_detail"])
    _record_dc_history("dm", clean_dc)
    if priv_mode == "all" or (priv_mode == "list" and clean_dc.lower().lstrip("@") in priv_users):
        return _finish(lines["masked_dm_state"], lines["masked_dm_detail"])
    if not safe_mode and clean_dc.lower().lstrip("@") in alias_map:
        return _finish(lines["masked_dm_state"], alias_map[clean_dc.lower().lstrip("@")])
    return _finish("Direct Message", f"chatting in {clean_dc[:34]}")


def _find_discord_window_title():
    found = []
    try:
        WNDENUMPROC = ctypes.WINFUNCTYPE(ctypes.c_bool, ctypes.wintypes.HWND, ctypes.wintypes.LPARAM)

        def _enum_cb(hwnd, lparam):
            if not user32.IsWindowVisible(hwnd):
                return True
            t = _clean_window_title(_read_window_title(hwnd))
            if t and (t.lower() in ("discord", "rustcord") or re.search(r"[-–—]\s*(Discord|RustCord)$", t, re.IGNORECASE)):
                pid = ctypes.wintypes.DWORD()
                user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
                try:
                    pname = psutil.Process(pid.value).name().lower()
                    if "discord" in pname or "rustcord" in pname:
                        found.append("Discord" if t.lower() == "rustcord" else re.sub(r"([-–—]\s*)RustCord$", r"\1Discord", t, flags=re.IGNORECASE))
                        return False
                except Exception:
                    pass
            return True

        user32.EnumWindows(WNDENUMPROC(_enum_cb), 0)
    except Exception:
        pass
    return found[0] if found else None


def extract_workspace_label(cfg, app_name, proc_name):
    if not cfg.get("workspace_detector", True):
        return None, None, None, None, None, None
    p_low = (proc_name or "").lower()
    if p_low not in cfg.get("allowed_apps", []):
        return None, None, None, None, None, None
    friendly_app = APP_FRIENDLY_NAMES.get(p_low) or (app_name or p_low.replace(".exe", "").capitalize())
    friendly_app = friendly_app.replace(".exe", "").replace(".EXE", "")
    custom_map = cfg.get("app_custom_text") or {}
    custom_text = str(custom_map.get(p_low, "") or cfg.get("global_custom_text", "") or "").strip()
    ws_kind = str((cfg.get("app_kinds") or {}).get(p_low, "") or "").strip() or None
    hide_titles = bool(cfg.get("hide_window_titles", False))
    try:
        if hide_titles:
            return friendly_app, friendly_app, (custom_text or "active"), ws_kind, None, None
        hwnd = user32.GetForegroundWindow()
        raw_title = _clean_window_title(_read_window_title(hwnd))

        # Only parse Discord status when Discord/RustCord itself is the active window (never mix Brave/browser titles into Discord)
        dc_title = ("Discord" if raw_title.lower() == "rustcord" else raw_title) if _is_discord_proc(p_low) else None

        if dc_title is not None and not re.search(r"[-–—]\s*(Brave|Google Chrome|Chrome|Microsoft Edge|Edge|Firefox)$", dc_title, re.IGNORECASE):
            if cfg.get("hide_discord", False):
                return None, None, None, None, None, None
            dc_custom = str(custom_map.get(p_low, "") or custom_map.get("discord.exe", "") or "").strip()
            if dc_custom:
                return "Discord", "Discord", dc_custom, ws_kind, None, None
            in_vc = _is_discord_mic_in_use()
            idle_now = get_idle_seconds()
            just_ret = _update_dc_return_flash(idle_now)
            afk_sec = float(cfg.get("discord_afk_sec", 45) or 45)
            state_txt, detail_txt, _, _srv_url = _parse_discord_status(
                dc_title,
                cfg=cfg,
                in_vc=in_vc,
                is_idle=idle_now >= afk_sec,
                mask_dms=bool(cfg.get("mask_dms", False)),
                just_returned=just_ret,
                server_nicknames=cfg.get("discord_server_nicknames"),
                is_typing=_is_user_typing_in_discord(proc_name),
            )
            return state_txt, "Discord", detail_txt, ws_kind, None, None
        if p_low in EDITOR_TITLES:
            if not raw_title:
                return friendly_app, friendly_app, (custom_text or "editing"), ws_kind, None, None
            parts = [x.strip() for x in raw_title.split(" - ") if x.strip()]
            filtered = [x for x in parts if not any(ed in x.lower() for ed in ("visual studio code", "cursor", "antigravity", "windsurf", "zed", "[administrator]"))]
            if len(filtered) >= 2:
                project = filtered[-1][:36]
                if len(project) <= 2:
                    project = friendly_app
                raw_file = filtered[0][:44]
                lang, branch = _detect_lang_and_branch(project, raw_file)
                return project, friendly_app, (custom_text or raw_file), ws_kind, lang, branch
            if len(filtered) == 1:
                single = filtered[0][:44]
                lang, branch = _detect_lang_and_branch(single, "")
                return friendly_app, friendly_app, (custom_text or single), ws_kind, lang, branch
            return friendly_app, friendly_app, (custom_text or "editing"), ws_kind, None, None
        detail = custom_text or (raw_title[:48] if raw_title else "active")
        return friendly_app, friendly_app, detail, ws_kind, None, None
    except Exception:
        return friendly_app, friendly_app, (custom_text or "active"), ws_kind, None, None


_last_discord_game_check = 0.0
_cached_discord_game = None


_NON_GAME_RPC_NAMES = {
    "spotify", "prometheus", "discord", "visual studio code", "code", "antigravity",
    "cursor", "windsurf", "zed", "neovim", "vim", "intellij", "pycharm", "webstorm",
    "android studio", "sublime", "figma", "blender", "obs", "obs studio", "photoshop",
    "premiere", "after effects", "notion", "obsidian", "postman", "terminal",
    "powershell", "docker", "github desktop", "brave", "chrome", "firefox", "arc",
    "edge", "slack", "metrolist", "youtube music", "yt music", "apple music",
    "soundcloud", "deezer", "tidal", "amazon music", "musicbee", "foobar2000",
    "aimp", "winamp", "vlc", "mpv", "plex", "jellyfin", "kodi",
}


def _looks_like_song_rpc(name, details="", state="", app_id=""):
    n = str(name or "").strip().lower()
    if not n or n in _NON_GAME_RPC_NAMES:
        return True
    if str(app_id or "") == "1532437892318892144":
        return True
    # Metrolist & similar music RPC bridges often emit type=0 with song title as name
    if any(tok in n for tok in ("feat.", " ft.", "(with ", " - slowed", "slowed + reverb", "nightcore", "official audio")):
        return True
    d_low = str(details or "").lower()
    s_low = str(state or "").lower()
    if any(tok in d_low or tok in s_low for tok in ("metrolist", "youtube music", "apple music", "spotify", "listening to")):
        return True
    cur_key = globals().get("_cur_track_key") or ""
    if cur_key and ":" in cur_key:
        cur_title = cur_key.split(":", 1)[1].strip().lower()
        if cur_title and (n == cur_title or cur_title in n or n in cur_title):
            return True
    return False


def get_discord_rpc_game():
    global _last_discord_game_check, _cached_discord_game
    now = time.time()
    if now - _last_discord_game_check < 20.0:
        return _cached_discord_game
    _last_discord_game_check = now
    try:
        req = urllib.request.Request(
            "https://api.lanyard.rest/v1/users/954250474763198494",
            headers={"User-Agent": "CarbonPresence-Desktop/2.0"},
        )
        with urllib.request.urlopen(req, timeout=2.5) as resp:
            payload = json.loads(resp.read().decode("utf-8"))
            for a in payload.get("data", {}).get("activities", []):
                aname = str(a.get("name") or "").strip()
                app_id_str = str(a.get("application_id") or "")
                if (
                    a.get("type") == 0
                    and aname
                    and a.get("id") != "spotify:1"
                    and not _looks_like_song_rpc(aname, a.get("details"), a.get("state"), app_id_str)
                ):
                    _cached_discord_game = aname
                    return _cached_discord_game
            _cached_discord_game = None
    except Exception:
        pass
    return _cached_discord_game


_proc_scan_cache = {"ts": 0.0, "procs": []}


def _get_cached_procs(ttl=10.0):
    now = time.time()
    if now - _proc_scan_cache["ts"] < ttl and _proc_scan_cache["procs"]:
        return _proc_scan_cache["procs"]
    items = []
    try:
        for proc in psutil.process_iter(["name", "exe", "create_time"]):
            pname = (proc.info.get("name") or "").lower().replace(".exe", "")
            if not pname:
                continue
            items.append((pname, (proc.info.get("exe") or "").lower(), proc.info.get("create_time")))
    except Exception:
        pass
    _proc_scan_cache["ts"] = now
    _proc_scan_cache["procs"] = items
    return items


def detect_game_with_start(cfg, app_name, exe_path, proc_name):
    if cfg.get("auto_game_exe", True):
        proc_base = (proc_name or "").lower().replace(".exe", "")
        path_lower = (exe_path or "").lower()
        if proc_base and not any(ex in proc_base for ex in LAUNCHER_EXCLUSIONS):
            for key, title in GAME_PROCESS_ALIASES.items():
                if key in proc_base:
                    return title, None
            if path_lower and any(marker in path_lower for marker in GAME_PATH_MARKERS):
                return (app_name or proc_base.capitalize()), None
        for pname, pexe, ct in _get_cached_procs(10.0):
            if any(ex in pname for ex in LAUNCHER_EXCLUSIONS):
                continue
            start_ms = int(ct * 1000) if ct else None
            for key, title in GAME_PROCESS_ALIASES.items():
                if key in pname:
                    return title, start_ms
            if pexe and any(marker in pexe for marker in GAME_PATH_MARKERS):
                return pname.capitalize(), start_ms
    if "discord.exe" in cfg.get("allowed_apps", []):
        return get_discord_rpc_game(), None
    return None, None


def detect_game(cfg, app_name, exe_path, proc_name):
    g, _ = detect_game_with_start(cfg, app_name, exe_path, proc_name)
    return g
    return None


_media_loop = None
_paused_track_key = None
_paused_track_at_ms = None
_suppressed_paused_key = None
_confirmed_playing_keys = set()
_cur_track_key = None
_cur_started_at_ms = None


async def _fetch_smtc_media_async(cfg):
    global _paused_track_key, _paused_track_at_ms, _suppressed_paused_key, _confirmed_playing_keys, _cur_track_key, _cur_started_at_ms
    mgr = await MediaSessionManager.request_async()
    sessions = list(mgr.get_sessions() or [])
    cur = mgr.get_current_session()
    if cur and cur not in sessions:
        sessions.insert(0, cur)

    allowed = set(cfg.get("allowed_apps", []))
    overrides = cfg.get("app_kinds", {})
    candidates = []
    for s in sessions:
        try:
            raw_id = (s.source_app_user_model_id or "").lower()
            exe_match = raw_id if raw_id.endswith(".exe") else f"{raw_id}.exe"
            is_allowed = (raw_id in allowed) or (exe_match in allowed) or any(a.replace(".exe", "") in raw_id for a in allowed)
            if not is_allowed:
                continue
            pb = s.get_playback_info()
            status = int(pb.playback_status)
            if status not in (4, 5):
                continue
            custom_kind = overrides.get(raw_id) or overrides.get(exe_match) or ""
            is_music = custom_kind == "music" or (
                custom_kind != "watching" and ("spotify" in raw_id or "metrolist" in raw_id or any(k in raw_id for k in MUSIC_APP_HINTS))
            )
            score = (100 if status == 4 else 10) + (30 if ("spotify" in raw_id or "metrolist" in raw_id) else 20 if is_music else 10)
            candidates.append((score, s, status, raw_id, is_music))
        except Exception:
            continue

    if not candidates:
        _paused_track_key = None
        _paused_track_at_ms = None
        _cur_started_at_ms = None
        return None
    candidates.sort(key=lambda x: x[0], reverse=True)
    _, chosen, status, app_id, is_music = candidates[0]

    props = await chosen.try_get_media_properties_async()
    title = (props.title or "").strip()
    artist = (props.artist or "").strip()
    album = (getattr(props, "album_title", "") or "").strip()
    if not title:
        return None

    media_kind = "music" if is_music else "watching"
    if media_kind == "music" and not cfg.get("share_music", True):
        return None
    if media_kind == "watching" and not cfg.get("share_watching", True):
        return None

    tl = chosen.get_timeline_properties()
    raw_pos_ms = max(0, int(tl.position.total_seconds() * 1000))
    dur_ms = max(0, int(tl.end_time.total_seconds() * 1000))

    if media_kind == "watching":
        if cfg.get("skip_localhost", True) and any(k in title.lower() for k in ("localhost", "127.0.0.1", "portfolio")):
            return None
        if cfg.get("skip_shorts", True) and ("youtube" in app_id or "brave" in app_id or "chrome" in app_id or "edge" in app_id):
            if 0 < dur_ms < 45000:
                return None

    now_utc = datetime.now(timezone.utc)
    now_ms = int(now_utc.timestamp() * 1000)
    is_paused = status == 5
    is_playing = status == 4
    live_pos_ms = raw_pos_ms
    if is_playing and tl.last_updated_time:
        try:
            snap_dt = tl.last_updated_time
            if snap_dt.tzinfo is None:
                snap_dt = snap_dt.replace(tzinfo=timezone.utc)
            delta_ms = int((now_utc - snap_dt).total_seconds() * 1000)
            if 0 < delta_ms < 3600000:
                live_pos_ms = raw_pos_ms + delta_ms
        except Exception:
            pass
    if dur_ms > 0:
        live_pos_ms = min(dur_ms, max(0, live_pos_ms))

    t_low, a_low = title.lower(), artist.lower()
    if (
        t_low in ("a site is playing media", "incognito tab", "inprivate tab", "private browsing")
        or a_low in ("incognito tab", "inprivate tab", "private browsing")
        or "a site is playing media" in t_low
        or "incognito tab" in a_low
        or "inprivate tab" in a_low
    ):
        return None
    is_ad = media_kind == "music" and (
        t_low in ("advertisement", "spotify", "spotify free", "audio ad", "mohammed ibrahim")
        or t_low.startswith("advertisement")
        or a_low in ("spotify", "advertisement", "audio ad", "sponsored")
        or (0 < dur_ms <= 36000)
    )

    track_key = f"{media_kind}:{artist}:{title}"
    paused_at_ms = None
    started_at_ms = None
    if is_paused:
        if track_key not in _confirmed_playing_keys or _suppressed_paused_key == track_key:
            return None
        if _paused_track_key != track_key or _paused_track_at_ms is None:
            _paused_track_key = track_key
            _paused_track_at_ms = now_ms
        if now_ms - _paused_track_at_ms >= 5 * 60 * 1000:
            _suppressed_paused_key = track_key
            _paused_track_key = None
            _paused_track_at_ms = None
            return None
        paused_at_ms = _paused_track_at_ms
        _cur_started_at_ms = None
    else:
        _confirmed_playing_keys.add(track_key)
        if len(_confirmed_playing_keys) > 50:
            _confirmed_playing_keys = {track_key}
        _suppressed_paused_key = None
        _paused_track_key = None
        _paused_track_at_ms = None
        calc_start = now_ms - live_pos_ms
        if _cur_track_key != track_key or _cur_started_at_ms is None or abs(calc_start - _cur_started_at_ms) > 3000:
            _cur_track_key = track_key
            _cur_started_at_ms = calc_start
        started_at_ms = _cur_started_at_ms

    return {
        "kind": media_kind,
        "app": app_id.replace(".exe", "") or "media",
        "title": title,
        "artist": artist,
        "album": album,
        "isPlaying": is_playing,
        "isPaused": is_paused,
        "isAd": is_ad,
        "positionMs": live_pos_ms,
        "durationMs": dur_ms or (180000 if media_kind == "music" else 0),
        "startedAt": started_at_ms,
        "pausedAt": paused_at_ms,
    }


def get_windows_media(cfg):
    if not HAS_WINRT_SMTC:
        return None
    global _media_loop
    try:
        if _media_loop is None or _media_loop.is_closed():
            _media_loop = asyncio.new_event_loop()
        return _media_loop.run_until_complete(_fetch_smtc_media_async(cfg))
    except Exception:
        return None


def _load_queue():
    try:
        with open(QUEUE_FILE, "r", encoding="utf-8") as f:
            data = json.load(f)
            return data if isinstance(data, list) else []
    except Exception:
        return []


def _save_queue(items):
    try:
        with open(QUEUE_FILE, "w", encoding="utf-8") as f:
            json.dump(items[-25:], f)
    except Exception:
        pass


_last_sample_time = time.time()
_last_ping_cache = 15
_last_ping_time = 0.0


def get_ping():
    global _last_ping_cache, _last_ping_time
    now = time.time()
    if now - _last_ping_time < 30:
        return _last_ping_cache
    try:
        t0 = time.time()
        s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        s.settimeout(1.0)
        s.connect(("1.1.1.1", 53))
        s.close()
        _last_ping_cache = max(5, int((time.time() - t0) * 1000))
        _last_ping_time = now
    except Exception:
        pass
    return _last_ping_cache


_NON_REAL_APPS = {
    "program manager", "lockapp", "desktop", "none", "python", "pythonw", "node",
    "cmd", "powershell", "pwsh", "conhost", "svchost", "explorer", "file explorer", "taskmgr",
    "searchhost", "shellexperiencehost", "windows shell experience host", "screenclippinghost",
    "applicationframehost", "startmenuexperiencehost", "textinputhost", "idle", "system",
}


def _is_real_user_app(name):
    if not name:
        return False
    low = str(name).strip().lower().replace(".exe", "")
    return bool(low) and low not in _NON_REAL_APPS


def update_screen_time(cfg, active_app, active_game, paused=False):
    global _last_sample_time
    now = time.time()
    elapsed = max(0.5, min(10.0, now - _last_sample_time))
    _last_sample_time = now
    today_dt = datetime.now()
    today_str = today_dt.strftime("%Y-%m-%d")
    days_since_sunday = (today_dt.weekday() + 1) % 7  # Sun=0, Mon=1..Sat=6
    week_start_str = (today_dt - timedelta(days=days_since_sunday)).strftime("%Y-%m-%d")
    cutoff_35_str = (today_dt - timedelta(days=35)).strftime("%Y-%m-%d")
    cutoff_30_str = (today_dt - timedelta(days=29)).strftime("%Y-%m-%d")

    data = {
        "date": today_str,
        "daily_history": {},
        "last_played_game": None,
        "last_played_at": None,
    }
    def _load_usage_json(path):
        with open(path, "r", encoding="utf-8-sig") as f:
            return json.load(f)

    loaded = None
    bak_file = USAGE_FILE + ".bak"
    for cand in (USAGE_FILE, bak_file):
        if os.path.exists(cand):
            try:
                obj = _load_usage_json(cand)
                if isinstance(obj, dict) and (obj.get("daily_history") or obj.get("apps") or obj.get("weekly_apps")):
                    loaded = obj
                    break
            except Exception:
                continue

    if isinstance(loaded, dict):
        data["last_played_game"] = loaded.get("last_played_game")
        data["last_played_at"] = loaded.get("last_played_at")
        hist = loaded.get("daily_history")
        if isinstance(hist, dict):
            for d_key, entry in hist.items():
                if d_key >= cutoff_35_str and isinstance(entry, dict):
                    data["daily_history"][d_key] = {
                        "apps": {k: float(v) for k, v in (entry.get("apps") or {}).items() if _is_real_user_app(k)},
                        "games": {k: float(v) for k, v in (entry.get("games") or {}).items() if str(k).strip().lower() not in ("prometheus", "discord", "spotify")},
                    }
        else:
            # Migrate legacy single-day + weekly_apps format into daily_history
            prev_date = loaded.get("date")
            if prev_date and prev_date >= cutoff_35_str:
                data["daily_history"][prev_date] = {
                    "apps": {k: float(v) for k, v in (loaded.get("apps") or {}).items() if _is_real_user_app(k)},
                    "games": {k: float(v) for k, v in (loaded.get("games") or {}).items() if str(k).strip().lower() not in ("prometheus", "discord", "spotify")},
                }
            w_apps = {k: float(v) for k, v in (loaded.get("weekly_apps") or {}).items() if _is_real_user_app(k)}
            if w_apps and week_start_str < today_str:
                seed_day = week_start_str if prev_date == today_str else (today_dt - timedelta(days=1)).strftime("%Y-%m-%d")
                if seed_day not in data["daily_history"]:
                    data["daily_history"][seed_day] = {"apps": w_apps, "games": {}}

    if today_str not in data["daily_history"]:
        data["daily_history"][today_str] = {"apps": {}, "games": {}}

    today_entry = data["daily_history"][today_str]
    if not paused:
        if _is_real_user_app(active_app):
            today_entry["apps"][active_app] = today_entry["apps"].get(active_app, 0.0) + elapsed
        if active_game and not _looks_like_song_rpc(active_game):
            today_entry["games"][active_game] = today_entry["games"].get(active_game, 0.0) + elapsed
            data["last_played_game"] = active_game
            data["last_played_at"] = int(now * 1000)
        try:
            tmp_file = USAGE_FILE + ".tmp"
            with open(tmp_file, "w", encoding="utf-8") as f:
                json.dump(data, f, indent=2)
                f.flush()
                os.fsync(f.fileno())
            os.replace(tmp_file, USAGE_FILE)
            with open(bak_file, "w", encoding="utf-8") as bf:
                json.dump(data, bf)
        except Exception:
            pass

    total_today_sec = sum(today_entry["apps"].values())
    total_today_min = int(total_today_sec // 60)

    # Sunday-reset weekly totals (Sunday 00:00 -> today)
    weekly_apps = {}
    total_week_sec = 0.0
    total_week_game_sec = 0.0
    total_month_game_sec = 0.0
    active_game_week_sec = 0.0
    active_game_today_sec = sum(
        v for k, v in (today_entry.get("games") or {}).items()
        if active_game and k.lower() == str(active_game).lower()
    )
    for d_key, entry in data["daily_history"].items():
        if d_key >= week_start_str:
            for app_k, sec_v in (entry.get("apps") or {}).items():
                if _is_real_user_app(app_k):
                    weekly_apps[app_k] = weekly_apps.get(app_k, 0.0) + sec_v
                    total_week_sec += sec_v
            for gm_k, sec_v in (entry.get("games") or {}).items():
                total_week_game_sec += sec_v
                if active_game and gm_k.lower() == str(active_game).lower():
                    active_game_week_sec += sec_v
        if d_key >= cutoff_30_str:
            for gm_k, sec_v in (entry.get("games") or {}).items():
                total_month_game_sec += sec_v

    non_game_weekly_apps = {
        k: v for k, v in weekly_apps.items()
        if not any(g in k.lower() for g in GAME_PROCESS_ALIASES)
    }
    if non_game_weekly_apps:
        most_used = max(non_game_weekly_apps, key=non_game_weekly_apps.get)
        most_used_week_min = int(non_game_weekly_apps[most_used] // 60)
    elif weekly_apps:
        most_used = max(weekly_apps, key=weekly_apps.get)
        most_used_week_min = int(weekly_apps[most_used] // 60)
    else:
        most_used = active_app if _is_real_user_app(active_app) else None
        most_used_week_min = 0

    streak_days = 0
    for off in range(0, 60):
        d_chk = (datetime.now() - timedelta(days=off)).strftime("%Y-%m-%d")
        ent = data["daily_history"].get(d_chk) or {}
        day_total = sum((ent.get("apps") or {}).values()) + sum((ent.get("games") or {}).values())
        if day_total >= 60:
            streak_days += 1
        elif off == 0:
            continue
        else:
            break

    return {
        "today_minutes": total_today_min,
        "today_text": f"{total_today_min // 60}h {total_today_min % 60:02d}m screen time today" if total_today_min >= 60 else f"{total_today_min}m screen time today",
        "most_used": most_used,
        "most_used_week_minutes": most_used_week_min,
        "week_hours": f"{int(total_week_sec // 3600)}h {int((total_week_sec % 3600) // 60):02d}m this week",
        "week_game_minutes": int(total_week_game_sec // 60),
        "month_game_minutes": int(total_month_game_sec // 60),
        "active_game_today_minutes": int(active_game_today_sec // 60),
        "active_game_week_minutes": int(active_game_week_sec // 60),
        "active_app": (active_app if _is_real_user_app(active_app) else None) or most_used,
        "last_played_game": data.get("last_played_game"),
        "last_played_at": data.get("last_played_at"),
        "streak_days": streak_days,
    }


def _norm_track_key(title, artist):
    a = (artist or "").split(";")[0].split(",")[0].split(" feat.")[0].split(" ft.")[0].strip().lower()
    t = (title or "").strip().lower()
    return f"{a}:{t}"


class DesktopAppState:
    def __init__(self):
        self.cfg = load_config()
        self.lock = threading.Lock()
        self.status = "starting..."
        self.last_ok = False
        self.last_sync_at = ""
        self.live_media = None
        self.live_game = None
        self.live_workspace = None
        self.live_workspace_app = None
        self.live_workspace_detail = None
        self.live_idle = "active"
        self.live_hw = {}
        self.queue_len = len(_load_queue())
        self.cached_apps = sorted(list(self.cfg.get("allowed_apps", [])))
        self.app_paths = {}
        self.stop_event = threading.Event()
        self.tray_icon = None
        self.window = None

    def set_config_key(self, k, v):
        with self.lock:
            self.cfg[k] = v
            save_config(self.cfg)
        if k == "start_with_windows":
            set_windows_startup(bool(v))

    def scan_running_apps(self):
        ignored_sys = {
            "svchost.exe", "conhost.exe", "dwm.exe", "csrss.exe",
            "lsass.exe", "services.exe", "runtimebroker.exe", "dllhost.exe",
            "backgroundtaskhost.exe", "taskhostw.exe", "sihost.exe", "ctfmon.exe",
            "searchhost.exe", "searchindexer.exe", "shellexperiencehost.exe",
            "startmenuexperiencehost.exe", "textinputhost.exe", "applicationframehost.exe",
            "lockapp.exe", "systemsettings.exe", "smartscreen.exe", "audiodg.exe",
            "spoolsv.exe", "wmprivse.exe", "dashost.exe", "aggregatorhost.exe",
            "widgets.exe", "widgetservice.exe", "msedgewebview2.exe", "winlogon.exe",
            "fontdrvhost.exe", "smss.exe", "wininit.exe", "carbonpresence-windows.exe",
        }
        visible_pids = set()
        try:
            WNDENUMPROC = ctypes.WINFUNCTYPE(ctypes.wintypes.BOOL, ctypes.wintypes.HWND, ctypes.wintypes.LPARAM)
            def _cb(hwnd, _lp):
                if user32.IsWindowVisible(hwnd):
                    tlen = user32.GetWindowTextLengthW(hwnd)
                    if tlen > 0:
                        title = _read_window_title(hwnd)
                        if title and title not in ("Program Manager", "Windows Input Experience"):
                            pid = ctypes.wintypes.DWORD()
                            user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
                            if pid.value:
                                visible_pids.add(pid.value)
                return True
            user32.EnumWindows(WNDENUMPROC(_cb), 0)
        except Exception:
            pass

        found = {a for a in (self.cfg.get("allowed_apps") or []) if a.endswith(".exe") and a not in ignored_sys}
        try:
            for p in psutil.process_iter(["pid", "name", "exe"]):
                n = (p.info.get("name") or "").lower()
                if not n.endswith(".exe") or n in ignored_sys or ".sys" in n:
                    continue
                exep = p.info.get("exe") or ""
                if exep and os.path.exists(exep):
                    self.app_paths[n] = exep
                low_path = exep.lower()
                if "\\windows\\system32\\" in low_path or "\\windows\\systemapps\\" in low_path or "\\windows\\syswow64\\" in low_path:
                    if n not in ("windowsterminal.exe", "powershell.exe", "cmd.exe", "notepad.exe"):
                        continue
                if p.info.get("pid") in visible_pids:
                    found.add(n)
        except Exception:
            pass
        return sorted(found)


class JsApi:
    def __init__(self, app_state: DesktopAppState):
        self.state = app_state

    def get_snapshot(self):
        with self.state.lock:
            cfg = dict(self.state.cfg)
            snooze_left = max(0, int((cfg.get("snooze_until", 0) - time.time()) // 60))
            return {
                "version": APP_VERSION,
                "versionCode": APP_VERSION_CODE,
                "status": self.state.status,
                "lastOk": self.state.last_ok,
                "lastSyncAt": self.state.last_sync_at,
                "queueLen": self.state.queue_len,
                "media": self.state.live_media,
                "game": self.state.live_game,
                "workspace": self.state.live_workspace,
                "idleState": self.state.live_idle,
                "hw": self.state.live_hw,
                "snoozeMinutes": snooze_left,
                "config": cfg,
                "apps": list(self.state.cached_apps),
                "discordHistory": list(_dc_recent_history),
                "defaultDiscordLines": dict(DEFAULT_DISCORD_LINES),
            }

    def set_toggle(self, key, val):
        self.state.set_config_key(key, bool(val))
        if key == "mask_dms":
            self.state.set_config_key("dm_privacy_mode", "all" if bool(val) else "off")
        return {"ok": True}

    def save_discord_config(self, patch):
        if not isinstance(patch, dict):
            return {"ok": False}

        def _safe_int(val, default, lo, hi):
            try:
                return max(lo, min(hi, int(str(val).strip())))
            except Exception:
                return default

        int_bounds = {
            "dm_auto_mask_start": (23, 0, 23),
            "dm_auto_mask_end": (7, 0, 23),
            "discord_rotate_mins": (5, 1, 180),
            "discord_afk_sec": (45, 5, 3600),
            "discord_minimized_hold_sec": (180, 10, 3600),
        }
        with self.state.lock:
            for k, v in patch.items():
                if k == "discord_custom_lines" and isinstance(v, dict):
                    merged = dict(DEFAULT_DISCORD_LINES)
                    if isinstance(self.state.cfg.get("discord_custom_lines"), dict):
                        merged.update(self.state.cfg["discord_custom_lines"])
                    for lk, lv in v.items():
                        merged[lk] = str(lv or "").strip() or DEFAULT_DISCORD_LINES.get(lk, "")
                    self.state.cfg["discord_custom_lines"] = merged
                elif k in int_bounds:
                    dflt, lo, hi = int_bounds[k]
                    self.state.cfg[k] = _safe_int(v, dflt, lo, hi)
                else:
                    self.state.cfg[k] = v
            if "dm_privacy_mode" in patch:
                self.state.cfg["mask_dms"] = str(patch["dm_privacy_mode"]).lower() == "all"
            save_config(self.state.cfg)
        return {"ok": True}

    def apply_discord_preset(self, name):
        preset = DISCORD_PRESETS.get(str(name or "").lower())
        if not preset:
            return {"ok": False}
        return self.save_discord_config(preset)

    def reset_discord_defaults(self):
        return self.save_discord_config({
            "dm_privacy_mode": "off",
            "mask_dms": False,
            "private_dm_users": [],
            "private_dm_aliases": {},
            "dm_auto_mask_enabled": False,
            "dm_auto_mask_start": 23,
            "dm_auto_mask_end": 7,
            "hide_discord": False,
            "discord_late_night": True,
            "discord_weekend": True,
            "discord_smart_verbs": True,
            "discord_high_ping": True,
            "discord_return_flash": True,
            "discord_post_coding_break": True,
            "discord_obs_safe_mode": True,
            "discord_typing_flip": True,
            "discord_hotkey_enabled": True,
            "discord_fullscreen_privacy": True,
            "discord_session_clock_mode": "channel",
            "discord_rotate_enabled": False,
            "discord_rotate_mins": 5,
            "discord_rotating_subtitles": ["procrastinating", "avoiding responsibilities", "ignoring notifications"],
            "discord_afk_sec": 45,
            "discord_minimized_hold_sec": 180,
            "discord_sticky_note": "",
            "discord_server_nicknames": {"prometheus": "home turf"},
            "discord_server_moods": {},
            "discord_server_links": {},
            "blocked_discord_servers": [],
            "blocked_discord_channels": [],
            "discord_keyword_redact": ["otp", "password", "bank", "invoice", "secret"],
            "discord_custom_lines": dict(DEFAULT_DISCORD_LINES),
        })

    def toggle_allowed_app(self, exe_name, enabled):
        exe_low = str(exe_name).strip().lower()
        with self.state.lock:
            apps = set(self.state.cfg.get("allowed_apps", []))
            if enabled:
                apps.add(exe_low)
            else:
                apps.discard(exe_low)
            self.state.cfg["allowed_apps"] = sorted(apps)
            if exe_low not in self.state.cached_apps:
                self.state.cached_apps = sorted(set(self.state.cached_apps) | {exe_low})
            save_config(self.state.cfg)
        return {"ok": True}

    def add_allowed_app(self, exe_name):
        exe_low = str(exe_name or "").strip().lower()
        if not exe_low:
            return {"ok": False}
        if not exe_low.endswith(".exe"):
            exe_low += ".exe"
        return self.toggle_allowed_app(exe_low, True)

    def cycle_app_kind(self, exe_name):
        exe_low = str(exe_name).strip().lower()
        order = ["", "coding", "watching", "music", "gaming"]
        with self.state.lock:
            kinds = dict(self.state.cfg.get("app_kinds", {}))
            cur = kinds.get(exe_low, "")
            idx = order.index(cur) if cur in order else 0
            nxt = order[(idx + 1) % len(order)]
            if nxt:
                kinds[exe_low] = nxt
            else:
                kinds.pop(exe_low, None)
            self.state.cfg["app_kinds"] = kinds
            save_config(self.state.cfg)
            return {"kind": nxt or "auto"}

    def set_app_custom_text(self, exe_name, text):
        exe_low = str(exe_name).strip().lower()
        clean = str(text or "").strip()[:60]
        with self.state.lock:
            cmap = dict(self.state.cfg.get("app_custom_text", {}))
            if clean:
                cmap[exe_low] = clean
            else:
                cmap.pop(exe_low, None)
            self.state.cfg["app_custom_text"] = cmap
            save_config(self.state.cfg)
        return {"ok": True}

    def set_global_custom_text(self, text):
        clean = str(text or "").strip()[:60]
        with self.state.lock:
            self.state.cfg["global_custom_text"] = clean
            save_config(self.state.cfg)
        return {"ok": True}

    def save_connection(self, hub_url, token):
        with self.state.lock:
            self.state.cfg["hub_url"] = (hub_url or DEFAULT_HUB_URL).strip()
            self.state.cfg["token"] = (token or "").strip()
            save_config(self.state.cfg)
        return {"ok": True}

    def pair_code(self, code):
        clean = str(code or "").strip()
        if len(clean) != 6:
            return {"ok": False, "error": "Enter 6 digits"}
        try:
            req = urllib.request.Request(
                PAIR_CLAIM_URL,
                data=json.dumps({"code": clean, "device": "laptop"}).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=5) as resp:
                data = json.loads(resp.read().decode("utf-8"))
                if data.get("ok") and data.get("token"):
                    self.save_connection(data.get("hubUrl", DEFAULT_HUB_URL), data["token"])
                    return {"ok": True, "hubUrl": data.get("hubUrl", DEFAULT_HUB_URL)}
                return {"ok": False, "error": data.get("error", "Pair failed")}
        except Exception as e:
            return {"ok": False, "error": str(e)}

    def toggle_snooze(self):
        with self.state.lock:
            cur = self.state.cfg.get("snooze_until", 0)
            self.state.cfg["snooze_until"] = 0 if cur > time.time() else time.time() + 1800
            save_config(self.state.cfg)
        return {"ok": True}

    def check_update(self):
        try:
            req = urllib.request.Request(VERSION_JSON_URL, headers={"User-Agent": "CarbonPresence-Windows"})
            with urllib.request.urlopen(req, timeout=4.5) as resp:
                info = json.loads(resp.read().decode("utf-8"))
                rc = int(info.get("windowsVersionCode", info.get("versionCode", APP_VERSION_CODE)))
                url = info.get("windowsExeUrl", "")
                if rc > APP_VERSION_CODE and url:
                    return {"update": True, "version": info.get("windowsVersionName", "latest"), "url": url}
                return {"update": False, "version": APP_VERSION}
        except Exception as e:
            return {"error": str(e)}

    def install_update(self, exe_url):
        if not getattr(sys, "frozen", False):
            return {"ok": False, "error": "Self-update runs in compiled .exe only"}
        try:
            tmp_exe = os.path.join(tempfile.gettempdir(), "CarbonPresence-Update.exe")
            urllib.request.urlretrieve(exe_url, tmp_exe)
            cur_exe = sys.executable
            bat = os.path.join(tempfile.gettempdir(), "carbon_update.bat")
            with open(bat, "w", encoding="utf-8") as f:
                f.write(
                    f'@echo off\r\ntimeout /t 2 /nobreak >nul\r\ncopy /y "{tmp_exe}" "{cur_exe}" >nul\r\nstart "" "{cur_exe}"\r\ndel "%~f0"\r\n'
                )
            subprocess.Popen(["cmd", "/c", bat], creationflags=0x08000000)
            os._exit(0)
        except Exception as e:
            return {"ok": False, "error": str(e)}


TOGGLE_ITEMS = [
    ("sync_enabled", "Background Sync"),
    ("share_music", "Share Music (Now Playing + Scrobble)"),
    ("share_watching", "Share Watching (YouTube / OTT)"),
    ("auto_game_exe", "Auto Game Exe Detection"),
    ("workspace_detector", "Coding Workspace Detector"),
    ("afk_idle", "AFK / Lock Screen Idle (>5m)"),
    ("skip_shorts", "Ignore YouTube Shorts (<45s)"),
    ("start_with_windows", "Start With Windows Logon"),
]


UI_HTML = r"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Carbon Presence</title>
<style>
  :root {
    --bg: #000000;
    --card: #111113;
    --border: rgba(255, 255, 255, 0.08);
    --text: #f5f5f7;
    --muted: #8e8e93;
    --emerald: #30d158;
    --amber: #ffd60a;
    --rose: #ff453a;
  }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    background: var(--bg);
    color: var(--text);
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", Roboto, sans-serif;
    font-size: 13px;
    line-height: 1.45;
    padding: 20px;
    -webkit-font-smoothing: antialiased;
  }
  .mono { font-family: "SF Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
  .header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding-bottom: 16px;
    border-bottom: 1px solid var(--border);
    margin-bottom: 16px;
  }
  .brand { display: flex; flex-direction: column; gap: 3px; }
  .brand-row { display: flex; align-items: center; gap: 8px; }
  .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--muted); flex-shrink: 0; transition: all 0.2s; }
  .dot.ok { background: var(--emerald); box-shadow: 0 0 10px rgba(48,209,88,0.5); }
  .dot.warn { background: var(--amber); }
  .dot.err { background: var(--rose); }
  .title { font-size: 14px; font-weight: 600; letter-spacing: -0.01em; }
  .sub { font-size: 11px; color: var(--muted); }
  .actions { display: flex; gap: 6px; }
  button {
    background: rgba(255, 255, 255, 0.06);
    color: var(--text);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 6px 11px;
    font-size: 11px;
    font-weight: 500;
    cursor: pointer;
    font-family: inherit;
    transition: all 0.18s cubic-bezier(0.2, 0.8, 0.2, 1);
  }
  button:hover { background: rgba(255, 255, 255, 0.11); border-color: rgba(255, 255, 255, 0.16); transform: translateY(-0.5px); }
  button:active { transform: scale(0.98); }
  button.primary { background: #f5f5f7; color: #000000; border-color: #f5f5f7; font-weight: 600; }
  button.primary:hover { background: #ffffff; }
  .card {
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: 12px;
    padding: 15px 16px;
    margin-bottom: 12px;
  }
  .card-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    font-size: 10px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.07em;
    color: var(--muted);
    margin-bottom: 11px;
  }
  .live-main { font-size: 15px; font-weight: 600; letter-spacing: -0.01em; margin-bottom: 4px; word-break: break-word; }
  .live-sub { font-size: 12px; color: var(--muted); word-break: break-word; }
  .hw-row {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
    margin-top: 12px;
    padding-top: 11px;
    border-top: 1px solid var(--border);
    font-size: 11px;
    color: var(--muted);
  }
  .toggles { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
  .toggle-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 8px 10px;
    background: rgba(255, 255, 255, 0.03);
    border: 1px solid var(--border);
    border-radius: 9px;
    cursor: pointer;
    user-select: none;
    transition: background 0.16s, border-color 0.16s;
  }
  .toggle-item:hover { background: rgba(255, 255, 255, 0.06); border-color: rgba(255, 255, 255, 0.15); }
  .toggle-label { font-size: 11.5px; font-weight: 500; color: var(--text); }
  .pill {
    font-size: 10px;
    font-weight: 600;
    padding: 2px 7px;
    border-radius: 999px;
    background: rgba(255, 255, 255, 0.08);
    color: var(--muted);
    flex-shrink: 0;
  }
  .pill.on { background: rgba(48,209,88,0.18); color: var(--emerald); }
  .row { display: flex; gap: 6px; margin-bottom: 9px; }
  input {
    flex: 1;
    min-width: 0;
    background: rgba(0, 0, 0, 0.45);
    color: var(--text);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 7px 10px;
    font-size: 12px;
    outline: none;
    transition: border-color 0.15s;
  }
  input:focus, select:focus { border-color: rgba(255, 255, 255, 0.28); }
  select {
    background: rgba(0, 0, 0, 0.45);
    color: var(--text);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 7px 9px;
    font-size: 12px;
    outline: none;
  }
  .tabs {
    display: flex;
    gap: 6px;
    padding: 4px;
    background: rgba(255, 255, 255, 0.03);
    border: 1px solid var(--border);
    border-radius: 11px;
    margin-bottom: 14px;
  }
  .tab-btn {
    flex: 1;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 7px;
    padding: 7px 12px;
    border-radius: 8px;
    border: 1px solid transparent;
    background: transparent;
    color: var(--muted);
    font-size: 12px;
    font-weight: 600;
  }
  .tab-btn:hover { transform: none; background: rgba(255, 255, 255, 0.04); color: var(--text); }
  .tab-btn.active { background: #1c1c20; border-color: rgba(255, 255, 255, 0.12); color: var(--text); }
  .tab-btn.active-dc { background: rgba(88, 101, 242, 0.18); border-color: rgba(88, 101, 242, 0.45); color: #c7d2fe; }
  .badge {
    font-size: 9px;
    font-weight: 700;
    padding: 2px 6px;
    border-radius: 999px;
    letter-spacing: 0.05em;
    background: rgba(255, 255, 255, 0.08);
    color: var(--muted);
  }
  .badge.live { background: rgba(88, 101, 242, 0.25); color: #a5b4fc; }
  .badge.masked { background: rgba(255, 159, 10, 0.22); color: var(--amber); }
  .badge.hidden { background: rgba(255, 69, 58, 0.2); color: var(--rose); }
  .seg { display: flex; gap: 6px; margin-bottom: 10px; }
  .seg-btn { flex: 1; padding: 7px 8px; font-size: 11px; text-align: center; }
  .seg-btn.on { background: rgba(88, 101, 242, 0.22); border-color: rgba(88, 101, 242, 0.55); color: #e0e7ff; }
  .chips { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 8px; }
  .chip {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 4px 9px;
    border-radius: 999px;
    background: rgba(255, 255, 255, 0.06);
    border: 1px solid var(--border);
    font-size: 11px;
  }
  .chip button {
    padding: 0 3px;
    background: transparent;
    border: none;
    color: var(--muted);
    font-size: 12px;
    line-height: 1;
  }
  .chip button:hover { color: var(--rose); background: transparent; transform: none; }
  .kv-list { display: flex; flex-direction: column; gap: 5px; margin-bottom: 8px; }
  .kv-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 6px 9px;
    border-radius: 8px;
    background: rgba(255, 255, 255, 0.03);
    border: 1px solid var(--border);
    font-size: 11px;
  }
  .kv-row span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .lines-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
  .field { display: flex; flex-direction: column; gap: 4px; }
  .field label { font-size: 10px; color: var(--muted); text-transform: uppercase; letter-spacing: 0.05em; }
  .sticky-bar {
    position: sticky;
    bottom: 10px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 10px 12px;
    background: rgba(18, 18, 22, 0.92);
    backdrop-filter: blur(12px);
    border: 1px solid rgba(255, 255, 255, 0.14);
    border-radius: 12px;
    margin-top: 8px;
  }
  .dirty-dot { color: var(--amber); font-size: 11px; }
  .apps-list {
    max-height: 195px;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 5px;
  }
  .app-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 6px 9px;
    background: rgba(255, 255, 255, 0.03);
    border: 1px solid var(--border);
    border-radius: 9px;
  }
  .app-left { display: flex; align-items: center; gap: 8px; min-width: 0; }
  .app-name { font-size: 12px; font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .toast {
    position: fixed;
    bottom: 16px;
    right: 16px;
    background: rgba(28, 28, 30, 0.94);
    backdrop-filter: blur(12px);
    border: 1px solid rgba(255, 255, 255, 0.14);
    color: var(--text);
    padding: 8px 13px;
    border-radius: 10px;
    font-size: 11px;
    display: none;
    box-shadow: 0 8px 24px rgba(0,0,0,0.45);
  }
  @media (max-width: 480px) { .toggles { grid-template-columns: 1fr; } }
</style>
</head>
<body>
  <div class="header">
    <div class="brand">
      <div class="brand-row">
        <span id="statusDot" class="dot"></span>
        <span class="title mono">CARBON PRESENCE</span>
        <span id="verTag" class="sub mono"></span>
      </div>
      <div id="statusText" class="sub mono">connecting...</div>
    </div>
    <div class="actions">
      <button id="snoozeBtn" class="mono" onclick="toggleSnooze()">snooze 30m</button>
      <button id="updBtn" class="mono" onclick="checkUpdates()">updates</button>
    </div>
  </div>

  <div class="tabs">
    <button id="tabGenBtn" class="tab-btn active mono" onclick="switchTab('general')">General</button>
    <button id="tabDcBtn" class="tab-btn mono" onclick="switchTab('discord')">
      <span>Discord</span>
      <span id="dcModeBadge" class="badge">LIVE</span>
    </button>
  </div>

  <div id="generalPane">
  <div class="card">
    <div class="card-head mono">
      <span>Live Stream</span>
      <span id="syncMeta">--</span>
    </div>
    <div id="liveMain" class="live-main">idle</div>
    <div id="liveSub" class="live-sub mono">--</div>
    <div id="hwRow" class="hw-row mono">--</div>
  </div>

  <div class="card">
    <div class="card-head mono">
      <span>Feature Toggles</span>
    </div>
    <div id="togglesGrid" class="toggles"></div>
  </div>

  <div class="card">
    <div class="card-head mono">
      <span>Allowed Apps &amp; Custom Text</span>
      <span id="appsCount">0</span>
    </div>
    <div class="row">
      <input id="globalTextInput" class="mono" placeholder="global custom text below app (optional)" />
      <button class="mono" onclick="saveGlobalText()">set</button>
    </div>
    <div class="row" style="flex-wrap:wrap">
      <button class="mono" onclick="setPreset('locked in')">locked in</button>
      <button class="mono" onclick="setPreset('watching anime')">watching anime</button>
      <button class="mono" onclick="setPreset('late night build')">late night build</button>
      <button class="mono" onclick="setPreset('afk')">afk</button>
      <button class="mono" onclick="setPreset('')">clear</button>
    </div>
    <div class="row">
      <input id="newAppInput" class="mono" placeholder="app name (e.g. figma)" onkeydown="if(event.key==='Enter')addApp()" />
      <button class="mono" onclick="addApp()">+ add</button>
    </div>
    <div id="appsList" class="apps-list"></div>
  </div>

  <div class="card">
    <div class="card-head mono"><span>6-Digit Pairing &amp; Hub</span></div>
    <div class="row">
      <input id="pairCodeInput" class="mono" placeholder="6-digit code from /presence" maxlength="6" />
      <button class="primary mono" onclick="claimPair()">pair</button>
    </div>
    <div class="row" style="margin-bottom:0">
      <input id="hubUrlInput" class="mono" placeholder="hub url" />
      <input id="tokenInput" class="mono" placeholder="device token" type="password" />
      <button class="mono" onclick="saveConn()">save</button>
    </div>
  </div>
  </div>

  <div id="discordPane" style="display:none">
    <div class="card">
      <div class="card-head mono">
        <span>Discord Preview</span>
        <span id="dcPreviewMode" class="badge live">LIVE</span>
      </div>
      <div id="dcPrev1" class="live-main">on discord</div>
      <div id="dcPrev2" class="live-sub mono" style="margin-bottom:10px">online</div>
      <div class="row" style="flex-wrap:wrap; margin-bottom:0">
        <button class="mono" onclick="applyDcPreset('locked_in')">locked in</button>
        <button class="mono" onclick="applyDcPreset('ghosting')">ghosting</button>
        <button class="mono" onclick="applyDcPreset('minimal')">minimal</button>
        <button class="mono" onclick="applyDcPreset('chill')">chill</button>
        <button class="mono" style="margin-left:auto; color:#fca5a5" onclick="resetDcDefaults()">reset</button>
      </div>
    </div>

    <div class="card">
      <div class="card-head mono"><span>DM Privacy &amp; Private Users</span></div>
      <div class="seg">
        <button id="privOff" class="seg-btn mono" onclick="setPrivMode('off')">Off</button>
        <button id="privList" class="seg-btn mono" onclick="setPrivMode('list')">Private List Only</button>
        <button id="privAll" class="seg-btn mono" onclick="setPrivMode('all')">Mask All DMs</button>
      </div>
      <div id="privUsersChips" class="chips"></div>
      <div class="row">
        <input id="privUserInp" class="mono" placeholder="add username to hide (e.g. priyanshu)" onkeydown="if(event.key==='Enter')addChip('private_dm_users','privUserInp')" />
        <button class="mono" onclick="addChip('private_dm_users','privUserInp')">+ add</button>
      </div>
      <div class="card-head mono" style="margin-top:8px"><span>Per-User Custom Aliases</span></div>
      <div id="dmAliasesList" class="kv-list"></div>
      <div class="row">
        <input id="aliasUserInp" class="mono" placeholder="@user" style="max-width:130px" />
        <input id="aliasTextInp" class="mono" placeholder="custom line (e.g. in a call)" onkeydown="if(event.key==='Enter')addKv('private_dm_aliases','aliasUserInp','aliasTextInp')" />
        <button class="mono" onclick="addKv('private_dm_aliases','aliasUserInp','aliasTextInp')">+ add</button>
      </div>
      <div class="row" style="align-items:center; margin-bottom:0">
        <label style="font-size:11px; color:var(--muted); display:flex; align-items:center; gap:6px; cursor:pointer">
          <input id="dcAutoMaskChk" type="checkbox" style="flex:0; width:auto" onchange="markDcDirty()" />
          <span>Auto-mask IST</span>
        </label>
        <input id="dcAutoStart" class="mono" type="number" min="0" max="23" style="max-width:64px" oninput="markDcDirty()" />
        <span class="sub mono">to</span>
        <input id="dcAutoEnd" class="mono" type="number" min="0" max="23" style="max-width:64px" oninput="markDcDirty()" />
      </div>
    </div>

    <div class="card">
      <div class="card-head mono"><span>Behavior &amp; Clock</span></div>
      <div id="dcTogglesGrid" class="toggles" style="margin-bottom:10px"></div>
      <div class="seg">
        <button id="clkChannel" class="seg-btn mono" onclick="setClockMode('channel')">00:00 Per Channel</button>
        <button id="clkSession" class="seg-btn mono" onclick="setClockMode('session')">00:00 Full Session</button>
      </div>
      <div class="lines-grid" style="grid-template-columns:1fr 1fr 1fr; margin-bottom:8px">
        <div class="field"><label>AFK (sec)</label><input id="dcAfkSec" class="mono" type="number" min="5" oninput="markDcDirty()" /></div>
        <div class="field"><label>Hold (sec)</label><input id="dcHoldSec" class="mono" type="number" min="10" oninput="markDcDirty()" /></div>
        <div class="field"><label>Rotate (min)</label><input id="dcRotMin" class="mono" type="number" min="1" oninput="markDcDirty()" /></div>
      </div>
      <div class="field" style="margin-bottom:8px">
        <label>Sticky Note (optional)</label>
        <input id="dcStickyInp" class="mono" placeholder="e.g. shipping v2" oninput="markDcDirty()" />
      </div>
      <div class="field">
        <label>Rotating Subtitles</label>
        <div id="rotSubsChips" class="chips"></div>
        <div class="row" style="margin-bottom:0">
          <input id="rotSubInp" class="mono" placeholder="add rotating subtitle" onkeydown="if(event.key==='Enter')addChip('discord_rotating_subtitles','rotSubInp')" />
          <button class="mono" onclick="addChip('discord_rotating_subtitles','rotSubInp')">+ add</button>
        </div>
      </div>
    </div>

    <div class="card">
      <div class="card-head mono"><span>Status Messages</span></div>
      <div id="dcLinesGrid" class="lines-grid"></div>
    </div>

    <div class="card">
      <div class="card-head mono"><span>Servers, Filters &amp; Recent History</span></div>
      <div class="field" style="margin-bottom:8px">
        <label>Server Nicknames</label>
        <div id="srvNicksList" class="kv-list"></div>
        <div class="row" style="margin-bottom:0">
          <input id="nickKeyInp" class="mono" placeholder="server name" />
          <input id="nickValInp" class="mono" placeholder="nickname" onkeydown="if(event.key==='Enter')addKv('discord_server_nicknames','nickKeyInp','nickValInp')" />
          <button class="mono" onclick="addKv('discord_server_nicknames','nickKeyInp','nickValInp')">+ add</button>
        </div>
      </div>
      <div class="field" style="margin-bottom:8px">
        <label>Server Mood Overrides</label>
        <div id="srvMoodsList" class="kv-list"></div>
        <div class="row" style="margin-bottom:0">
          <input id="moodKeyInp" class="mono" placeholder="server name" />
          <input id="moodValInp" class="mono" placeholder="line 2 mood" onkeydown="if(event.key==='Enter')addKv('discord_server_moods','moodKeyInp','moodValInp')" />
          <button class="mono" onclick="addKv('discord_server_moods','moodKeyInp','moodValInp')">+ add</button>
        </div>
      </div>
      <div class="field" style="margin-bottom:8px">
        <label>Server Invite Links</label>
        <div id="srvLinksList" class="kv-list"></div>
        <div class="row" style="margin-bottom:0">
          <input id="linkKeyInp" class="mono" placeholder="server name" />
          <input id="linkValInp" class="mono" placeholder="https://discord.gg/..." onkeydown="if(event.key==='Enter')addKv('discord_server_links','linkKeyInp','linkValInp')" />
          <button class="mono" onclick="addKv('discord_server_links','linkKeyInp','linkValInp')">+ add</button>
        </div>
      </div>
      <div class="field" style="margin-bottom:8px">
        <label>Blocked Servers</label>
        <div id="blkSrvChips" class="chips"></div>
        <div class="row" style="margin-bottom:0">
          <input id="blkSrvInp" class="mono" placeholder="server name" onkeydown="if(event.key==='Enter')addChip('blocked_discord_servers','blkSrvInp')" />
          <button class="mono" onclick="addChip('blocked_discord_servers','blkSrvInp')">+ add</button>
        </div>
      </div>
      <div class="field" style="margin-bottom:8px">
        <label>Blocked Channels</label>
        <div id="blkChChips" class="chips"></div>
        <div class="row" style="margin-bottom:0">
          <input id="blkChInp" class="mono" placeholder="#channel" onkeydown="if(event.key==='Enter')addChip('blocked_discord_channels','blkChInp')" />
          <button class="mono" onclick="addChip('blocked_discord_channels','blkChInp')">+ add</button>
        </div>
      </div>
      <div class="field" style="margin-bottom:10px">
        <label>Keyword Redactor</label>
        <div id="redactChips" class="chips"></div>
        <div class="row" style="margin-bottom:0">
          <input id="redactInp" class="mono" placeholder="word to redact" onkeydown="if(event.key==='Enter')addChip('discord_keyword_redact','redactInp')" />
          <button class="mono" onclick="addChip('discord_keyword_redact','redactInp')">+ add</button>
        </div>
      </div>
      <div class="card-head mono"><span>Recent History</span></div>
      <div id="dcHistList" class="kv-list" style="margin-bottom:0"></div>
    </div>

    <div class="sticky-bar">
      <span id="dcDirtyTag" class="dirty-dot mono"></span>
      <div style="display:flex; gap:6px; margin-left:auto">
        <button class="mono" onclick="exportDcJson()">export</button>
        <button class="mono" onclick="importDcJson()">import</button>
        <button class="primary mono" onclick="saveDiscordAll()">save (Ctrl+S)</button>
      </div>
    </div>
  </div>

  <div id="toast" class="toast mono"></div>

<script>
const TOGGLE_LABELS = [
  ["sync_enabled", "Background Sync"],
  ["share_music", "Share Music"],
  ["share_watching", "Share Watching"],
  ["auto_game_exe", "Auto Game Exe"],
  ["workspace_detector", "Workspace & App"],
  ["hide_window_titles", "Hide Tab Titles"],
  ["afk_idle", "AFK Idle (>5m)"],
  ["skip_shorts", "Skip YT Shorts"],
  ["mask_dms", "Mask Discord DMs"],
  ["hide_discord", "Hide Discord"],
  ["start_with_windows", "Run at Startup"]
];
const FRIENDLY_NAMES = {
  "code.exe": "VS Code",
  "cursor.exe": "Cursor",
  "antigravity.exe": "Antigravity",
  "zed.exe": "Zed",
  "windsurf.exe": "Windsurf",
  "brave.exe": "Brave",
  "chrome.exe": "Chrome",
  "msedge.exe": "Edge",
  "firefox.exe": "Firefox",
  "arc.exe": "Arc",
  "windowsterminal.exe": "Terminal",
  "powershell.exe": "PowerShell",
  "pwsh.exe": "PowerShell",
  "cmd.exe": "Command Prompt",
  "figma.exe": "Figma",
  "blender.exe": "Blender",
  "obs64.exe": "OBS Studio",
  "discord.exe": "Discord",
  "spotify.exe": "Spotify",
  "notion.exe": "Notion",
  "obsidian.exe": "Obsidian",
  "postman.exe": "Postman",
  "docker desktop.exe": "Docker",
  "githubdesktop.exe": "GitHub Desktop",
  "slack.exe": "Slack",
  "explorer.exe": "File Explorer"
};
function cleanAppLabel(exe) {
  if (FRIENDLY_NAMES[exe]) return FRIENDLY_NAMES[exe];
  const base = exe.replace(/\.exe$/i, "");
  return base.charAt(0).toUpperCase() + base.slice(1);
}
let lastConnInit = false;
let lastAppsSig = "";

function toast(msg) {
  const el = document.getElementById("toast");
  el.textContent = msg;
  el.style.display = "block";
  clearTimeout(window._tt);
  window._tt = setTimeout(() => el.style.display = "none", 2600);
}

async function post(url, body = {}) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  return res.json();
}

function render(s) {
  document.getElementById("verTag").textContent = "v" + (s.version || "");
  const dot = document.getElementById("statusDot");
  dot.className = "dot " + (s.lastOk ? "ok" : (s.status === "paused" ? "warn" : "err"));
  document.getElementById("statusText").textContent = (s.status || "starting") + (s.snoozeMinutes > 0 ? " · snoozed " + s.snoozeMinutes + "m" : "");
  document.getElementById("snoozeBtn").textContent = s.snoozeMinutes > 0 ? "resume (" + s.snoozeMinutes + "m)" : "snooze 30m";
  document.getElementById("syncMeta").textContent = (s.lastSyncAt || "--") + " · q:" + (s.queueLen || 0);

  const lines = [];
  if (s.media && s.media.title) {
    lines.push((s.media.isPaused ? "[paused] " : "[playing] ") + s.media.title + " - " + (s.media.artist || "") + " (" + (s.media.app || "media") + ")");
  }
  if (s.game) lines.push("[game] " + s.game);
  if (s.workspace) {
    const appTag = s.workspaceApp ? s.workspaceApp + " · " : "";
    const det = s.workspaceDetail ? " (" + s.workspaceDetail + ")" : "";
    lines.push("[app] " + appTag + s.workspace + det);
  }
  document.getElementById("liveMain").textContent = lines[0] || ("idle (" + (s.idleState || "active") + ")");
  document.getElementById("liveSub").textContent = lines.slice(1).join("  |  ") || "no secondary activity";

  const hw = s.hw || {};
  const batt = hw.battery ? (hw.battery.percent + "%" + (hw.battery.charging ? " chg" : "")) : "--";
  const cpu = hw.cpu ? (hw.cpu.percent + "% cpu") : "--";
  const ram = hw.ram ? (hw.ram.used_gb + "/" + hw.ram.total_gb + "g ram") : "--";
  const ping = hw.network ? (hw.network.ping + "ms") : "--";
  document.getElementById("hwRow").textContent = `bat ${batt}  ·  ${cpu}  ·  ${ram}  ·  ${ping}`;

  const cfg = s.config || {};
  const grid = document.getElementById("togglesGrid");
  grid.innerHTML = "";
  for (const [k, label] of TOGGLE_LABELS) {
    const on = Boolean(k === "hide_window_titles" ? cfg[k] === true : cfg[k] !== false);
    const btn = document.createElement("div");
    btn.className = "toggle-item";
    btn.onclick = async () => { await post("/api/toggle", { key: k, value: !on }); load(); };
    btn.innerHTML = `<span class="toggle-label">${label}</span><span class="pill mono ${on ? "on" : ""}">${on ? "ON" : "OFF"}</span>`;
    grid.appendChild(btn);
  }

  const apps = s.apps || [];
  const allowed = new Set(cfg.allowed_apps || []);
  const kinds = cfg.app_kinds || {};
  const customTexts = cfg.app_custom_text || {};
  document.getElementById("appsCount").textContent = allowed.size + " allowed";

  const editingAppText = document.activeElement && (document.activeElement.dataset.appText || document.activeElement.id === "globalTextInput");
  const sig = JSON.stringify([apps, Array.from(allowed).sort(), kinds, customTexts]);
  if (!editingAppText && sig !== lastAppsSig) {
    lastAppsSig = sig;
    const list = document.getElementById("appsList");
    list.innerHTML = "";
    for (const exe of apps) {
      const isOn = allowed.has(exe);
      const kind = kinds[exe] || "auto";
      const cText = customTexts[exe] || "";
      const row = document.createElement("div");
      row.className = "app-row";
      const left = document.createElement("div");
      left.className = "app-left";
      left.style.flex = "1";
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = isOn;
      cb.style.flex = "none";
      cb.onchange = async () => { await post("/api/app/toggle", { exe, enabled: cb.checked }); load(); };

      const ico = document.createElement("img");
      ico.src = "/api/icon?exe=" + encodeURIComponent(exe);
      ico.style.width = "16px";
      ico.style.height = "16px";
      ico.style.objectFit = "contain";
      ico.style.flexShrink = "0";
      ico.onerror = () => { ico.style.display = "none"; };

      const nm = document.createElement("span");
      nm.className = "app-name";
      nm.textContent = cleanAppLabel(exe);
      nm.style.minWidth = "78px";

      const txt = document.createElement("input");
      txt.value = cText;
      txt.placeholder = "custom text...";
      txt.dataset.appText = exe;
      txt.style.fontSize = "11px";
      txt.style.padding = "3px 6px";
      txt.style.maxWidth = "135px";
      txt.onchange = async () => { await post("/api/app/text", { exe, text: txt.value }); toast("saved text"); };
      txt.onkeydown = (e) => { if (e.key === "Enter") txt.blur(); };

      left.appendChild(cb);
      left.appendChild(ico);
      left.appendChild(nm);
      left.appendChild(txt);

      const kBtn = document.createElement("button");
      kBtn.className = "mono";
      kBtn.textContent = kind;
      kBtn.onclick = async () => { await post("/api/app/kind", { exe }); load(); };
      row.appendChild(left);
      row.appendChild(kBtn);
      list.appendChild(row);
    }
  }

  if (!lastConnInit) {
    document.getElementById("hubUrlInput").value = cfg.hub_url || "";
    document.getElementById("tokenInput").value = cfg.token || "";
    document.getElementById("globalTextInput").value = cfg.global_custom_text || "";
    lastConnInit = true;
  }
}

async function load() {
  try {
    const res = await fetch("/api/snapshot", { cache: "no-store" });
    if (res.ok) render(await res.json());
  } catch {}
}

async function addApp() {
  const inp = document.getElementById("newAppInput");
  const exe = inp.value.trim();
  if (!exe) return;
  await post("/api/app/add", { exe });
  inp.value = "";
  load();
}

async function saveGlobalText() {
  const text = document.getElementById("globalTextInput").value.trim();
  await post("/api/global_text", { text });
  toast("saved global custom text");
  load();
}

async function setPreset(val) {
  document.getElementById("globalTextInput").value = val;
  await post("/api/global_text", { text: val });
  toast(val ? ("preset: " + val) : "cleared custom text");
  load();
}

async function claimPair() {
  const code = document.getElementById("pairCodeInput").value.trim();
  const r = await post("/api/pair", { code });
  if (r.ok) {
    document.getElementById("pairCodeInput").value = "";
    lastConnInit = false;
    toast("paired with hub");
    load();
  } else {
    toast(r.error || "pair failed");
  }
}

async function saveConn() {
  await post("/api/conn", {
    hubUrl: document.getElementById("hubUrlInput").value.trim(),
    token: document.getElementById("tokenInput").value.trim()
  });
  toast("saved connection");
  load();
}

async function toggleSnooze() {
  await post("/api/snooze", {});
  load();
}

async function checkUpdates() {
  toast("checking updates...");
  const r = await post("/api/updates", {});
  if (r.error) return toast("update error: " + r.error);
  if (!r.update) return toast("up to date (v" + r.version + ")");
  if (confirm("Update v" + r.version + " is available. Download and install now?")) {
    toast("downloading update...");
    const inst = await post("/api/install_update", { url: r.url });
    if (inst && !inst.ok) toast(inst.error || "install failed");
  }
}

const DC_FLAGS = [
  ["hide_discord", "Hide Discord"],
  ["discord_minimal_mode", "Minimal Mode"],
  ["discord_late_night", "Late Night (12-5am)"],
  ["discord_weekend", "Weekend Mode"],
  ["discord_smart_verbs", "Smart Verbs"],
  ["discord_high_ping", "High Ping (10+)"],
  ["discord_return_flash", "Return Flash"],
  ["discord_post_coding_break", "Post-Code Break"],
  ["discord_obs_safe_mode", "OBS Safe Mode"],
  ["discord_typing_flip", "Typing Flip"],
  ["discord_hotkey_enabled", "Hotkey Ctrl+Shift+D"],
  ["discord_fullscreen_privacy", "Fullscreen Privacy"],
  ["discord_rotate_enabled", "Rotate Subtitles"],
];
const DC_LINE_FIELDS = [
  ["scrolling_detail", "Home Line 1"], ["scrolling_state", "Home Line 2"],
  ["afk_detail", "AFK Line 1"], ["afk_state", "AFK Line 2"],
  ["late_night_detail", "Late Night 1"], ["late_night_state", "Late Night 2"],
  ["weekend_detail", "Weekend 1"], ["weekend_state", "Weekend 2"],
  ["vc_detail", "In VC"], ["vc_music_detail", "VC + Music"],
  ["post_coding_detail", "Post-Code 1"], ["post_coding_state", "Post-Code 2"],
  ["group_dm_detail", "Group DM 1"], ["group_dm_afk_detail", "Group AFK"],
  ["group_dm_state", "Group DM 2"], ["masked_dm_detail", "Masked DM 1"],
  ["masked_dm_state", "Masked DM 2"], ["lurking_prefix", "Channel Prefix"],
  ["typing_prefix", "Typing Prefix"], ["afking_prefix", "AFK Prefix"],
  ["dm_prefix", "DM Prefix"], ["late_lurking_prefix", "3am Prefix"],
  ["return_flash_prefix", "Return Prefix"],
];
let dcDraft = null;
let dcDirty = false;
let dcLastCfgSig = "";

function switchTab(t) {
  const isDc = t === "discord";
  document.getElementById("generalPane").style.display = isDc ? "none" : "block";
  document.getElementById("discordPane").style.display = isDc ? "block" : "none";
  document.getElementById("tabGenBtn").className = "tab-btn mono" + (isDc ? "" : " active");
  document.getElementById("tabDcBtn").className = "tab-btn mono" + (isDc ? " active-dc" : "");
}

function markDcDirty() {
  dcDirty = true;
  document.getElementById("dcDirtyTag").textContent = "* unsaved changes";
}

function syncDiscordForm(s) {
  const cfg = s.config || {};
  const sig = JSON.stringify({
    priv: cfg.dm_privacy_mode, mask: cfg.mask_dms, hide: cfg.hide_discord, min: cfg.discord_minimal_mode,
    users: cfg.private_dm_users, aliases: cfg.private_dm_aliases, nicks: cfg.discord_server_nicknames,
    moods: cfg.discord_server_moods, links: cfg.discord_server_links, blkS: cfg.blocked_discord_servers,
    blkC: cfg.blocked_discord_channels, red: cfg.discord_keyword_redact, rot: cfg.discord_rotating_subtitles,
    lines: cfg.discord_custom_lines, clk: cfg.discord_session_clock_mode, sticky: cfg.discord_sticky_note,
    afk: cfg.discord_afk_sec, hold: cfg.discord_minimized_hold_sec, rm: cfg.discord_rotate_mins,
    am: [cfg.dm_auto_mask_enabled, cfg.dm_auto_mask_start, cfg.dm_auto_mask_end],
    flags: DC_FLAGS.map(([k]) => Boolean(cfg[k]))
  });

  const badge = document.getElementById("dcModeBadge");
  const pBadge = document.getElementById("dcPreviewMode");
  const modeLabel = cfg.hide_discord ? "HIDDEN" : (cfg.dm_privacy_mode === "all" || cfg.mask_dms ? "MASKED" : "LIVE");
  const modeCls = cfg.hide_discord ? "badge hidden" : (modeLabel === "MASKED" ? "badge masked" : "badge live");
  badge.textContent = modeLabel; badge.className = modeCls;
  pBadge.textContent = modeLabel; pBadge.className = modeCls;

  if (s.workspaceApp === "Discord") {
    document.getElementById("dcPrev1").textContent = s.workspaceDetail || "on discord";
    document.getElementById("dcPrev2").textContent = s.workspace || "online";
  } else {
    const cl = cfg.discord_custom_lines || {};
    document.getElementById("dcPrev1").textContent = cl.scrolling_detail || "on discord";
    document.getElementById("dcPrev2").textContent = cl.scrolling_state || "online";
  }

  renderDcHistory(s.discordHistory || []);
  if (dcDirty || sig === dcLastCfgSig) return;
  dcLastCfgSig = sig;
  dcDraft = JSON.parse(JSON.stringify(cfg));
  renderDcDraft();
}

function renderDcDraft() {
  if (!dcDraft) return;
  const c = dcDraft;
  const pm = String(c.dm_privacy_mode || (c.mask_dms ? "all" : "off")).toLowerCase();
  document.getElementById("privOff").className = "seg-btn mono" + (pm === "off" ? " on" : "");
  document.getElementById("privList").className = "seg-btn mono" + (pm === "list" ? " on" : "");
  document.getElementById("privAll").className = "seg-btn mono" + (pm === "all" ? " on" : "");

  const cm = String(c.discord_session_clock_mode || "channel");
  document.getElementById("clkChannel").className = "seg-btn mono" + (cm === "channel" ? " on" : "");
  document.getElementById("clkSession").className = "seg-btn mono" + (cm === "session" ? " on" : "");

  document.getElementById("dcAutoMaskChk").checked = Boolean(c.dm_auto_mask_enabled);
  document.getElementById("dcAutoStart").value = c.dm_auto_mask_start ?? 23;
  document.getElementById("dcAutoEnd").value = c.dm_auto_mask_end ?? 7;
  document.getElementById("dcAfkSec").value = c.discord_afk_sec ?? 45;
  document.getElementById("dcHoldSec").value = c.discord_minimized_hold_sec ?? 180;
  document.getElementById("dcRotMin").value = c.discord_rotate_mins ?? 5;
  document.getElementById("dcStickyInp").value = c.discord_sticky_note || "";

  const tg = document.getElementById("dcTogglesGrid");
  tg.innerHTML = "";
  for (const [k, lbl] of DC_FLAGS) {
    const on = Boolean(c[k]);
    const el = document.createElement("div");
    el.className = "toggle-item";
    el.onclick = () => { c[k] = !on; markDcDirty(); renderDcDraft(); };
    el.innerHTML = `<span class="toggle-label">${lbl}</span><span class="pill mono ${on ? "on" : ""}">${on ? "ON" : "OFF"}</span>`;
    tg.appendChild(el);
  }

  const lg = document.getElementById("dcLinesGrid");
  lg.innerHTML = "";
  const cl = Object.assign({}, c.discord_custom_lines || {});
  for (const [k, lbl] of DC_LINE_FIELDS) {
    const f = document.createElement("div");
    f.className = "field";
    const lab = document.createElement("label");
    lab.textContent = lbl;
    const inp = document.createElement("input");
    inp.className = "mono";
    inp.value = cl[k] || "";
    inp.oninput = () => { c.discord_custom_lines = c.discord_custom_lines || {}; c.discord_custom_lines[k] = inp.value; markDcDirty(); };
    f.appendChild(lab); f.appendChild(inp);
    lg.appendChild(f);
  }

  drawChips("privUsersChips", "private_dm_users");
  drawChips("rotSubsChips", "discord_rotating_subtitles");
  drawChips("blkSrvChips", "blocked_discord_servers");
  drawChips("blkChChips", "blocked_discord_channels");
  drawChips("redactChips", "discord_keyword_redact");
  drawKv("dmAliasesList", "private_dm_aliases");
  drawKv("srvNicksList", "discord_server_nicknames");
  drawKv("srvMoodsList", "discord_server_moods");
  drawKv("srvLinksList", "discord_server_links");
}

function drawChips(elId, key) {
  const el = document.getElementById(elId);
  el.innerHTML = "";
  const arr = Array.isArray(dcDraft[key]) ? dcDraft[key] : [];
  for (let i = 0; i < arr.length; i++) {
    const chip = document.createElement("span");
    chip.className = "chip mono";
    chip.innerHTML = `<span>${arr[i]}</span><button onclick="remChip('${key}',${i})">&times;</button>`;
    el.appendChild(chip);
  }
}

function addChip(key, inpId) {
  const inp = document.getElementById(inpId);
  const v = inp.value.trim();
  if (!v || !dcDraft) return;
  dcDraft[key] = Array.isArray(dcDraft[key]) ? dcDraft[key] : [];
  if (!dcDraft[key].includes(v)) dcDraft[key].push(v);
  inp.value = "";
  markDcDirty();
  renderDcDraft();
}

function remChip(key, idx) {
  if (!dcDraft || !Array.isArray(dcDraft[key])) return;
  dcDraft[key].splice(idx, 1);
  markDcDirty();
  renderDcDraft();
}

function drawKv(elId, key) {
  const el = document.getElementById(elId);
  el.innerHTML = "";
  const obj = dcDraft[key] || {};
  for (const k of Object.keys(obj)) {
    const row = document.createElement("div");
    row.className = "kv-row mono";
    row.innerHTML = `<span>${k} &rarr; ${obj[k]}</span>`;
    const btn = document.createElement("button");
    btn.textContent = "remove";
    btn.onclick = () => { delete dcDraft[key][k]; markDcDirty(); renderDcDraft(); };
    row.appendChild(btn);
    el.appendChild(row);
  }
}

function addKv(key, kId, vId) {
  const ki = document.getElementById(kId), vi = document.getElementById(vId);
  const k = ki.value.trim(), v = vi.value.trim();
  if (!k || !v || !dcDraft) return;
  dcDraft[key] = dcDraft[key] || {};
  dcDraft[key][k] = v;
  ki.value = ""; vi.value = "";
  markDcDirty();
  renderDcDraft();
}

function setPrivMode(m) {
  if (!dcDraft) return;
  dcDraft.dm_privacy_mode = m;
  dcDraft.mask_dms = m === "all";
  markDcDirty();
  renderDcDraft();
}

function setClockMode(m) {
  if (!dcDraft) return;
  dcDraft.discord_session_clock_mode = m;
  markDcDirty();
  renderDcDraft();
}

function renderDcHistory(hist) {
  const el = document.getElementById("dcHistList");
  el.innerHTML = "";
  if (!hist.length) {
    el.innerHTML = `<div class="sub mono">no recent discord history yet</div>`;
    return;
  }
  for (const h of hist.slice(0, 8)) {
    const row = document.createElement("div");
    row.className = "kv-row mono";
    row.innerHTML = `<span>[${h.kind}] ${h.label}</span>`;
    const acts = document.createElement("div");
    acts.style.display = "flex"; acts.style.gap = "4px";
    const hBtn = document.createElement("button");
    hBtn.textContent = "hide";
    hBtn.onclick = () => {
      if (!dcDraft) return;
      if (h.kind === "server") { dcDraft.blocked_discord_servers = dcDraft.blocked_discord_servers || []; if (!dcDraft.blocked_discord_servers.includes(h.label)) dcDraft.blocked_discord_servers.push(h.label); }
      else if (h.kind === "channel") { dcDraft.blocked_discord_channels = dcDraft.blocked_discord_channels || []; if (!dcDraft.blocked_discord_channels.includes(h.label)) dcDraft.blocked_discord_channels.push(h.label); }
      else { dcDraft.private_dm_users = dcDraft.private_dm_users || []; const u = h.label.replace(/^@/, ""); if (!dcDraft.private_dm_users.includes(u)) dcDraft.private_dm_users.push(u); dcDraft.dm_privacy_mode = "list"; }
      markDcDirty(); renderDcDraft();
    };
    acts.appendChild(hBtn);
    if (h.kind === "server") {
      const nBtn = document.createElement("button");
      nBtn.textContent = "nick";
      nBtn.onclick = () => {
        const nick = prompt("Nickname for " + h.label + ":");
        if (nick && dcDraft) { dcDraft.discord_server_nicknames = dcDraft.discord_server_nicknames || {}; dcDraft.discord_server_nicknames[h.label.toLowerCase()] = nick.trim(); markDcDirty(); renderDcDraft(); }
      };
      acts.appendChild(nBtn);
    }
    row.appendChild(acts);
    el.appendChild(row);
  }
}

async function saveDiscordAll() {
  if (!dcDraft) return;
  dcDraft.dm_auto_mask_enabled = document.getElementById("dcAutoMaskChk").checked;
  dcDraft.dm_auto_mask_start = Number(document.getElementById("dcAutoStart").value || 23);
  dcDraft.dm_auto_mask_end = Number(document.getElementById("dcAutoEnd").value || 7);
  dcDraft.discord_afk_sec = Number(document.getElementById("dcAfkSec").value || 45);
  dcDraft.discord_minimized_hold_sec = Number(document.getElementById("dcHoldSec").value || 180);
  dcDraft.discord_rotate_mins = Number(document.getElementById("dcRotMin").value || 5);
  dcDraft.discord_sticky_note = document.getElementById("dcStickyInp").value.trim();
  await post("/api/discord/save", dcDraft);
  dcDirty = false;
  dcLastCfgSig = "";
  document.getElementById("dcDirtyTag").textContent = "";
  toast("saved discord settings");
  load();
}

async function applyDcPreset(name) {
  await post("/api/discord/preset", { name });
  dcDirty = false; dcLastCfgSig = "";
  document.getElementById("dcDirtyTag").textContent = "";
  toast("applied preset: " + name);
  load();
}

async function resetDcDefaults() {
  await post("/api/discord/reset", {});
  dcDirty = false; dcLastCfgSig = "";
  document.getElementById("dcDirtyTag").textContent = "";
  toast("reset discord defaults");
  load();
}

function exportDcJson() {
  if (!dcDraft) return;
  const blob = new Blob([JSON.stringify(dcDraft, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "discord_presence_profile.json";
  a.click();
}

function importDcJson() {
  const inp = document.createElement("input");
  inp.type = "file"; inp.accept = ".json";
  inp.onchange = async () => {
    const f = inp.files && inp.files[0];
    if (!f) return;
    try {
      const obj = JSON.parse(await f.text());
      await post("/api/discord/save", obj);
      dcDirty = false; dcLastCfgSig = "";
      toast("imported profile");
      load();
    } catch { toast("invalid json"); }
  };
  inp.click();
}

document.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
    if (document.getElementById("discordPane").style.display !== "none") {
      e.preventDefault();
      saveDiscordAll();
    }
  }
});

const _origRender = render;
render = function(s) {
  _origRender(s);
  syncDiscordForm(s);
};

load();
setInterval(load, 2000);
</script>
</body>
</html>
"""


def get_exe_icon_png(state: DesktopAppState, exe_name: str):
    exe_low = re.sub(r"[^a-z0-9._-]", "", (exe_name or "").lower())
    if not exe_low:
        return None
    out_png = os.path.join(ICONS_DIR, f"{exe_low}.png")
    if os.path.exists(out_png) and os.path.getsize(out_png) > 0:
        try:
            with open(out_png, "rb") as f:
                return f.read()
        except Exception:
            pass
    exe_path = state.app_paths.get(exe_low)
    if not exe_path or not os.path.exists(exe_path):
        return None
    try:
        ps_cmd = (
            "Add-Type -AssemblyName System.Drawing; "
            f"$ico = [System.Drawing.Icon]::ExtractAssociatedIcon('{exe_path.replace(chr(39), chr(39)*2)}'); "
            f"if ($ico) {{ $ico.ToBitmap().Save('{out_png.replace(chr(39), chr(39)*2)}', [System.Drawing.Imaging.ImageFormat]::Png); $ico.Dispose() }}"
        )
        subprocess.run(
            ["powershell", "-NoProfile", "-WindowStyle", "Hidden", "-Command", ps_cmd],
            timeout=4,
            creationflags=0x08000000,
        )
        if os.path.exists(out_png) and os.path.getsize(out_png) > 0:
            with open(out_png, "rb") as f:
                return f.read()
    except Exception:
        pass
    return None


def start_ui_server(state: DesktopAppState, api: JsApi):
    class LocalUIHandler(BaseHTTPRequestHandler):
        def log_message(self, format, *args):
            return

        def _send_json(self, code, data):
            body = json.dumps(data).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)

        def _read_body(self):
            try:
                n = int(self.headers.get("Content-Length", "0"))
                if n <= 0:
                    return {}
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
            if self.path.startswith("/api/icon"):
                q = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
                exe = (q.get("exe") or [""])[0]
                png = get_exe_icon_png(state, exe)
                if png:
                    self.send_response(200)
                    self.send_header("Content-Type", "image/png")
                    self.send_header("Content-Length", str(len(png)))
                    self.send_header("Cache-Control", "max-age=3600")
                    self.end_headers()
                    self.wfile.write(png)
                else:
                    self.send_response(404)
                    self.end_headers()
                return
            if self.path.startswith("/api/snapshot"):
                snap = api.get_snapshot()
                with state.lock:
                    snap["workspaceApp"] = state.live_workspace_app
                    snap["workspaceDetail"] = state.live_workspace_detail
                self._send_json(200, snap)
                return
            if self.path == "/api/show":
                cb = getattr(state, "show_window_cb", None)
                if cb:
                    try:
                        cb()
                    except Exception:
                        pass
                self._send_json(200, {"ok": True})
                return
            self._send_json(404, {"error": "not found"})

        def do_POST(self):
            b = self._read_body()
            if self.path == "/api/toggle":
                self._send_json(200, api.set_toggle(b.get("key"), b.get("value")))
            elif self.path == "/api/app/toggle":
                self._send_json(200, api.toggle_allowed_app(b.get("exe"), b.get("enabled")))
            elif self.path == "/api/app/add":
                self._send_json(200, api.add_allowed_app(b.get("exe")))
            elif self.path == "/api/app/kind":
                self._send_json(200, api.cycle_app_kind(b.get("exe")))
            elif self.path == "/api/app/text":
                self._send_json(200, api.set_app_custom_text(b.get("exe"), b.get("text")))
            elif self.path == "/api/global_text":
                self._send_json(200, api.set_global_custom_text(b.get("text")))
            elif self.path == "/api/pair":
                self._send_json(200, api.pair_code(b.get("code")))
            elif self.path == "/api/conn":
                self._send_json(200, api.save_connection(b.get("hubUrl"), b.get("token")))
            elif self.path == "/api/snooze":
                self._send_json(200, api.toggle_snooze())
            elif self.path == "/api/updates":
                self._send_json(200, api.check_update())
            elif self.path == "/api/install_update":
                self._send_json(200, api.install_update(b.get("url")))
            elif self.path == "/api/discord/save":
                self._send_json(200, api.save_discord_config(b))
            elif self.path == "/api/discord/preset":
                self._send_json(200, api.apply_discord_preset(b.get("name")))
            elif self.path == "/api/discord/reset":
                self._send_json(200, api.reset_discord_defaults())
            else:
                self._send_json(404, {"error": "not found"})

    global UI_PORT, UI_URL
    ThreadingHTTPServer.allow_reuse_address = True
    server = None
    for port in range(UI_PORT, UI_PORT + 6):
        try:
            server = ThreadingHTTPServer(("127.0.0.1", port), LocalUIHandler)
            UI_PORT = port
            UI_URL = f"http://127.0.0.1:{port}"
            break
        except OSError as e:
            print(f"[ui] port {port} busy: {e}", flush=True)
    if server is None:
        return None
    try:
        with open(os.path.join(DATA_DIR, "ui_port.txt"), "w", encoding="utf-8") as f:
            f.write(str(UI_PORT))
    except Exception:
        pass
    t = threading.Thread(target=server.serve_forever, daemon=True)
    t.start()
    return server


def _get_live_ui_url():
    try:
        port_file = os.path.join(DATA_DIR, "ui_port.txt")
        if os.path.exists(port_file):
            with open(port_file, "r", encoding="utf-8") as f:
                port = int(f.read().strip())
                return f"http://127.0.0.1:{port}"
    except Exception:
        pass
    return UI_URL


def open_ui_window():
    url = _get_live_ui_url()
    try:
        req = urllib.request.Request(f"{url}/api/show", method="GET")
        with urllib.request.urlopen(req, timeout=2.0):
            return
    except Exception as e:
        print("[ui] failed to signal running window:", e, flush=True)


def run_webview_ui(state: DesktopAppState, api: JsApi, start_hidden: bool = False):
    try:
        import webview
    except Exception as e:
        print("[ui] pywebview unavailable, falling back to tkinter:", e, flush=True)
        return run_native_ui(state, api, start_hidden=start_hidden)

    win = webview.create_window(
        f"Carbon Presence v{APP_VERSION}",
        UI_URL,
        width=600,
        height=780,
        min_size=(500, 620),
        background_color="#09090b",
        hidden=start_hidden,
    )
    state.window = win

    def _on_closing():
        if state.stop_event.is_set():
            return True
        try:
            win.hide()
        except Exception:
            pass
        return False

    win.events.closing += _on_closing

    def _show_wv():
        def _do():
            try:
                win.show()
                win.restore()
            except Exception as ex:
                print("[ui] webview show error:", ex, flush=True)
        threading.Thread(target=_do, daemon=True).start()

    state.show_window_cb = _show_wv
    try:
        webview.start(gui="edgechromium")
    except Exception as e:
        print("[ui] webview start failed, falling back to tkinter:", e, flush=True)
        run_native_ui(state, api, start_hidden=start_hidden)


def run_native_ui(state: DesktopAppState, api: JsApi, start_hidden: bool = False):
    import tkinter as tk

    BG = "#09090b"
    CARD = "#111114"
    BORDER = "#27272a"
    FG = "#f4f4f5"
    MUTED = "#a1a1aa"
    GREEN = "#34d399"
    AMBER = "#fbbf24"
    ACCENT = "#18181b"

    root = tk.Tk()
    root.title("Carbon Presence")
    root.geometry("540x740")
    root.minsize(460, 580)
    root.configure(bg=BG)

    try:
        ico_path = os.path.join(DATA_DIR, "tray_icon.ico")
        if not os.path.exists(ico_path):
            create_tray_image().save(ico_path, format="ICO", sizes=[(64, 64), (32, 32), (16, 16)])
        root.iconbitmap(ico_path)
    except Exception:
        pass

    def hide_to_tray():
        root.withdraw()

    def show_window():
        try:
            root.deiconify()
            root.state("normal")
            root.lift()
            root.attributes("-topmost", True)
            root.after(120, lambda: root.attributes("-topmost", False))
            root.focus_force()
            refresh_ui()
        except Exception as e:
            print("[ui] show_window error:", e, flush=True)

    state._show_requested = False
    state.show_window_cb = lambda: setattr(state, "_show_requested", True)
    root.protocol("WM_DELETE_WINDOW", hide_to_tray)

    # Main scrollable container
    outer = tk.Canvas(root, bg=BG, highlightthickness=0)
    vscroll = tk.Scrollbar(root, orient="vertical", command=outer.yview)
    outer.configure(yscrollcommand=vscroll.set)
    vscroll.pack(side="right", fill="y")
    outer.pack(side="left", fill="both", expand=True)

    body = tk.Frame(outer, bg=BG, padx=16, pady=14)
    win_id = outer.create_window((0, 0), window=body, anchor="nw")

    def _on_frame_configure(_event=None):
        outer.configure(scrollregion=outer.bbox("all"))

    def _on_canvas_configure(event):
        outer.itemconfigure(win_id, width=event.width)

    body.bind("<Configure>", _on_frame_configure)
    outer.bind("<Configure>", _on_canvas_configure)
    outer.bind_all("<MouseWheel>", lambda e: outer.yview_scroll(int(-1 * (e.delta / 120)), "units"))

    # Header
    hdr = tk.Frame(body, bg=BG)
    hdr.pack(fill="x", pady=(0, 8))
    left_hdr = tk.Frame(hdr, bg=BG)
    left_hdr.pack(side="left", fill="x", expand=True)
    tk.Label(left_hdr, text=f"Carbon Presence  v{APP_VERSION}", bg=BG, fg=FG, font=("Segoe UI", 13, "bold"), anchor="w").pack(anchor="w")
    status_var = tk.StringVar(value="starting...")
    status_lbl = tk.Label(left_hdr, textvariable=status_var, bg=BG, fg=GREEN, font=("Consolas", 9), anchor="w")
    status_lbl.pack(anchor="w")

    snooze_btn = tk.Button(
        hdr, text="Pause 30m", bg=ACCENT, fg=FG, activebackground="#27272a", activeforeground=FG,
        relief="flat", bd=0, padx=10, pady=5, font=("Consolas", 9), cursor="hand2",
        command=lambda: (api.toggle_snooze(), refresh_ui()),
    )
    snooze_btn.pack(side="right", padx=(6, 0))

    # Tab Bar (General | Discord)
    tab_bar = tk.Frame(body, bg=BG)
    tab_bar.pack(fill="x", pady=(0, 10))
    general_tab = tk.Frame(body, bg=BG)
    discord_tab = tk.Frame(body, bg=BG)
    general_tab.pack(fill="x")

    def make_card(title_text: str, parent=None):
        host = parent if parent is not None else general_tab
        wrap = tk.Frame(host, bg=CARD, highlightbackground=BORDER, highlightthickness=1, padx=12, pady=10)
        wrap.pack(fill="x", pady=(0, 10))
        if title_text:
            tk.Label(wrap, text=title_text, bg=CARD, fg=MUTED, font=("Consolas", 9, "bold"), anchor="w").pack(fill="x", pady=(0, 6))
        return wrap

    active_tab = ["general"]

    def switch_tab(name):
        active_tab[0] = name
        if name == "discord":
            general_tab.pack_forget()
            discord_tab.pack(fill="x")
            btn_gen.configure(bg=ACCENT, fg=MUTED)
            btn_dc.configure(bg="#5865F2", fg="#ffffff")
        else:
            discord_tab.pack_forget()
            general_tab.pack(fill="x")
            btn_gen.configure(bg="#f4f4f5", fg="#09090b")
            btn_dc.configure(bg=ACCENT, fg=MUTED)
        outer.yview_moveto(0)

    btn_gen = tk.Button(
        tab_bar, text="General", bg="#f4f4f5", fg="#09090b", relief="flat", padx=12, pady=5,
        font=("Consolas", 9, "bold"), cursor="hand2", command=lambda: switch_tab("general"),
    )
    btn_gen.pack(side="left", padx=(0, 6))
    btn_dc = tk.Button(
        tab_bar, text="Discord", bg=ACCENT, fg=MUTED, relief="flat", padx=12, pady=5,
        font=("Consolas", 9, "bold"), cursor="hand2", command=lambda: switch_tab("discord"),
    )
    btn_dc.pack(side="left")

    # Live Activity & System Card
    live_card = make_card("LIVE PRESENCE")
    live_main_var = tk.StringVar(value="idle")
    live_sub_var = tk.StringVar(value="cpu — · ram — · battery —")
    tk.Label(live_card, textvariable=live_main_var, bg=CARD, fg=FG, font=("Segoe UI", 11, "bold"), anchor="w", wraplength=470, justify="left").pack(fill="x")
    tk.Label(live_card, textvariable=live_sub_var, bg=CARD, fg=MUTED, font=("Consolas", 9), anchor="w").pack(fill="x", pady=(4, 0))

    # Toggles Card
    tog_card = make_card("FEATURES")
    tog_grid = tk.Frame(tog_card, bg=CARD)
    tog_grid.pack(fill="x")
    toggle_defs = [
        ("sync_enabled", "Sync Enabled"),
        ("share_music", "Share Music"),
        ("share_watching", "Share Watching"),
        ("auto_game_exe", "Auto Game (.exe)"),
        ("workspace_detector", "Workspace Detector"),
        ("afk_idle", "AFK Idle (>5m)"),
        ("skip_shorts", "Skip YT Shorts"),
        ("mask_dms", "Mask Discord DMs"),
        ("hide_discord", "Hide Discord"),
        ("start_with_windows", "Start With Windows"),
    ]
    toggle_vars = {}
    for idx, (k, label) in enumerate(toggle_defs):
        var = tk.BooleanVar(value=bool(state.cfg.get(k, True)))
        toggle_vars[k] = var
        cb = tk.Checkbutton(
            tog_grid, text=label, variable=var, bg=CARD, fg=FG, selectcolor=BG,
            activebackground=CARD, activeforeground=FG, font=("Segoe UI", 9), anchor="w",
            command=lambda key=k, v=var: (api.set_toggle(key, v.get()), refresh_ui()),
        )
        cb.grid(row=idx // 2, column=idx % 2, sticky="w", padx=(0, 14), pady=2)

    # Allowed Apps Card
    apps_card = make_card("ALLOWED APPS")
    add_row = tk.Frame(apps_card, bg=CARD)
    add_row.pack(fill="x", pady=(0, 6))
    add_entry = tk.Entry(add_row, bg=BG, fg=FG, insertbackground=FG, relief="flat", highlightbackground=BORDER, highlightthickness=1, font=("Consolas", 9))
    add_entry.pack(side="left", fill="x", expand=True, ipady=4, padx=(0, 6))

    def _add_app():
        val = add_entry.get().strip()
        if val:
            api.add_allowed_app(val)
            add_entry.delete(0, tk.END)
            rebuild_apps_list()

    tk.Button(
        add_row, text="Add .exe", bg=ACCENT, fg=FG, activebackground="#27272a", activeforeground=FG,
        relief="flat", padx=10, pady=4, font=("Consolas", 9), cursor="hand2", command=_add_app,
    ).pack(side="right")

    apps_list_frame = tk.Frame(apps_card, bg=CARD)
    apps_list_frame.pack(fill="x")
    last_apps_sig = [None]

    def rebuild_apps_list(force=False):
        snap = api.get_snapshot()
        cfg = snap["config"]
        allowed = set(cfg.get("allowed_apps", []))
        kinds = cfg.get("app_kinds", {})
        all_apps = sorted(set(snap.get("apps", [])) | allowed)
        sig = (tuple(all_apps), tuple(sorted(allowed)), tuple(sorted(kinds.items())))
        if not force and sig == last_apps_sig[0]:
            return
        last_apps_sig[0] = sig
        for child in apps_list_frame.winfo_children():
            child.destroy()
        for exe in all_apps[:40]:
            row = tk.Frame(apps_list_frame, bg=CARD)
            row.pack(fill="x", pady=1)
            v = tk.BooleanVar(value=exe in allowed)
            tk.Checkbutton(
                row, text=exe, variable=v, bg=CARD, fg=FG, selectcolor=BG,
                activebackground=CARD, activeforeground=FG, font=("Consolas", 9), anchor="w",
                command=lambda e_name=exe, var=v: api.toggle_allowed_app(e_name, var.get()),
            ).pack(side="left", fill="x", expand=True)
            k_lbl = kinds.get(exe, "auto")
            tk.Button(
                row, text=k_lbl, bg=ACCENT, fg=MUTED, activebackground="#27272a", activeforeground=FG,
                relief="flat", padx=8, pady=1, font=("Consolas", 8), cursor="hand2",
                command=lambda e_name=exe: (api.cycle_app_kind(e_name), rebuild_apps_list(True)),
            ).pack(side="right")

    # Pair & Connection Card
    conn_card = make_card("PAIR & CONNECTION")
    pair_row = tk.Frame(conn_card, bg=CARD)
    pair_row.pack(fill="x", pady=(0, 6))
    pair_entry = tk.Entry(pair_row, bg=BG, fg=FG, insertbackground=FG, relief="flat", highlightbackground=BORDER, highlightthickness=1, font=("Consolas", 10))
    pair_entry.pack(side="left", fill="x", expand=True, ipady=4, padx=(0, 6))
    pair_msg_var = tk.StringVar(value="")

    def _pair():
        res = api.pair_code(pair_entry.get())
        if res.get("ok"):
            pair_msg_var.set("paired!")
            pair_entry.delete(0, tk.END)
            refresh_ui()
        else:
            pair_msg_var.set(res.get("error", "pair failed"))

    tk.Button(
        pair_row, text="Pair 6-Digit Code", bg=FG, fg=BG, activebackground="#d4d4d8", activeforeground=BG,
        relief="flat", padx=10, pady=4, font=("Consolas", 9, "bold"), cursor="hand2", command=_pair,
    ).pack(side="right")
    tk.Label(conn_card, textvariable=pair_msg_var, bg=CARD, fg=AMBER, font=("Consolas", 8), anchor="w").pack(fill="x")

    tk.Label(conn_card, text="Hub URL", bg=CARD, fg=MUTED, font=("Consolas", 8), anchor="w").pack(fill="x", pady=(4, 1))
    url_entry = tk.Entry(conn_card, bg=BG, fg=FG, insertbackground=FG, relief="flat", highlightbackground=BORDER, highlightthickness=1, font=("Consolas", 9))
    url_entry.insert(0, state.cfg.get("hub_url", DEFAULT_HUB_URL))
    url_entry.pack(fill="x", ipady=4, pady=(0, 4))

    tk.Label(conn_card, text="Device Token", bg=CARD, fg=MUTED, font=("Consolas", 8), anchor="w").pack(fill="x", pady=(2, 1))
    tok_entry = tk.Entry(conn_card, bg=BG, fg=FG, insertbackground=FG, show="*", relief="flat", highlightbackground=BORDER, highlightthickness=1, font=("Consolas", 9))
    tok_entry.insert(0, state.cfg.get("token", ""))
    tok_entry.pack(fill="x", ipady=4, pady=(0, 6))

    tk.Button(
        conn_card, text="Save Connection", bg=ACCENT, fg=FG, activebackground="#27272a", activeforeground=FG,
        relief="flat", padx=10, pady=5, font=("Consolas", 9), cursor="hand2",
        command=lambda: (api.save_connection(url_entry.get(), tok_entry.get()), pair_msg_var.set("saved"), refresh_ui()),
    ).pack(anchor="e")

    # ── DISCORD TAB ──
    from tkinter import filedialog, messagebox

    dc_preview_card = make_card("DISCORD LIVE PREVIEW & PRESETS", parent=discord_tab)
    dc_prev_line1 = tk.StringVar(value="scrolling discord")
    dc_prev_line2 = tk.StringVar(value="procrastinating")
    dc_save_msg = tk.StringVar(value="")
    tk.Label(dc_preview_card, textvariable=dc_prev_line1, bg=CARD, fg=FG, font=("Segoe UI", 11, "bold"), anchor="w").pack(fill="x")
    tk.Label(dc_preview_card, textvariable=dc_prev_line2, bg=CARD, fg=MUTED, font=("Consolas", 9), anchor="w").pack(fill="x", pady=(2, 8))

    preset_row = tk.Frame(dc_preview_card, bg=CARD)
    preset_row.pack(fill="x")

    def _reload_dc_fields():
        c = api.get_snapshot().get("config") or {}
        dc_priv_mode_var.set(str(c.get("dm_privacy_mode") or "off"))
        dc_priv_users_entry.delete(0, tk.END)
        dc_priv_users_entry.insert(0, ", ".join(c.get("private_dm_users") or []))
        dc_aliases_entry.delete(0, tk.END)
        dc_aliases_entry.insert(0, ", ".join(f"{k}={v}" for k, v in (c.get("private_dm_aliases") or {}).items()))
        dc_auto_mask_var.set(bool(c.get("dm_auto_mask_enabled", False)))
        dc_auto_start_entry.delete(0, tk.END)
        dc_auto_start_entry.insert(0, str(c.get("dm_auto_mask_start", 23)))
        dc_auto_end_entry.delete(0, tk.END)
        dc_auto_end_entry.insert(0, str(c.get("dm_auto_mask_end", 7)))
        dc_sticky_entry.delete(0, tk.END)
        dc_sticky_entry.insert(0, str(c.get("discord_sticky_note") or ""))
        dc_nicks_entry.delete(0, tk.END)
        dc_nicks_entry.insert(0, ", ".join(f"{k}={v}" for k, v in (c.get("discord_server_nicknames") or {}).items()))
        dc_moods_entry.delete(0, tk.END)
        dc_moods_entry.insert(0, ", ".join(f"{k}={v}" for k, v in (c.get("discord_server_moods") or {}).items()))
        dc_links_entry.delete(0, tk.END)
        dc_links_entry.insert(0, ", ".join(f"{k}={v}" for k, v in (c.get("discord_server_links") or {}).items()))
        dc_blk_srv_entry.delete(0, tk.END)
        dc_blk_srv_entry.insert(0, ", ".join(c.get("blocked_discord_servers") or []))
        dc_blk_ch_entry.delete(0, tk.END)
        dc_blk_ch_entry.insert(0, ", ".join(c.get("blocked_discord_channels") or []))
        dc_redact_entry.delete(0, tk.END)
        dc_redact_entry.insert(0, ", ".join(c.get("discord_keyword_redact") or []))
        dc_rot_subs_entry.delete(0, tk.END)
        dc_rot_subs_entry.insert(0, ", ".join(c.get("discord_rotating_subtitles") or []))
        dc_rot_mins_entry.delete(0, tk.END)
        dc_rot_mins_entry.insert(0, str(c.get("discord_rotate_mins", 5)))
        dc_afk_entry.delete(0, tk.END)
        dc_afk_entry.insert(0, str(c.get("discord_afk_sec", 45)))
        dc_hold_entry.delete(0, tk.END)
        dc_hold_entry.insert(0, str(c.get("discord_minimized_hold_sec", 180)))
        dc_clock_mode_var.set(str(c.get("discord_session_clock_mode") or "channel"))
        for k, var in dc_flag_vars.items():
            var.set(bool(c.get(k, DEFAULT_CONFIG.get(k, True))))
        custom = dict(DEFAULT_DISCORD_LINES)
        if isinstance(c.get("discord_custom_lines"), dict):
            custom.update(c["discord_custom_lines"])
        for k, ent in dc_line_entries.items():
            ent.delete(0, tk.END)
            ent.insert(0, custom.get(k, ""))

    def _apply_preset(pname):
        api.apply_discord_preset(pname)
        _reload_dc_fields()
        dc_save_msg.set(f"preset '{pname}' applied")
        refresh_ui()

    def _reset_dc():
        api.reset_discord_defaults()
        _reload_dc_fields()
        dc_save_msg.set("reset to defaults")
        refresh_ui()

    for pname, plabel in [("locked_in", "Locked In"), ("ghosting", "Ghosting"), ("brainrot", "Brainrot"), ("chill", "Chill")]:
        tk.Button(
            preset_row, text=plabel, bg=ACCENT, fg=FG, relief="flat", padx=8, pady=4,
            font=("Consolas", 8), cursor="hand2", command=lambda p=pname: _apply_preset(p),
        ).pack(side="left", padx=(0, 4))
    tk.Button(
        preset_row, text="Reset", bg="#3f1d1d", fg="#fca5a5", relief="flat", padx=8, pady=4,
        font=("Consolas", 8), cursor="hand2", command=_reset_dc,
    ).pack(side="right")

    # DM Privacy & Private Users
    dc_priv_card = make_card("DM PRIVACY & PRIVATE USERS", parent=discord_tab)
    dc_priv_mode_var = tk.StringVar(value=str(state.cfg.get("dm_privacy_mode") or "off"))
    mode_row = tk.Frame(dc_priv_card, bg=CARD)
    mode_row.pack(fill="x", pady=(0, 6))
    for mval, mlbl in [("off", "Off (Show All)"), ("list", "Private List Only"), ("all", "Mask All DMs")]:
        tk.Radiobutton(
            mode_row, text=mlbl, variable=dc_priv_mode_var, value=mval, bg=CARD, fg=FG,
            selectcolor=BG, activebackground=CARD, activeforeground=FG, font=("Segoe UI", 9),
        ).pack(side="left", padx=(0, 10))

    tk.Label(dc_priv_card, text="Private DM Usernames (comma separated, e.g. priyanshu, alex)", bg=CARD, fg=MUTED, font=("Consolas", 8), anchor="w").pack(fill="x")
    dc_priv_users_entry = tk.Entry(dc_priv_card, bg=BG, fg=FG, insertbackground=FG, relief="flat", highlightbackground=BORDER, highlightthickness=1, font=("Consolas", 9))
    dc_priv_users_entry.pack(fill="x", ipady=4, pady=(2, 6))

    tk.Label(dc_priv_card, text="Per-User Custom Aliases (user=line, e.g. @priyanshu=cooking with bro)", bg=CARD, fg=MUTED, font=("Consolas", 8), anchor="w").pack(fill="x")
    dc_aliases_entry = tk.Entry(dc_priv_card, bg=BG, fg=FG, insertbackground=FG, relief="flat", highlightbackground=BORDER, highlightthickness=1, font=("Consolas", 9))
    dc_aliases_entry.pack(fill="x", ipady=4, pady=(2, 6))

    sched_row = tk.Frame(dc_priv_card, bg=CARD)
    sched_row.pack(fill="x")
    dc_auto_mask_var = tk.BooleanVar(value=bool(state.cfg.get("dm_auto_mask_enabled", False)))
    tk.Checkbutton(
        sched_row, text="Auto-mask IST hours", variable=dc_auto_mask_var, bg=CARD, fg=FG, selectcolor=BG,
        activebackground=CARD, activeforeground=FG, font=("Segoe UI", 9),
    ).pack(side="left")
    dc_auto_start_entry = tk.Entry(sched_row, width=4, bg=BG, fg=FG, insertbackground=FG, relief="flat", highlightbackground=BORDER, highlightthickness=1, font=("Consolas", 9))
    dc_auto_start_entry.pack(side="left", padx=(6, 2))
    tk.Label(sched_row, text="to", bg=CARD, fg=MUTED, font=("Consolas", 8)).pack(side="left")
    dc_auto_end_entry = tk.Entry(sched_row, width=4, bg=BG, fg=FG, insertbackground=FG, relief="flat", highlightbackground=BORDER, highlightthickness=1, font=("Consolas", 9))
    dc_auto_end_entry.pack(side="left", padx=(2, 0))

    # Behavior Toggles & Timing
    dc_beh_card = make_card("DISCORD BEHAVIOR & TIMING", parent=discord_tab)
    dc_beh_grid = tk.Frame(dc_beh_card, bg=CARD)
    dc_beh_grid.pack(fill="x", pady=(0, 6))
    dc_flag_defs = [
        ("hide_discord", "Hide Discord"),
        ("discord_late_night", "Late Night (12-5am)"),
        ("discord_weekend", "Weekend Flavor"),
        ("discord_smart_verbs", "Smart Channel Verbs"),
        ("discord_high_ping", "High-Ping Alert (10+)"),
        ("discord_return_flash", "Return Flash (10s)"),
        ("discord_post_coding_break", "Post-Coding Break"),
        ("discord_obs_safe_mode", "OBS Safe Mode"),
        ("discord_typing_flip", "Typing Flip"),
        ("discord_hotkey_enabled", "Hotkey Ctrl+Shift+D"),
        ("discord_fullscreen_privacy", "Fullscreen Privacy"),
        ("discord_rotate_enabled", "Rotate Subtitles"),
    ]
    dc_flag_vars = {}
    for idx, (fk, flbl) in enumerate(dc_flag_defs):
        fv = tk.BooleanVar(value=bool(state.cfg.get(fk, DEFAULT_CONFIG.get(fk, True))))
        dc_flag_vars[fk] = fv
        tk.Checkbutton(
            dc_beh_grid, text=flbl, variable=fv, bg=CARD, fg=FG, selectcolor=BG,
            activebackground=CARD, activeforeground=FG, font=("Segoe UI", 9), anchor="w",
        ).grid(row=idx // 2, column=idx % 2, sticky="w", padx=(0, 12), pady=1)

    dc_clock_mode_var = tk.StringVar(value=str(state.cfg.get("discord_session_clock_mode") or "channel"))
    clk_row = tk.Frame(dc_beh_card, bg=CARD)
    clk_row.pack(fill="x", pady=(2, 2))
    tk.Label(clk_row, text="00:00 Clock:", bg=CARD, fg=MUTED, font=("Consolas", 8)).pack(side="left", padx=(0, 6))
    for cmval, cmlbl in [("channel", "Per Channel/DM"), ("session", "Full Discord Session")]:
        tk.Radiobutton(
            clk_row, text=cmlbl, variable=dc_clock_mode_var, value=cmval, bg=CARD, fg=FG,
            selectcolor=BG, activebackground=CARD, activeforeground=FG, font=("Segoe UI", 8),
        ).pack(side="left", padx=(0, 8))

    trow = tk.Frame(dc_beh_card, bg=CARD)
    trow.pack(fill="x", pady=(2, 4))
    tk.Label(trow, text="AFK(s):", bg=CARD, fg=MUTED, font=("Consolas", 8)).pack(side="left")
    dc_afk_entry = tk.Entry(trow, width=5, bg=BG, fg=FG, insertbackground=FG, relief="flat", highlightbackground=BORDER, highlightthickness=1, font=("Consolas", 9))
    dc_afk_entry.pack(side="left", padx=(4, 10))
    tk.Label(trow, text="Hold(s):", bg=CARD, fg=MUTED, font=("Consolas", 8)).pack(side="left")
    dc_hold_entry = tk.Entry(trow, width=5, bg=BG, fg=FG, insertbackground=FG, relief="flat", highlightbackground=BORDER, highlightthickness=1, font=("Consolas", 9))
    dc_hold_entry.pack(side="left", padx=(4, 10))
    tk.Label(trow, text="Rotate(m):", bg=CARD, fg=MUTED, font=("Consolas", 8)).pack(side="left")
    dc_rot_mins_entry = tk.Entry(trow, width=4, bg=BG, fg=FG, insertbackground=FG, relief="flat", highlightbackground=BORDER, highlightthickness=1, font=("Consolas", 9))
    dc_rot_mins_entry.pack(side="left", padx=(4, 0))

    tk.Label(dc_beh_card, text="Sticky Note (appended to Line 2, optional)", bg=CARD, fg=MUTED, font=("Consolas", 8), anchor="w").pack(fill="x")
    dc_sticky_entry = tk.Entry(dc_beh_card, bg=BG, fg=FG, insertbackground=FG, relief="flat", highlightbackground=BORDER, highlightthickness=1, font=("Consolas", 9))
    dc_sticky_entry.pack(fill="x", ipady=4, pady=(2, 4))

    tk.Label(dc_beh_card, text="Rotating Subtitles (comma separated)", bg=CARD, fg=MUTED, font=("Consolas", 8), anchor="w").pack(fill="x")
    dc_rot_subs_entry = tk.Entry(dc_beh_card, bg=BG, fg=FG, insertbackground=FG, relief="flat", highlightbackground=BORDER, highlightthickness=1, font=("Consolas", 9))
    dc_rot_subs_entry.pack(fill="x", ipady=4, pady=(2, 0))

    # Servers, Channels, Redactor & Recent History
    dc_srv_card = make_card("SERVERS, CHANNELS & FILTERS", parent=discord_tab)
    for lbl_txt, attr_name in [
        ("Server Nicknames (real=nick, comma separated)", "nicks"),
        ("Server Mood Overrides (server=mood, comma separated)", "moods"),
        ("Server Invite Links (server=https://discord.gg/...)", "links"),
        ("Blocked Servers (comma separated)", "blk_srv"),
        ("Blocked Channels (comma separated)", "blk_ch"),
        ("Keyword Redactor (comma separated)", "redact"),
    ]:
        tk.Label(dc_srv_card, text=lbl_txt, bg=CARD, fg=MUTED, font=("Consolas", 8), anchor="w").pack(fill="x")
        ent = tk.Entry(dc_srv_card, bg=BG, fg=FG, insertbackground=FG, relief="flat", highlightbackground=BORDER, highlightthickness=1, font=("Consolas", 9))
        ent.pack(fill="x", ipady=3, pady=(1, 5))
        if attr_name == "nicks":
            dc_nicks_entry = ent
        elif attr_name == "moods":
            dc_moods_entry = ent
        elif attr_name == "links":
            dc_links_entry = ent
        elif attr_name == "blk_srv":
            dc_blk_srv_entry = ent
        elif attr_name == "blk_ch":
            dc_blk_ch_entry = ent
        else:
            dc_redact_entry = ent

    tk.Label(dc_srv_card, text="Recent History (click to hide)", bg=CARD, fg=MUTED, font=("Consolas", 8), anchor="w").pack(fill="x", pady=(2, 2))
    dc_hist_frame = tk.Frame(dc_srv_card, bg=CARD)
    dc_hist_frame.pack(fill="x")
    last_hist_sig = [None]

    def _quick_hide_hist(kind, label):
        c = api.get_snapshot().get("config") or {}
        if kind == "server":
            lst = list(c.get("blocked_discord_servers") or [])
            if label not in lst:
                lst.append(label)
            api.save_discord_config({"blocked_discord_servers": lst})
        elif kind == "channel":
            lst = list(c.get("blocked_discord_channels") or [])
            if label not in lst:
                lst.append(label)
            api.save_discord_config({"blocked_discord_channels": lst})
        elif kind == "dm":
            lst = list(c.get("private_dm_users") or [])
            clean_u = label.lstrip("@").strip()
            if clean_u not in lst:
                lst.append(clean_u)
            api.save_discord_config({"private_dm_users": lst, "dm_privacy_mode": "list"})
        _reload_dc_fields()
        dc_save_msg.set(f"hidden {label}")

    # Editable Status Lines
    dc_lines_card = make_card("EDITABLE STATUS MESSAGES", parent=discord_tab)
    dc_line_entries = {}
    line_labels = [
        ("scrolling_detail", "Home Line 1"), ("scrolling_state", "Home Line 2"),
        ("afk_detail", "AFK Line 1"), ("afk_state", "AFK Line 2"),
        ("late_night_detail", "Late Night 1"), ("late_night_state", "Late Night 2"),
        ("weekend_detail", "Weekend 1"), ("weekend_state", "Weekend 2"),
        ("vc_detail", "In VC"), ("vc_music_detail", "VC + Music"),
        ("post_coding_detail", "Post-Code 1"), ("post_coding_state", "Post-Code 2"),
        ("friends_detail", "Friends 1"), ("friends_state", "Friends 2"),
        ("requests_detail", "Requests 1"), ("requests_state", "Requests 2"),
        ("shop_detail", "Shop/Nitro 1"), ("shop_state", "Shop/Nitro 2"),
        ("discover_detail", "Discover 1"), ("discover_state", "Discover 2"),
        ("settings_detail", "Settings 1"), ("settings_state", "Settings 2"),
        ("group_dm_detail", "Group DM 1"), ("group_dm_afk_detail", "Group AFK"),
        ("group_dm_state", "Group DM 2"), ("masked_dm_detail", "Masked DM 1"),
        ("masked_dm_state", "Masked DM 2"), ("return_flash_prefix", "Return Prefix"),
        ("lurking_prefix", "Lurk Prefix"), ("afking_prefix", "AFK Prefix"),
        ("dm_prefix", "DM Prefix"), ("late_lurking_prefix", "3am Prefix"),
        ("typing_prefix", "Typing Prefix"),
    ]
    lines_grid = tk.Frame(dc_lines_card, bg=CARD)
    lines_grid.pack(fill="x")
    lines_grid.columnconfigure(1, weight=1)
    lines_grid.columnconfigure(3, weight=1)
    for idx, (lk, llbl) in enumerate(line_labels):
        r = idx // 2
        col_base = (idx % 2) * 2
        tk.Label(lines_grid, text=llbl, bg=CARD, fg=MUTED, font=("Consolas", 8), anchor="w").grid(row=r, column=col_base, sticky="w", padx=(0, 4), pady=2)
        e = tk.Entry(lines_grid, bg=BG, fg=FG, insertbackground=FG, relief="flat", highlightbackground=BORDER, highlightthickness=1, font=("Consolas", 8))
        e.grid(row=r, column=col_base + 1, sticky="ew", padx=(0, 8 if col_base == 0 else 0), pady=2, ipady=2)
        dc_line_entries[lk] = e

    def _parse_kv_str(raw):
        out = {}
        for part in str(raw or "").split(","):
            if "=" in part:
                k, v = part.split("=", 1)
                if k.strip() and v.strip():
                    out[k.strip()] = v.strip()
        return out

    def _parse_csv_list(raw):
        return [x.strip() for x in str(raw or "").split(",") if x.strip()]

    def _save_dc():
        patch = {
            "dm_privacy_mode": dc_priv_mode_var.get(),
            "private_dm_users": _parse_csv_list(dc_priv_users_entry.get()),
            "private_dm_aliases": _parse_kv_str(dc_aliases_entry.get()),
            "dm_auto_mask_enabled": bool(dc_auto_mask_var.get()),
            "dm_auto_mask_start": int(dc_auto_start_entry.get().strip() or 23),
            "dm_auto_mask_end": int(dc_auto_end_entry.get().strip() or 7),
            "discord_sticky_note": dc_sticky_entry.get().strip(),
            "discord_server_nicknames": _parse_kv_str(dc_nicks_entry.get()),
            "discord_server_moods": _parse_kv_str(dc_moods_entry.get()),
            "discord_server_links": _parse_kv_str(dc_links_entry.get()),
            "discord_session_clock_mode": dc_clock_mode_var.get(),
            "blocked_discord_servers": _parse_csv_list(dc_blk_srv_entry.get()),
            "blocked_discord_channels": _parse_csv_list(dc_blk_ch_entry.get()),
            "discord_keyword_redact": _parse_csv_list(dc_redact_entry.get()),
            "discord_rotating_subtitles": _parse_csv_list(dc_rot_subs_entry.get()),
            "discord_rotate_mins": max(1, int(dc_rot_mins_entry.get().strip() or 5)),
            "discord_afk_sec": max(5, int(dc_afk_entry.get().strip() or 45)),
            "discord_minimized_hold_sec": max(10, int(dc_hold_entry.get().strip() or 180)),
            "discord_custom_lines": {k: ent.get().strip() for k, ent in dc_line_entries.items()},
        }
        for fk, fv in dc_flag_vars.items():
            patch[fk] = bool(fv.get())
        api.save_discord_config(patch)
        dc_save_msg.set("saved discord settings")
        refresh_ui()

    def _export_dc():
        fp = filedialog.asksaveasfilename(defaultextension=".json", filetypes=[("JSON", "*.json")], initialfile="discord_presence_profile.json")
        if fp:
            c = api.get_snapshot().get("config") or {}
            keys = [k for k in c if "discord" in k or "dm_" in k or k in ("mask_dms", "hide_discord", "private_dm_users", "private_dm_aliases")]
            with open(fp, "w", encoding="utf-8") as f:
                json.dump({k: c[k] for k in keys}, f, indent=2)
            dc_save_msg.set("exported profile")

    def _import_dc():
        fp = filedialog.askopenfilename(filetypes=[("JSON", "*.json")])
        if fp:
            try:
                data = json.load(open(fp, "r", encoding="utf-8"))
                if isinstance(data, dict):
                    api.save_discord_config(data)
                    _reload_dc_fields()
                    dc_save_msg.set("imported profile")
                    refresh_ui()
            except Exception as ex:
                messagebox.showerror("Import Error", str(ex))

    dc_action_row = tk.Frame(discord_tab, bg=BG)
    dc_action_row.pack(fill="x", pady=(0, 12))
    tk.Button(
        dc_action_row, text="Save Discord Settings", bg="#5865F2", fg="#ffffff", relief="flat",
        padx=12, pady=6, font=("Consolas", 9, "bold"), cursor="hand2", command=_save_dc,
    ).pack(side="left")
    tk.Button(
        dc_action_row, text="Export", bg=ACCENT, fg=FG, relief="flat",
        padx=10, pady=6, font=("Consolas", 9), cursor="hand2", command=_export_dc,
    ).pack(side="left", padx=(6, 0))
    tk.Button(
        dc_action_row, text="Import", bg=ACCENT, fg=FG, relief="flat",
        padx=10, pady=6, font=("Consolas", 9), cursor="hand2", command=_import_dc,
    ).pack(side="left", padx=(6, 0))
    tk.Label(dc_action_row, textvariable=dc_save_msg, bg=BG, fg=GREEN, font=("Consolas", 8)).pack(side="right")

    _reload_dc_fields()

    def refresh_ui():
        if state.stop_event.is_set():
            return
        try:
            if root.state() == "withdrawn":
                return
        except Exception:
            return
        snap = api.get_snapshot()
        st = snap.get("status", "...")
        sync_at = snap.get("lastSyncAt", "")
        status_var.set(f"{st}" + (f" · synced {sync_at}" if sync_at else ""))
        status_lbl.configure(fg=GREEN if snap.get("lastOk") else AMBER)

        snooze_mins = snap.get("snoozeMinutes", 0)
        snooze_btn.configure(text=f"Snoozed ({snooze_mins}m)" if snooze_mins > 0 else "Pause 30m")

        parts = []
        m = snap.get("media")
        if m and m.get("title"):
            parts.append(f"{'paused' if m.get('isPaused') else m.get('kind', 'music')}: {m.get('title')}")
        if snap.get("game"):
            parts.append(f"playing: {snap.get('game')}")
        if snap.get("workspace"):
            parts.append(f"active: {snap.get('workspace')}")
        live_main_var.set("  |  ".join(parts) if parts else f"idle ({snap.get('idleState', 'active')})")

        hw = snap.get("hw") or {}
        cpu_p = (hw.get("cpu") or {}).get("percent", "—")
        ram_info = hw.get("ram") or {}
        batt_p = (hw.get("battery") or {}).get("percent", "—")
        ping_ms = (hw.get("network") or {}).get("ping", "—")
        live_sub_var.set(f"cpu {cpu_p}% · ram {ram_info.get('used_gb', '—')}/{ram_info.get('total_gb', '—')}G · batt {batt_p}% · ping {ping_ms}ms")

        cfg = snap.get("config") or {}
        for k, var in toggle_vars.items():
            val = bool(cfg.get(k, True))
            if var.get() != val:
                var.set(val)
        rebuild_apps_list()

        if snap.get("workspaceApp") == "Discord":
            dc_prev_line1.set(snap.get("workspaceDetail") or "scrolling discord")
            dc_prev_line2.set(snap.get("workspace") or "procrastinating")
        else:
            cl = (cfg.get("discord_custom_lines") or {})
            dc_prev_line1.set(cl.get("scrolling_detail") or DEFAULT_DISCORD_LINES["scrolling_detail"])
            dc_prev_line2.set(cl.get("scrolling_state") or DEFAULT_DISCORD_LINES["scrolling_state"])

        hist = snap.get("discordHistory") or []
        hsig = tuple((h.get("kind"), h.get("label")) for h in hist)
        if hsig != last_hist_sig[0]:
            last_hist_sig[0] = hsig
            for w in dc_hist_frame.winfo_children():
                w.destroy()
            if not hist:
                tk.Label(dc_hist_frame, text="no recent discord history yet", bg=CARD, fg=MUTED, font=("Consolas", 8)).pack(anchor="w")
            else:
                for item in hist[:6]:
                    k, lbl = item.get("kind"), item.get("label")
                    hr = tk.Frame(dc_hist_frame, bg=CARD)
                    hr.pack(fill="x", pady=1)
                    tk.Label(hr, text=f"[{k}] {lbl}", bg=CARD, fg=FG, font=("Consolas", 8), anchor="w").pack(side="left", fill="x", expand=True)
                    tk.Button(
                        hr, text="Hide", bg=ACCENT, fg=MUTED, relief="flat", padx=6, pady=1,
                        font=("Consolas", 7), cursor="hand2", command=lambda kk=k, ll=lbl: _quick_hide_hist(kk, ll),
                    ).pack(side="right")

    _tick_counter = [0]

    def _poll_tick():
        if state.stop_event.is_set():
            try:
                root.destroy()
            except Exception:
                pass
            return
        if getattr(state, "_show_requested", False):
            state._show_requested = False
            show_window()
        _tick_counter[0] += 1
        if _tick_counter[0] >= 6:
            _tick_counter[0] = 0
            refresh_ui()
        root.after(250, _poll_tick)

    if start_hidden:
        root.withdraw()
    else:
        refresh_ui()

    root.after(250, _poll_tick)
    root.mainloop()


_WAKE_EVENT = threading.Event()
_WIN_HOOK_STARTED = False


def start_win_event_hook():
    global _WIN_HOOK_STARTED
    if _WIN_HOOK_STARTED:
        return
    _WIN_HOOK_STARTED = True

    def _hook_thread():
        try:
            WINEVENTPROC = ctypes.WINFUNCTYPE(
                None,
                ctypes.wintypes.HANDLE,
                ctypes.wintypes.DWORD,
                ctypes.wintypes.HWND,
                ctypes.wintypes.LONG,
                ctypes.wintypes.LONG,
                ctypes.wintypes.DWORD,
                ctypes.wintypes.DWORD,
            )

            def _cb(hHook, event, hwnd, idObject, idChild, dwEventThread, dwmsEventTime):
                if idObject == 0 and hwnd:
                    _WAKE_EVENT.set()

            proc = WINEVENTPROC(_cb)
            h1 = user32.SetWinEventHook(0x0003, 0x0003, 0, proc, 0, 0, 0x0000)  # EVENT_SYSTEM_FOREGROUND
            h2 = user32.SetWinEventHook(0x800C, 0x800C, 0, proc, 0, 0, 0x0000)  # EVENT_OBJECT_NAMECHANGE
            msg = ctypes.wintypes.MSG()
            while user32.GetMessageW(ctypes.byref(msg), None, 0, 0) > 0:
                user32.TranslateMessage(ctypes.byref(msg))
                user32.DispatchMessageW(ctypes.byref(msg))
            if h1:
                user32.UnhookWinEvent(h1)
            if h2:
                user32.UnhookWinEvent(h2)
        except Exception:
            pass

    threading.Thread(target=_hook_thread, daemon=True).start()


class DiscordIpcClient:
    """Zero-dependency Windows named-pipe Discord Rich Presence client."""

    def __init__(self):
        self._pipe = None
        self._client_id = None
        self._last_payload = None
        self._session_start = None
        self._last_channel_key = None

    def _close(self):
        if self._pipe is not None:
            try:
                self._pipe.close()
            except Exception:
                pass
            self._pipe = None

    def _send(self, opcode: int, data: dict) -> bool:
        if self._pipe is None:
            return False
        raw = json.dumps(data).encode("utf-8")
        frame = struct.pack("<II", opcode, len(raw)) + raw
        self._pipe.write(frame)
        self._pipe.flush()
        return True

    def _recv(self):
        if self._pipe is None:
            return None
        hdr = self._pipe.read(8)
        if not hdr or len(hdr) < 8:
            return None
        op, ln = struct.unpack("<II", hdr)
        body = self._pipe.read(ln)
        return op, body.decode("utf-8", errors="replace")

    def _connect(self, client_id: str) -> bool:
        if self._pipe is not None and self._client_id == client_id:
            return True
        self._close()
        for i in range(10):
            pipe_path = rf"\\.\pipe\discord-ipc-{i}"
            try:
                self._pipe = open(pipe_path, "r+b", buffering=0)
                self._client_id = client_id
                self._send(0, {"v": 1, "client_id": client_id})
                self._recv()
                return True
            except Exception:
                self._close()
        return False

    def set_activity(self, client_id: str, details: str, state_text: str, channel_key: str = "", small_text: str = "windows · hyd"):
        if not client_id:
            return
        sig = (client_id, details, state_text, channel_key, small_text)
        if sig == self._last_payload:
            return
        if self._session_start is None or (channel_key and channel_key != self._last_channel_key):
            self._session_start = int(time.time())
            self._last_channel_key = channel_key
        try:
            if not self._connect(client_id):
                return
            payload = {
                "cmd": "SET_ACTIVITY",
                "args": {
                    "pid": os.getpid(),
                    "activity": {
                        "details": (details or "")[:128],
                        "state": (state_text or "")[:128],
                        "timestamps": {"start": self._session_start},
                        "assets": {
                            "large_image": "https://carbon.is-a.dev/images/discord-rpc.png?v=2",
                            "large_text": "carbon.is-a.dev",
                        },
                        "buttons": [
                            {"label": "carbon.is-a.dev", "url": "https://carbon.is-a.dev"},
                        ],
                    },
                },
                "nonce": str(int(time.time() * 1000)),
            }
            self._send(1, payload)
            self._recv()
            self._last_payload = sig
        except Exception:
            self._close()
            self._last_payload = None

    def clear(self):
        if self._last_payload is None:
            return
        self._session_start = None
        self._last_channel_key = None
        try:
            if self._pipe is not None:
                self._send(1, {"cmd": "SET_ACTIVITY", "args": {"pid": os.getpid()}, "nonce": str(int(time.time() * 1000))})
        except Exception:
            self._close()
        self._last_payload = None


def sync_worker(state: DesktopAppState):
    start_win_event_hook()
    discord_ipc = DiscordIpcClient()
    psutil.cpu_percent(interval=None)
    local_track = None
    pending_completed = None
    last_push = 0.0
    last_app_scan = 0.0
    last_sig = None
    fail_streak = 0
    next_retry_ts = 0.0

    while not state.stop_event.is_set():
        try:
            with state.lock:
                cfg = dict(state.cfg)

            if time.time() - last_app_scan >= 60.0:
                scanned = state.scan_running_apps()
                with state.lock:
                    state.cached_apps = scanned
                last_app_scan = time.time()

            if not cfg.get("sync_enabled", True):
                with state.lock:
                    state.status = "paused"
                time.sleep(2.0)
                continue

            snoozed = cfg.get("snooze_until", 0) > time.time()
            batt = psutil.sensors_battery()
            ram = psutil.virtual_memory()
            disk = psutil.disk_usage("C:")
            net0 = psutil.net_io_counters()
            cpu_pct = round(min(95.0, max(3.0, psutil.cpu_percent(interval=0.2))), 1)
            net1 = psutil.net_io_counters()

            hw = {
                "battery": {"percent": batt.percent if batt else 100, "charging": bool(batt.power_plugged) if batt else True},
                "ram": {"total_gb": round(ram.total / (1024 ** 3), 1), "used_gb": round(ram.used / (1024 ** 3), 1), "percent": ram.percent},
                "disk": {"total_gb": round(disk.total / (1024 ** 3)), "used_gb": round(disk.used / (1024 ** 3)), "percent": round(disk.percent)},
                "cpu": {"percent": cpu_pct, "temp": round(42.0 + cpu_pct * 0.12, 1)},
                "network": {"ping": get_ping(), "upload_mbps": round(((net1.bytes_sent - net0.bytes_sent) * 8) / 1e6, 2), "download_mbps": round(((net1.bytes_recv - net0.bytes_recv) * 8) / 1e6, 2)},
                "uptime_seconds": get_active_uptime_seconds(),
            }

            app_name, exe_path, proc_name = get_foreground_details()
            m = None if snoozed else get_windows_media(cfg)
            game, game_started_at = (None, None) if snoozed else detect_game_with_start(cfg, app_name, exe_path, proc_name)
            ws_label, ws_app, ws_detail, ws_kind, ws_lang, ws_branch = (None, None, None, None, None, None) if snoozed else extract_workspace_label(cfg, app_name, proc_name)
            discord_running = any(
                ("discord" in pname or "rustcord" in pname)
                for pname, _, _ in _get_cached_procs(10.0)
            )

            idle_sec = get_idle_seconds()
            screen_idle = is_workstation_locked() or idle_sec >= 180
            is_away = cfg.get("afk_idle", True) and not m and not game and screen_idle
            idle_state = "away" if is_away else "active"
            if is_away:
                ws_label = None
                ws_app = None
                ws_detail = None
                ws_kind = None
                ws_lang = None
                ws_branch = None
                app_name = None

            screen_stats = update_screen_time(
                cfg,
                None if screen_idle else app_name,
                None if screen_idle else game,
                paused=screen_idle,
            )
            if game and game_started_at:
                screen_stats["active_game_started_at"] = game_started_at

            now_ts = time.time()
            valid_m = bool(m and m.get("kind") == "music" and m.get("title") and not m.get("isAd"))
            cur_key = _norm_track_key(m.get("title"), m.get("artist")) if valid_m else ""
            is_act_play = bool(valid_m and m.get("isPlaying") and not m.get("isPaused"))

            if local_track and (not valid_m or local_track["key"] != cur_key):
                tail_ms = int(min(15000, max(0, (now_ts - local_track["last_tick"]) * 1000))) if local_track["is_playing"] else 0
                dur_ms = int(local_track["duration_ms"] or 180000)
                est_pos = min(dur_ms, local_track["max_pos_ms"] + tail_ms) if local_track.get("saw_playing") else 0
                total_active_ms = int(local_track["active_ms"] + tail_ms) if local_track.get("saw_playing") else 0
                req_ms = max(30000, min(int(dur_ms * 0.98), dur_ms - 2500))
                did_advance = (local_track["max_pos_ms"] - local_track.get("min_pos_ms", local_track["max_pos_ms"])) >= 500 or total_active_ms >= 1500
                if not local_track.get("scrobbled") and local_track.get("has_real_dur") and dur_ms > 30000 and local_track.get("saw_playing") and est_pos >= req_ms and did_advance and total_active_ms >= 1000:
                    q = _load_queue()
                    q.append({
                        "key": local_track["key"],
                        "title": local_track["title"],
                        "artist": local_track["artist"],
                        "durationMs": dur_ms,
                        "listenedMs": dur_ms,
                    })
                    _save_queue(q)
                local_track = None

            if valid_m and cur_key:
                pos_ms = int(m.get("positionMs") or 0)
                raw_dur_ms = int(m.get("durationMs") or 0)
                has_real_dur = raw_dur_ms > 30000
                dur_ms = raw_dur_ms if has_real_dur else 180000
                if not local_track or local_track["key"] != cur_key:
                    local_track = {
                        "key": cur_key, "title": m.get("title"), "artist": m.get("artist") or "Unknown Artist",
                        "duration_ms": dur_ms, "has_real_dur": has_real_dur, "active_ms": 0, "min_pos_ms": pos_ms, "max_pos_ms": pos_ms, "last_tick": now_ts,
                        "is_playing": is_act_play, "saw_playing": is_act_play, "scrobbled": False,
                    }
                else:
                    if local_track["is_playing"] and is_act_play:
                        local_track["active_ms"] += int(min(15000, max(0, (now_ts - local_track["last_tick"]) * 1000)))
                    if is_act_play:
                        local_track["saw_playing"] = True
                    local_track["last_tick"] = now_ts
                    local_track["is_playing"] = is_act_play
                    local_track["min_pos_ms"] = min(local_track.get("min_pos_ms", pos_ms), pos_ms)
                    local_track["max_pos_ms"] = max(local_track["max_pos_ms"], pos_ms)
                    if has_real_dur:
                        local_track["duration_ms"] = raw_dur_ms
                        local_track["has_real_dur"] = True
                    req_now = max(30000, min(int(local_track["duration_ms"] * 0.98), local_track["duration_ms"] - 2000))
                    did_adv_now = (local_track["max_pos_ms"] - local_track.get("min_pos_ms", local_track["max_pos_ms"])) >= 500
                    if not local_track.get("scrobbled") and local_track.get("has_real_dur") and local_track.get("saw_playing") and local_track["max_pos_ms"] >= req_now and did_adv_now and local_track["active_ms"] >= 1000:
                        local_track["scrobbled"] = True
                        q = _load_queue()
                        q.append({
                            "key": local_track["key"],
                            "title": local_track["title"],
                            "artist": local_track["artist"],
                            "durationMs": int(local_track["duration_ms"]),
                            "listenedMs": int(local_track["duration_ms"]),
                        })
                        _save_queue(q)

            q = _load_queue()
            first_completed = q[0] if q else None
            sig = (m.get("title") if m else None, m.get("isPaused") if m else None, game, ws_label, ws_app, ws_detail, idle_state)

            last_dc_focus_ts = getattr(state, "_last_dc_focus_ts", 0.0)
            if not discord_running:
                state._last_dc_title = None
                state._last_dc_focus_ts = 0.0
                state._dc_last_channel_key = None
                state._dc_channel_start_ms = None
                last_dc_focus_ts = 0.0

            if (proc_name or "").lower() in EDITOR_TITLES:
                state._last_editor_ts = now_ts
            post_coding_active = (now_ts - getattr(state, "_last_editor_ts", 0.0)) <= 120.0
            obs_active = False
            if cfg.get("discord_obs_safe_mode", True):
                obs_active = any(
                    pname in ("obs64", "obs32", "obs", "streamlabs desktop")
                    for pname, _, _ in _get_cached_procs(10.0)
                )

            dc_hide = bool(cfg.get("hide_discord", False))
            dc_in_vc = discord_running and not dc_hide and _is_discord_mic_in_use()
            if _is_user_typing_in_discord(proc_name):
                state._last_dc_type_ts = now_ts
            dc_typing = (now_ts - getattr(state, "_last_dc_type_ts", 0.0)) <= 10.0
            dc_fullscreen = (not game) and _is_foreground_fullscreen()

            dc_allowed = any(d in cfg.get("allowed_apps", []) for d in DISCORD_PROCS)
            if discord_running and not dc_hide and not snoozed and not is_away and not game and _is_discord_proc(proc_name):
                last_dc_focus_ts = now_ts
                state._last_dc_focus_ts = last_dc_focus_ts

            dc_title_bg = _find_discord_window_title() if (discord_running and not dc_hide and dc_allowed) else None
            if dc_title_bg:
                state._last_dc_title = dc_title_bg
            effective_dc_title = dc_title_bg or getattr(state, "_last_dc_title", None) or "Discord"
            hold_sec = float(cfg.get("discord_minimized_hold_sec", 180) or 180)
            afk_sec = float(cfg.get("discord_afk_sec", 45) or 45)
            dc_within_hold = (now_ts - last_dc_focus_ts) <= hold_sec
            dc_rpc_active = bool(
                not snoozed
                and not dc_hide
                and not is_away
                and discord_running
                and dc_allowed
                and (dc_in_vc or (not game and (_is_discord_proc(proc_name) or dc_within_hold)))
            )
            dc_rpc_state, dc_rpc_detail, dc_channel_key, dc_server_url = (
                _parse_discord_status(
                    effective_dc_title,
                    cfg=cfg,
                    in_vc=dc_in_vc,
                    is_idle=idle_sec >= afk_sec,
                    mask_dms=bool(cfg.get("mask_dms", False)),
                    just_returned=_update_dc_return_flash(idle_sec),
                    server_nicknames=cfg.get("discord_server_nicknames"),
                    vc_with_music=bool(valid_m and is_act_play),
                    post_coding=post_coding_active,
                    obs_active=obs_active,
                    is_typing=dc_typing,
                    fullscreen_privacy=dc_fullscreen,
                )
                if dc_rpc_active
                else (None, None, None, None)
            )
            state._dc_server_url = dc_server_url
            if dc_in_vc and dc_rpc_active and ws_app != "Discord":
                ws_app = "Discord"
                ws_label = dc_rpc_state
                ws_detail = dc_rpc_detail
                ws_kind = "discord"
                ws_lang = None
                ws_branch = None
            if dc_rpc_active and dc_channel_key:
                if cfg.get("discord_session_clock_mode") == "session":
                    if not getattr(state, "_dc_channel_start_ms", None):
                        state._dc_channel_start_ms = int(now_ts * 1000)
                    state._dc_last_channel_key = dc_channel_key
                elif dc_channel_key != getattr(state, "_dc_last_channel_key", None):
                    state._dc_last_channel_key = dc_channel_key
                    state._dc_channel_start_ms = int(now_ts * 1000)
            else:
                state._dc_last_channel_key = None
                state._dc_channel_start_ms = None

            dc_small_text = (
                "mic live · hyd"
                if dc_in_vc
                else (
                    f"laptop · {int(hw['battery']['percent'])}% · hyd"
                    if not hw["battery"]["charging"] and hw["battery"]["percent"] < 100
                    else "windows · hyd"
                )
            )

            # Website-only Discord channel/DM presence: never override Discord profile RPC so games (e.g. ROBLOX) show natively on Discord
            discord_ipc.clear()

            if sig != last_sig or ((first_completed or now_ts - last_push >= 1.5) and now_ts >= next_retry_ts):
                token = cfg.get("token", "").strip()
                hub_url = cfg.get("hub_url", DEFAULT_HUB_URL).strip()
                ok = False
                if token and hub_url:
                    payload = {
                        "device": "laptop",
                        "os": "windows",
                        "osLabel": "windows",
                        "activeApp": screen_stats.get("active_app"),
                        "workspace": ws_label,
                        "workspaceApp": ws_app,
                        "workspaceDetail": ws_detail,
                        "workspaceKind": ws_kind,
                        "workspaceLang": ws_lang,
                        "workspaceBranch": ws_branch,
                        "workspaceUrl": getattr(state, "_dc_server_url", None) if (ws_app == "Discord" or dc_rpc_active) else None,
                        "workspaceStartedAt": getattr(state, "_dc_channel_start_ms", None) if (ws_app == "Discord" or dc_rpc_active) else None,
                        "discordRunning": bool(discord_running and not dc_hide),
                        "idleState": idle_state,
                        "game": game,
                        "gaming": {
                            "last_played": screen_stats.get("last_played_game"),
                            "last_played_at": screen_stats.get("last_played_at"),
                        } if screen_stats.get("last_played_game") else None,
                        "battery": hw["battery"],
                        "cpu": hw["cpu"],
                        "ram": hw["ram"],
                        "disk": hw["disk"],
                        "network": hw["network"],
                        "uptimeSeconds": hw["uptime_seconds"],
                        "screenTime": screen_stats,
                        "media": m,
                    }
                    if first_completed:
                        payload["eventId"] = f"laptop:{first_completed.get('key','')}:{int(now_ts)}"
                        payload["completedTrack"] = first_completed
                    try:
                        req = urllib.request.Request(
                            hub_url,
                            data=json.dumps(payload).encode("utf-8"),
                            headers={"x-device-token": token, "Content-Type": "application/json"},
                            method="POST",
                        )
                        with urllib.request.urlopen(req, timeout=8.0) as resp:
                            ok = 200 <= getattr(resp, "status", 200) < 300
                    except Exception as e:
                        print("[sync] post error:", e, flush=True)
                        ok = False
                    if ok:
                        fail_streak = 0
                        next_retry_ts = 0.0
                        if first_completed:
                            q.pop(0)
                            _save_queue(q)
                    else:
                        fail_streak = min(fail_streak + 1, 5)
                        next_retry_ts = now_ts + min(15.0, float(2 ** (fail_streak - 1)))
                with state.lock:
                    state.live_media = m
                    state.live_game = game
                    state.live_workspace = ws_label
                    state.live_workspace_app = ws_app
                    state.live_workspace_detail = ws_detail
                    state.live_idle = idle_state
                    state.live_hw = hw
                    state.queue_len = len(q)
                    state.last_ok = ok
                    if not token:
                        state.status = "unpaired (enter 6-digit code)"
                    elif ok:
                        state.status = "online"
                        state.last_sync_at = datetime.now().strftime("%H:%M:%S")
                    else:
                        state.status = "retrying hub..."
                last_push = now_ts
                last_sig = sig
        except Exception:
            print("[sync_worker] error:", traceback.format_exc(), flush=True)
        _WAKE_EVENT.wait(timeout=1.0)
        _WAKE_EVENT.clear()


def create_tray_image():
    img = Image.new("RGB", (64, 64), (18, 18, 22))
    d = ImageDraw.Draw(img)
    d.ellipse((6, 6, 58, 58), outline=(255, 255, 255), width=5)
    d.ellipse((22, 22, 42, 42), fill=(52, 211, 153))
    return img


def _init_logging():
    if sys.stdout is None or sys.stderr is None or getattr(sys, "frozen", False):
        try:
            log_f = open(LOG_FILE, "a", encoding="utf-8", buffering=1, errors="replace")
            sys.stdout = log_f
            sys.stderr = log_f
        except Exception:
            pass


def main():
    _init_logging()
    mutex = kernel32.CreateMutexW(None, False, "Local\\CarbonPresenceDesktopV2Mutex")
    if kernel32.GetLastError() == 183:
        print("[main] already running", flush=True)
        if "--minimized" not in sys.argv:
            open_ui_window()
        return
    print("[main] starting CarbonPresence-Windows", APP_VERSION, flush=True)
    state = DesktopAppState()
    if state.cfg.get("start_with_windows", True):
        set_windows_startup(True)

    t = threading.Thread(target=sync_worker, args=(state,), daemon=True)
    t.start()
    _start_discord_hotkey_listener(state)

    api = JsApi(state)
    ui_server = start_ui_server(state, api)
    start_hidden = "--minimized" in sys.argv

    def show_win(icon, item):
        cb = getattr(state, "show_window_cb", None)
        if cb:
            try:
                cb()
            except Exception:
                pass

    def quit_app(icon, item):
        state.stop_event.set()
        try:
            if ui_server is not None:
                ui_server.shutdown()
        except Exception:
            pass
        try:
            icon.stop()
        except Exception:
            pass
        os._exit(0)

    def _toggle_tray_flag(key):
        def _cb(icon, item):
            with state.lock:
                cur = bool(state.cfg.get(key, False))
                nxt = not cur
                state.cfg[key] = nxt
                if key == "mask_dms":
                    state.cfg["dm_privacy_mode"] = "all" if nxt else "off"
                save_config(state.cfg)
        return _cb

    menu = pystray.Menu(
        pystray.MenuItem("Open Carbon Presence", show_win, default=True),
        pystray.MenuItem(
            "Mask Discord DMs",
            _toggle_tray_flag("mask_dms"),
            checked=lambda item: bool(state.cfg.get("mask_dms", False)),
        ),
        pystray.MenuItem(
            "Hide Discord",
            _toggle_tray_flag("hide_discord"),
            checked=lambda item: bool(state.cfg.get("hide_discord", False)),
        ),
        pystray.MenuItem("Quit", quit_app),
    )
    icon = pystray.Icon("CarbonPresence", create_tray_image(), "Carbon Presence", menu)
    state.tray_icon = icon
    def _tray_thread():
        try:
            icon.run(setup=lambda ic: setattr(ic, "visible", True))
        except Exception:
            print("[tray] icon.run error:", traceback.format_exc(), flush=True)

    threading.Thread(target=_tray_thread, daemon=True).start()

    run_webview_ui(state, api, start_hidden=start_hidden)


def run_watchdog():
    _init_logging()
    wd_mutex = kernel32.CreateMutexW(None, False, "Local\\CarbonPresenceWatchdogMutex")
    if kernel32.GetLastError() == 183:
        return
    if getattr(sys, "frozen", False):
        child_cmd = [sys.executable, "--minimized"]
    else:
        child_cmd = [sys.executable, os.path.abspath(__file__), "--minimized"]
    while True:
        try:
            proc = subprocess.Popen(
                child_cmd,
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
            rc = proc.wait()
            if rc == 0:
                print("[watchdog] clean exit (0); stopping watchdog", flush=True)
                break
            print(f"[watchdog] CarbonPresence exited with code {rc}; restarting in 3s", flush=True)
        except Exception as e:
            print(f"[watchdog] error: {e}; restarting in 3s", flush=True)
        time.sleep(3.0)


if __name__ == "__main__":
    try:
        if "--watchdog" in sys.argv:
            run_watchdog()
        else:
            main()
    except Exception:
        print("[main] fatal:", traceback.format_exc(), flush=True)
        sys.exit(1)
