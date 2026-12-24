use crate::config::{load_queue, load_usage, save_config, save_queue, save_usage, AppConfig, UsageStore};
use crate::discord::{DiscordHistoryItem, DiscordTracker};
use crate::platform::{os, MediaInfo};
use serde_json::json;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use sysinfo::{Disks, System};

#[derive(Debug, Clone, Default)]
pub struct LiveSnapshot {
    pub status: String,
    pub last_ok: bool,
    pub last_sync_hms: String,
    pub cpu_pct: f32,
    pub ram_pct: f32,
    pub disk_pct: f32,
    pub battery_pct: u8,
    pub charging: bool,
    pub uptime_sec: u64,
    pub active_app: String,
    pub workspace_app: String,
    pub workspace_detail: String,
    pub game: Option<String>,
    pub media: Option<MediaInfo>,
    pub idle_state: String,
    pub today_mins: u64,
    pub week_mins: u64,
    pub game_week_mins: u64,
    pub top_app: String,
    pub last_played_game: String,
    pub queue_len: usize,
    pub discord_running: bool,
    pub discord_history: Vec<DiscordHistoryItem>,
    pub running_apps: Vec<String>,
}

pub struct SharedState {
    pub cfg: Mutex<AppConfig>,
    pub snap: Mutex<LiveSnapshot>,
    pub usage: Mutex<UsageStore>,
    pub stop: AtomicBool,
    pub wake_now: AtomicBool,
}

impl SharedState {
    pub fn new(cfg: AppConfig) -> Arc<Self> {
        let usage = load_usage();
        Arc::new(Self {
            cfg: Mutex::new(cfg),
            snap: Mutex::new(LiveSnapshot {
                status: "starting...".to_string(),
                ..Default::default()
            }),
            usage: Mutex::new(usage),
            stop: AtomicBool::new(false),
            wake_now: AtomicBool::new(true),
        })
    }
}

fn game_alias(proc_lower: &str) -> Option<&'static str> {
    let table = [
        ("robloxplayerbeta", "ROBLOX"),
        ("endfield", "Arknights: Endfield"),
        ("genshinimpact", "Genshin Impact"),
        ("starrail", "Honkai: Star Rail"),
        ("zenlesszonezero", "Zenless Zone Zero"),
        ("valorant-win64-shipping", "VALORANT"),
        ("valorant", "VALORANT"),
        ("cs2", "Counter-Strike 2"),
        ("gta5", "Grand Theft Auto V"),
        ("eldenring", "ELDEN RING"),
        ("cyberpunk2077", "Cyberpunk 2077"),
        ("minecraft", "Minecraft"),
        ("tlauncher", "Minecraft"),
        ("prismlauncher", "Minecraft"),
        ("wutheringwaves", "Wuthering Waves"),
        ("fortniteclient-win64-shipping", "Fortnite"),
        ("overwatch", "Overwatch 2"),
        ("rocketleague", "Rocket League"),
        ("terraria", "Terraria"),
        ("stardew", "Stardew Valley"),
        ("hollow_knight", "Hollow Knight"),
        ("palworld", "Palworld"),
        ("osu!", "osu!"),
        ("r5apex", "Apex Legends"),
    ];
    let stem = proc_lower.trim_end_matches(".exe");
    for (k, v) in table {
        if stem == k {
            return Some(v);
        }
    }
    None
}

fn clean_app_label(exe: &str) -> String {
    let stem = exe.trim().trim_end_matches(".exe");
    match stem.to_lowercase().as_str() {
        "code" => "VS Code".to_string(),
        "cursor" => "Cursor".to_string(),
        "antigravity" => "Antigravity".to_string(),
        "brave" => "Brave".to_string(),
        "chrome" => "Chrome".to_string(),
        "msedge" => "Edge".to_string(),
        "firefox" => "Firefox".to_string(),
        "discord" | "discordcanary" | "discordptb" => "Discord".to_string(),
        "spotify" => "Spotify".to_string(),
        "vlc" => "VLC".to_string(),
        "mpv" => "mpv".to_string(),
        "robloxplayerbeta" => "ROBLOX".to_string(),
        "windowsterminal" => "Terminal".to_string(),
        _ => {
            if stem.is_empty() {
                String::new()
            } else {
                stem.to_string()
            }
        }
    }
}

fn is_editor_exe(exe: &str) -> bool {
    matches!(
        exe.trim_end_matches(".exe"),
        "code" | "cursor" | "antigravity"
    )
}

fn now_sec() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs_f64())
        .unwrap_or(0.0)
}

pub fn pair_with_code(shared: &Arc<SharedState>, code: &str) -> Result<String, String> {
    let trimmed = code.trim().to_string();
    if trimmed.len() < 4 {
        return Err("enter a valid pairing code".to_string());
    }
    let claim_url = shared.cfg.lock().unwrap().pair_claim_url();
    let agent = ureq::AgentBuilder::new()
        .timeout(Duration::from_secs(8))
        .build();
    let resp = agent
        .post(&claim_url)
        .send_json(json!({ "code": trimmed, "device": "laptop" }))
        .map_err(|e| format!("pair failed: {e}"))?;
    let body: serde_json::Value = resp
        .into_json()
        .map_err(|e| format!("invalid hub response: {e}"))?;
    let token = body
        .get("token")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let hub_url = body
        .get("hubUrl")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    if token.is_empty() {
        return Err("hub returned no token".to_string());
    }
    {
        let mut cfg = shared.cfg.lock().unwrap();
        cfg.token = token;
        if !hub_url.is_empty() {
            cfg.hub_url = hub_url;
        }
        save_config(&cfg);
    }
    shared.wake_now.store(true, Ordering::Relaxed);
    Ok("paired laptop".to_string())
}

struct TrackProgress {
    key: String,
    title: String,
    artist: String,
    album: String,
    duration_sec: f64,
    active_listen_sec: f64,
    scrobbled: bool,
}

pub fn spawn_worker(shared: Arc<SharedState>, ctx: Option<eframe::egui::Context>) {
    std::thread::spawn(move || {
        let mut sys = System::new_all();
        let mut disks = Disks::new_with_refreshed_list();
        let mut dc = DiscordTracker::default();
        let mut queue = load_queue();
        let mut last_tick = Instant::now();
        let mut last_push = Instant::now() - Duration::from_secs(10);
        let mut last_save = Instant::now();
        let mut last_scan = Instant::now() - Duration::from_secs(15);
        let mut cached_apps: Vec<String> = Vec::new();
        let mut track_state: Option<TrackProgress> = None;
        let agent = ureq::AgentBuilder::new()
            .timeout(Duration::from_secs(6))
            .build();

        while !shared.stop.load(Ordering::Relaxed) {
            let dt = last_tick.elapsed().as_secs_f64().clamp(0.1, 10.0);
            last_tick = Instant::now();

            let cfg = shared.cfg.lock().unwrap().clone();
            let snoozed = cfg.snooze_until > now_sec();

            sys.refresh_cpu_usage();
            sys.refresh_memory();
            if last_scan.elapsed() >= Duration::from_secs(10) {
                sys.refresh_processes(sysinfo::ProcessesToUpdate::All);
                disks.refresh();
                let mut apps: Vec<String> = Vec::new();
                for proc_info in sys.processes().values() {
                    let n = proc_info.name().to_string_lossy().to_lowercase();
                    if n.is_empty()
                        || n.contains("svchost")
                        || n.contains("conhost")
                        || n.contains("runtimebroker")
                        || n.contains("carbon-presence")
                    {
                        continue;
                    }
                    if !apps.contains(&n) {
                        apps.push(n);
                    }
                }
                apps.sort();
                apps.truncate(80);
                cached_apps = apps;
                last_scan = Instant::now();
            } else {
                sys.refresh_processes(sysinfo::ProcessesToUpdate::All);
            }

            let fg = os::foreground_window();
            let idle_sec = os::idle_seconds();
            let is_idle = cfg.afk_idle && idle_sec >= 180.0;
            let idle_state = if is_idle { "away" } else { "active" };

            if is_editor_exe(&fg.exe) {
                dc.last_coding_at = now_sec();
            }

            let mut discord_running = false;
            let mut active_game: Option<String> = None;
            for proc_info in sys.processes().values() {
                let n = proc_info.name().to_string_lossy().to_lowercase();
                if n.contains("discord") && !n.contains("updater") {
                    discord_running = true;
                }
                if cfg.auto_game_exe && active_game.is_none() {
                    if let Some(alias) = game_alias(&n) {
                        active_game = Some(alias.to_string());
                    }
                }
            }

            let media = if cfg.share_music || cfg.share_watching {
                os::poll_media()
            } else {
                None
            };
            let music_playing = media.as_ref().map(|m| m.playing).unwrap_or(false);

            // Strict 98% / 90% active completion scrobble rule
            if let Some(ref m) = media {
                let key = format!("{}::{}", m.artist.to_lowercase(), m.title.to_lowercase());
                let dur = m.duration_sec;
                let matches_existing = track_state
                    .as_ref()
                    .map(|t| t.key == key)
                    .unwrap_or(false);
                if !matches_existing {
                    track_state = Some(TrackProgress {
                        key: key.clone(),
                        title: m.title.clone(),
                        artist: m.artist.clone(),
                        album: m.album.clone(),
                        duration_sec: dur,
                        active_listen_sec: 0.0,
                        scrobbled: false,
                    });
                }
                if let Some(ref mut tp) = track_state {
                    if m.playing {
                        tp.active_listen_sec += dt;
                    }
                    if dur >= 30.0 && !tp.scrobbled {
                        let reached_end = m.position_sec >= (dur * 0.96).max(dur - 5.0);
                        let listened_enough = tp.active_listen_sec.max(m.position_sec) >= (dur * 0.50).min(240.0).max(30.0);
                        let dur_ms = (tp.duration_sec * 1000.0).round() as u64;
                        let listened_ms = (tp.active_listen_sec * 1000.0).round() as u64;
                        if m.playing && reached_end && listened_enough {
                            tp.scrobbled = true;
                            queue.push(json!({
                                "key": tp.key,
                                "title": tp.title,
                                "artist": tp.artist,
                                "album": tp.album,
                                "durationMs": dur_ms,
                                "listenedMs": listened_ms.max(dur_ms),
                                "completedAt": chrono::Utc::now().to_rfc3339(),
                            }));
                            if queue.len() > 200 {
                                queue.drain(0..(queue.len() - 200));
                            }
                            save_queue(&queue);
                        }
                    }
                }
            }

            let mut ws_app = clean_app_label(&fg.exe);
            let mut ws_detail = String::new();
            let mut ws_label = String::new();
            let mut ws_url: Option<String> = None;

            if discord_running && !cfg.hide_discord {
                let dc_title = if fg.exe.contains("discord") {
                    Some(fg.title.clone())
                } else {
                    os::find_discord_title()
                };
                if let Some(raw_dc) = dc_title {
                    let parsed = dc.parse(
                        &raw_dc,
                        &cfg,
                        idle_sec,
                        false,
                        music_playing,
                        fg.is_fullscreen && !fg.exe.contains("discord"),
                    );
                    if fg.exe.contains("discord") || active_game.is_none() {
                        ws_app = "Discord".to_string();
                        ws_detail = parsed.detail;
                        ws_label = parsed.state;
                        ws_url = parsed.server_url;
                    }
                }
            }

            let active_app_label = if !fg.exe.is_empty() {
                let lbl = clean_app_label(&fg.exe);
                if lbl.is_empty() { None } else { Some(lbl) }
            } else {
                None
            };

            let (today_mins, week_mins, game_week_mins, top_app, last_played_game, screen_json) = {
                let mut u = shared.usage.lock().unwrap();
                u.tick(dt, active_app_label.as_deref(), active_game.as_deref(), is_idle);
                let (top_opt, _) = u.top_app_week();
                let gm: u64 = u.week_games.values().map(|v| (*v / 60.0) as u64).sum();
                let sj = u.to_screen_time_json(active_app_label.as_deref());
                (
                    (u.today_seconds / 60.0) as u64,
                    (u.week_seconds / 60.0) as u64,
                    gm,
                    top_opt.unwrap_or_default(),
                    u.last_played_game.clone().unwrap_or_default(),
                    sj,
                )
            };

            if last_save.elapsed() >= Duration::from_secs(30) {
                let u = shared.usage.lock().unwrap().clone();
                save_usage(&u);
                last_save = Instant::now();
            }

            let cpu_pct = sys.global_cpu_usage();
            let ram_total = sys.total_memory().max(1);
            let ram_pct = (sys.used_memory() as f64 / ram_total as f64 * 100.0) as f32;
            let (disk_used, disk_total) = disks
                .iter()
                .next()
                .map(|d| (d.total_space().saturating_sub(d.available_space()), d.total_space().max(1)))
                .unwrap_or((0, 1));
            let disk_pct = (disk_used as f64 / disk_total as f64 * 100.0) as f32;
            let bat = os::battery_info();
            let uptime_sec = System::uptime();

            let mut status = shared.snap.lock().unwrap().status.clone();
            let mut last_ok = shared.snap.lock().unwrap().last_ok;
            let mut last_sync_hms = shared.snap.lock().unwrap().last_sync_hms.clone();

            let force_wake = shared.wake_now.swap(false, Ordering::Relaxed);
            if force_wake || last_push.elapsed() >= Duration::from_secs(2) {
                last_push = Instant::now();
                if !cfg.sync_enabled {
                    status = "paused".to_string();
                    last_ok = false;
                } else if snoozed {
                    status = "snoozed".to_string();
                    last_ok = false;
                } else if cfg.token.trim().is_empty() {
                    status = "unpaired".to_string();
                    last_ok = false;
                } else {
                    let first_completed = queue.first().cloned();
                    let mut payload = json!({
                        "device": "laptop",
                        "activeApp": active_app_label,
                        "workspace": ws_label,
                        "workspaceApp": ws_app,
                        "workspaceDetail": ws_detail,
                        "workspaceUrl": ws_url,
                        "discordRunning": discord_running && !cfg.hide_discord,
                        "idleState": idle_state,
                        "game": active_game,
                        "battery": { "percent": bat.percent, "charging": bat.charging },
                        "cpu": { "percent": cpu_pct.round() as u32 },
                        "ram": { "percent": ram_pct.round() as u32 },
                        "disk": { "percent": disk_pct.round() as u32 },
                        "uptimeSeconds": uptime_sec,
                        "screenTime": screen_json,
                        "media": media.as_ref().map(|m| json!({
                            "kind": "music",
                            "title": m.title,
                            "artist": m.artist,
                            "album": m.album,
                            "app": m.app,
                            "isPlaying": m.playing,
                            "isPaused": !m.playing,
                            "progressMs": (m.position_sec * 1000.0).round() as u64,
                            "durationMs": (m.duration_sec * 1000.0).round() as u64,
                        })),
                    });
                    if let Some(ref c) = first_completed {
                        let k = c.get("key").and_then(|v| v.as_str()).unwrap_or("");
                        payload["eventId"] = json!(format!("laptop:{k}:{}", now_sec() as u64));
                        payload["completedTrack"] = c.clone();
                    }
                    match agent
                        .post(cfg.hub_url.trim())
                        .set("x-device-token", cfg.token.trim())
                        .send_json(payload)
                    {
                        Ok(r) if (200..300).contains(&r.status()) => {
                            last_ok = true;
                            status = "online".to_string();
                            last_sync_hms = chrono::Local::now().format("%H:%M:%S").to_string();
                            if first_completed.is_some() {
                                queue.remove(0);
                                save_queue(&queue);
                            }
                        }
                        Ok(r) => {
                            last_ok = false;
                            status = format!("hub error {}", r.status());
                        }
                        Err(_) => {
                            last_ok = false;
                            status = "offline".to_string();
                        }
                    }
                }
            }

            {
                let mut snap = shared.snap.lock().unwrap();
                *snap = LiveSnapshot {
                    status,
                    last_ok,
                    last_sync_hms,
                    cpu_pct,
                    ram_pct,
                    disk_pct,
                    battery_pct: bat.percent,
                    charging: bat.charging,
                    uptime_sec,
                    active_app: active_app_label.unwrap_or_default(),
                    workspace_app: ws_app,
                    workspace_detail: ws_detail,
                    game: active_game,
                    media,
                    idle_state: idle_state.to_string(),
                    today_mins,
                    week_mins,
                    game_week_mins,
                    top_app,
                    last_played_game,
                    queue_len: queue.len(),
                    discord_running,
                    discord_history: dc.history.clone(),
                    running_apps: cached_apps.clone(),
                };
            }

            if let Some(ref c) = ctx {
                c.request_repaint();
            }

            for _ in 0..10 {
                if shared.stop.load(Ordering::Relaxed) || shared.wake_now.load(Ordering::Relaxed) {
                    break;
                }
                std::thread::sleep(Duration::from_millis(100));
            }
        }

        let u = shared.usage.lock().unwrap().clone();
        save_usage(&u);
    });
}
