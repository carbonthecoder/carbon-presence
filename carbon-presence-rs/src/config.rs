use chrono::{Datelike, Local, NaiveDate, TimeZone};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;

pub const APP_VERSION: &str = "3.0.0";
pub const DEFAULT_HUB_URL: &str = "https://git.carbon.is-a.dev/presence/v1/ingest";
pub const DEFAULT_PAIR_URL: &str = "https://git.carbon.is-a.dev/presence/v1/pair/claim";

pub fn data_dir() -> PathBuf {
    #[cfg(windows)]
    let base = std::env::var_os("APPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."));
    #[cfg(not(windows))]
    let base = std::env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".config")))
        .unwrap_or_else(|| PathBuf::from("."));

    #[cfg(windows)]
    let dir = base.join("CarbonPresence");
    #[cfg(not(windows))]
    let dir = base.join("carbon-presence");

    let _ = fs::create_dir_all(&dir);
    dir
}

pub fn config_path() -> PathBuf {
    data_dir().join("config.json")
}

pub fn usage_path() -> PathBuf {
    data_dir().join("app_usage.json")
}

pub fn queue_path() -> PathBuf {
    data_dir().join("presence_queue.json")
}

pub fn default_discord_lines() -> HashMap<String, String> {
    let pairs = [
        ("scrolling_detail", "on discord"),
        ("scrolling_state", "online"),
        ("afk_detail", "afking"),
        ("afk_state", "discord"),
        ("late_night_detail", "late night"),
        ("late_night_state", "on discord"),
        ("weekend_detail", "on discord"),
        ("weekend_state", "weekend"),
        ("vc_detail", "in vc"),
        ("vc_music_detail", "in vc · listening"),
        ("friends_detail", "friends list"),
        ("friends_state", "on discord"),
        ("requests_detail", "message requests"),
        ("requests_state", "on discord"),
        ("shop_detail", "browsing shop"),
        ("shop_state", "discord"),
        ("discover_detail", "browsing servers"),
        ("discover_state", "discord"),
        ("settings_detail", "in settings"),
        ("settings_state", "discord"),
        ("group_dm_detail", "in group dm"),
        ("group_dm_afk_detail", "afking in group dm"),
        ("group_dm_state", "discord"),
        ("masked_dm_detail", "in a private dm"),
        ("masked_dm_state", "direct message"),
        ("return_flash_prefix", "back in"),
        ("lurking_prefix", "in"),
        ("afking_prefix", "afking in"),
        ("dm_prefix", "dm with"),
        ("late_lurking_prefix", "3am in"),
        ("typing_prefix", "typing in"),
        ("post_coding_detail", "off editor"),
        ("post_coding_state", "on discord"),
    ];
    pairs
        .into_iter()
        .map(|(k, v)| (k.to_string(), v.to_string()))
        .collect()
}

pub fn default_allowed_apps() -> Vec<String> {
    #[cfg(windows)]
    let apps = [
        "spotify.exe",
        "metrolist.exe",
        "brave.exe",
        "chrome.exe",
        "msedge.exe",
        "firefox.exe",
        "vlc.exe",
        "mpv.exe",
        "code.exe",
        "cursor.exe",
        "antigravity.exe",
        "robloxplayerbeta.exe",
        "discord.exe",
    ];
    #[cfg(not(windows))]
    let apps = [
        "spotify",
        "metrolist",
        "brave",
        "chrome",
        "firefox",
        "vlc",
        "mpv",
        "code",
        "cursor",
        "discord",
    ];
    apps.into_iter().map(|s| s.to_string()).collect()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct AppConfig {
    pub hub_url: String,
    pub token: String,
    pub sync_enabled: bool,
    pub share_music: bool,
    pub share_watching: bool,
    pub auto_game_exe: bool,
    pub workspace_detector: bool,
    pub afk_idle: bool,
    pub skip_shorts: bool,
    pub skip_localhost: bool,
    pub start_with_windows: bool,
    pub mask_dms: bool,
    pub dm_privacy_mode: String,
    pub private_dm_users: Vec<String>,
    pub private_dm_aliases: HashMap<String, String>,
    pub dm_auto_mask_enabled: bool,
    pub dm_auto_mask_start: u32,
    pub dm_auto_mask_end: u32,
    pub hide_discord: bool,
    pub discord_late_night: bool,
    pub discord_weekend: bool,
    pub discord_smart_verbs: bool,
    pub discord_return_flash: bool,
    pub discord_post_coding_break: bool,
    pub discord_obs_safe_mode: bool,
    pub discord_fullscreen_privacy: bool,
    pub discord_afk_sec: u64,
    pub discord_minimized_hold_sec: u64,
    pub discord_sticky_note: String,
    pub discord_server_nicknames: HashMap<String, String>,
    pub discord_server_links: HashMap<String, String>,
    pub blocked_discord_servers: Vec<String>,
    pub blocked_discord_channels: Vec<String>,
    pub discord_keyword_redact: Vec<String>,
    pub discord_custom_lines: HashMap<String, String>,
    pub snooze_until: f64,
    pub allowed_apps: Vec<String>,
    pub app_kinds: HashMap<String, String>,
    #[serde(flatten)]
    pub extra: HashMap<String, serde_json::Value>,
}

impl Default for AppConfig {
    fn default() -> Self {
        let mut nicknames = HashMap::new();
        nicknames.insert("prometheus".to_string(), "home turf".to_string());
        Self {
            hub_url: DEFAULT_HUB_URL.to_string(),
            token: String::new(),
            sync_enabled: true,
            share_music: true,
            share_watching: true,
            auto_game_exe: true,
            workspace_detector: true,
            afk_idle: true,
            skip_shorts: true,
            skip_localhost: true,
            start_with_windows: true,
            mask_dms: false,
            dm_privacy_mode: "off".to_string(),
            private_dm_users: Vec::new(),
            private_dm_aliases: HashMap::new(),
            dm_auto_mask_enabled: false,
            dm_auto_mask_start: 23,
            dm_auto_mask_end: 7,
            hide_discord: false,
            discord_late_night: true,
            discord_weekend: true,
            discord_smart_verbs: true,
            discord_return_flash: true,
            discord_post_coding_break: true,
            discord_obs_safe_mode: true,
            discord_fullscreen_privacy: true,
            discord_afk_sec: 45,
            discord_minimized_hold_sec: 180,
            discord_sticky_note: String::new(),
            discord_server_nicknames: nicknames,
            discord_server_links: HashMap::new(),
            blocked_discord_servers: Vec::new(),
            blocked_discord_channels: Vec::new(),
            discord_keyword_redact: vec!["otp", "password", "bank", "invoice", "secret"]
                .into_iter()
                .map(String::from)
                .collect(),
            discord_custom_lines: default_discord_lines(),
            snooze_until: 0.0,
            allowed_apps: default_allowed_apps(),
            app_kinds: HashMap::new(),
            extra: HashMap::new(),
        }
    }
}

impl AppConfig {
    pub fn line(&self, key: &str) -> String {
        if let Some(v) = self.discord_custom_lines.get(key) {
            if !v.trim().is_empty() {
                return v.trim().to_string();
            }
        }
        default_discord_lines()
            .get(key)
            .cloned()
            .unwrap_or_default()
    }

    pub fn pair_claim_url(&self) -> String {
        if let Some(idx) = self.hub_url.find("/v1/ingest") {
            return format!("{}/v1/pair/claim", &self.hub_url[..idx]);
        }
        DEFAULT_PAIR_URL.to_string()
    }
}

pub fn load_config() -> AppConfig {
    let path = config_path();
    let mut cfg = fs::read_to_string(&path)
        .ok()
        .and_then(|s| serde_json::from_str::<AppConfig>(&s).ok())
        .unwrap_or_default();

    for (k, v) in default_discord_lines() {
        cfg.discord_custom_lines.entry(k).or_insert(v);
    }
    if cfg.hub_url.trim().is_empty() {
        cfg.hub_url = DEFAULT_HUB_URL.to_string();
    }
    cfg
}

pub fn save_config(cfg: &AppConfig) {
    let path = config_path();
    if let Ok(json) = serde_json::to_string_pretty(cfg) {
        let tmp = path.with_extension("json.tmp");
        if fs::write(&tmp, json).is_ok() {
            let _ = fs::rename(&tmp, &path);
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct DayUsage {
    pub apps: HashMap<String, f64>,
    pub games: HashMap<String, f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct UsageStore {
    pub date: String,
    pub daily_history: HashMap<String, DayUsage>,
    pub last_played_game: Option<String>,
    pub last_played_at: Option<serde_json::Value>,
    // Legacy Rust v3.0 fields for seamless migration
    #[serde(skip_serializing)]
    pub week_start: String,
    #[serde(skip_serializing)]
    pub today_date: String,
    #[serde(skip_serializing)]
    pub today_apps: HashMap<String, f64>,
    #[serde(skip_serializing)]
    pub week_apps: HashMap<String, f64>,
    #[serde(skip_serializing)]
    pub week_games: HashMap<String, f64>,
}

pub fn current_week_start_sunday() -> String {
    let today = Local::now().date_naive();
    let days_since_sunday = today.weekday().num_days_from_sunday() as i64;
    let sun = today - chrono::Duration::days(days_since_sunday);
    sun.format("%Y-%m-%d").to_string()
}

pub fn today_ymd() -> String {
    Local::now().format("%Y-%m-%d").to_string()
}

fn cutoff_ymd(days_ago: i64) -> String {
    (Local::now().date_naive() - chrono::Duration::days(days_ago))
        .format("%Y-%m-%d")
        .to_string()
}

fn is_real_user_app(name: &str) -> bool {
    let n = name.trim().to_lowercase();
    if n.is_empty() {
        return false;
    }
    !matches!(
        n.as_str(),
        "desktop"
            | "none"
            | "program manager"
            | "lockapp"
            | "searchhost"
            | "applicationframehost"
            | "shellexperiencehost"
            | "desktop window manager"
            | "taskmgr"
            | "explorer"
    )
}

fn is_known_game_name(name: &str) -> bool {
    let n = name.to_lowercase();
    [
        "roblox",
        "endfield",
        "genshin",
        "star rail",
        "zenless",
        "valorant",
        "counter-strike",
        "cs2",
        "grand theft auto",
        "gta",
        "elden ring",
        "cyberpunk",
        "minecraft",
        "wuthering",
        "fortnite",
        "overwatch",
        "rocket league",
        "terraria",
        "stardew",
        "hollow knight",
        "palworld",
        "osu!",
        "apex",
        "where winds meet",
    ]
    .iter()
    .any(|g| n.contains(g))
}

impl UsageStore {
    pub fn ensure_buckets(&mut self) {
        let today = today_ymd();
        let cutoff_35 = cutoff_ymd(35);

        // Migrate legacy Rust flat format into Python-compatible daily_history
        if self.daily_history.is_empty() && (!self.today_apps.is_empty() || !self.week_apps.is_empty() || !self.week_games.is_empty()) {
            let td = if !self.today_date.is_empty() {
                self.today_date.clone()
            } else {
                today.clone()
            };
            let entry = self.daily_history.entry(td).or_default();
            for (k, v) in self.today_apps.drain() {
                if is_real_user_app(&k) {
                    *entry.apps.entry(k).or_insert(0.0) += v;
                }
            }
            for (k, v) in self.week_games.drain() {
                *entry.games.entry(k).or_insert(0.0) += v;
            }
            self.week_apps.clear();
        }

        self.daily_history.retain(|k, _| k.as_str() >= cutoff_35.as_str());
        self.date = today.clone();
        self.daily_history.entry(today).or_default();
    }

    pub fn tick(&mut self, dt_sec: f64, active_app: Option<&str>, active_game: Option<&str>, is_idle: bool) {
        self.ensure_buckets();
        let clamped = dt_sec.clamp(0.0, 15.0);
        let today = self.date.clone();
        let entry = self.daily_history.entry(today).or_default();
        if !is_idle {
            if let Some(app) = active_app {
                if is_real_user_app(app) {
                    *entry.apps.entry(app.to_string()).or_insert(0.0) += clamped;
                }
            }
        }
        if let Some(game) = active_game {
            let gl = game.trim().to_lowercase();
            if !gl.is_empty() && gl != "spotify" && gl != "discord" && gl != "prometheus" && gl != "metrolist" {
                *entry.games.entry(game.to_string()).or_insert(0.0) += clamped;
                self.last_played_game = Some(game.to_string());
                self.last_played_at = Some(serde_json::json!(chrono::Utc::now().timestamp_millis()));
            }
        }
    }

    pub fn today_seconds(&self) -> f64 {
        self.daily_history
            .get(&today_ymd())
            .map(|d| d.apps.iter().filter(|(k, _)| is_real_user_app(k)).map(|(_, v)| *v).sum())
            .unwrap_or(0.0)
    }

    pub fn week_seconds(&self) -> f64 {
        let week = current_week_start_sunday();
        self.daily_history
            .iter()
            .filter(|(k, _)| k.as_str() >= week.as_str())
            .flat_map(|(_, d)| d.apps.iter())
            .filter(|(k, _)| is_real_user_app(k))
            .map(|(_, v)| *v)
            .sum()
    }

    pub fn today_minutes(&self) -> u64 {
        (self.today_seconds() / 60.0) as u64
    }

    pub fn week_minutes(&self) -> u64 {
        (self.week_seconds() / 60.0) as u64
    }

    pub fn week_game_minutes(&self) -> u64 {
        let week = current_week_start_sunday();
        let sec: f64 = self
            .daily_history
            .iter()
            .filter(|(k, _)| k.as_str() >= week.as_str())
            .flat_map(|(_, d)| d.games.values())
            .sum();
        (sec / 60.0) as u64
    }

    pub fn month_game_minutes(&self) -> u64 {
        let cutoff = cutoff_ymd(29);
        let sec: f64 = self
            .daily_history
            .iter()
            .filter(|(k, _)| k.as_str() >= cutoff.as_str())
            .flat_map(|(_, d)| d.games.values())
            .sum();
        (sec / 60.0) as u64
    }

    pub fn streak_days(&self) -> u64 {
        let mut streak: u64 = 0;
        for off in 0..60i64 {
            let d_chk = cutoff_ymd(off);
            let total: f64 = self
                .daily_history
                .get(&d_chk)
                .map(|e| e.apps.values().sum::<f64>() + e.games.values().sum::<f64>())
                .unwrap_or(0.0);
            if total >= 60.0 {
                streak += 1;
            } else if off == 0 {
                continue;
            } else {
                break;
            }
        }
        streak
    }

    pub fn top_app_week(&self) -> (Option<String>, u64) {
        let week = current_week_start_sunday();
        let mut totals: HashMap<String, f64> = HashMap::new();
        for (d, entry) in &self.daily_history {
            if d.as_str() >= week.as_str() {
                for (k, v) in &entry.apps {
                    if is_real_user_app(k) {
                        *totals.entry(k.clone()).or_insert(0.0) += *v;
                    }
                }
            }
        }
        let non_game = totals
            .iter()
            .filter(|(k, _)| !is_known_game_name(k))
            .max_by(|a, b| a.1.total_cmp(b.1));
        let chosen = non_game.or_else(|| totals.iter().max_by(|a, b| a.1.total_cmp(b.1)));
        chosen
            .map(|(k, v)| (Some(k.clone()), (*v / 60.0) as u64))
            .unwrap_or((None, 0))
    }

    pub fn to_screen_time_json(&self, active_app: Option<&str>, active_game: Option<&str>) -> serde_json::Value {
        let today_min = self.today_minutes();
        let week_sec = self.week_seconds();
        let week_min = (week_sec / 60.0) as u64;
        let (top_app, top_mins) = self.top_app_week();
        let week_game_min = self.week_game_minutes();
        let month_game_min = self.month_game_minutes();
        let today_key = today_ymd();
        let week_start = current_week_start_sunday();

        let active_game_today_sec: f64 = active_game
            .and_then(|g| {
                self.daily_history.get(&today_key).map(|e| {
                    e.games
                        .iter()
                        .filter(|(k, _)| k.eq_ignore_ascii_case(g))
                        .map(|(_, v)| *v)
                        .sum()
                })
            })
            .unwrap_or(0.0);
        let active_game_week_sec: f64 = active_game
            .map(|g| {
                self.daily_history
                    .iter()
                    .filter(|(k, _)| k.as_str() >= week_start.as_str())
                    .flat_map(|(_, e)| e.games.iter())
                    .filter(|(k, _)| k.eq_ignore_ascii_case(g))
                    .map(|(_, v)| *v)
                    .sum()
            })
            .unwrap_or(0.0);

        let today_text = if today_min >= 60 {
            format!("{}h {:02}m screen time today", today_min / 60, today_min % 60)
        } else {
            format!("{today_min}m screen time today")
        };
        let week_hours = format!(
            "{}h {:02}m this week",
            (week_sec as u64) / 3600,
            ((week_sec as u64) % 3600) / 60
        );
        let resolved_active_app = active_app
            .filter(|a| is_real_user_app(a))
            .map(String::from)
            .or_else(|| top_app.clone());

        serde_json::json!({
            "active_app": resolved_active_app,
            "today_minutes": today_min,
            "today_text": today_text,
            "week_minutes": week_min,
            "week_hours": week_hours,
            "week_start": week_start,
            "most_used": top_app,
            "most_used_week_minutes": top_mins,
            "most_used_minutes": top_mins,
            "week_game_minutes": week_game_min,
            "month_game_minutes": month_game_min,
            "game_minutes_week": week_game_min,
            "active_game_today_minutes": (active_game_today_sec / 60.0) as u64,
            "active_game_week_minutes": (active_game_week_sec / 60.0) as u64,
            "last_played_game": self.last_played_game,
            "last_played_at": self.last_played_at,
            "streak_days": self.streak_days(),
        })
    }
}

pub fn load_usage() -> UsageStore {
    let primary = usage_path();
    let bak = primary.with_extension("json.bak");
    let mut store = [primary, bak]
        .into_iter()
        .find_map(|p| {
            fs::read_to_string(&p)
                .ok()
                .and_then(|s| serde_json::from_str::<UsageStore>(s.trim_start_matches('\u{feff}')).ok())
                .filter(|u| !u.daily_history.is_empty() || !u.today_apps.is_empty() || !u.week_apps.is_empty())
        })
        .unwrap_or_default();
    store.ensure_buckets();
    store
}

pub fn save_usage(store: &UsageStore) {
    let path = usage_path();
    let bak = path.with_extension("json.bak");
    if let Ok(json) = serde_json::to_string_pretty(store) {
        let tmp = path.with_extension("json.tmp");
        if let Ok(mut f) = fs::File::create(&tmp) {
            use std::io::Write;
            if f.write_all(json.as_bytes()).is_ok() && f.sync_all().is_ok() {
                drop(f);
                if fs::rename(&tmp, &path).is_ok() {
                    let _ = fs::write(&bak, json.as_bytes());
                }
            }
        }
    }
}

pub fn load_queue() -> Vec<serde_json::Value> {
    fs::read_to_string(queue_path())
        .ok()
        .and_then(|s| serde_json::from_str::<Vec<serde_json::Value>>(&s).ok())
        .unwrap_or_default()
}

pub fn save_queue(q: &[serde_json::Value]) {
    let path = queue_path();
    if let Ok(json) = serde_json::to_string(q) {
        let _ = fs::write(&path, json);
    }
}

#[allow(dead_code)]
pub fn days_since_date(ymd: &str) -> i64 {
    if let Ok(d) = NaiveDate::parse_from_str(ymd, "%Y-%m-%d") {
        if let Some(dt) = Local.from_local_datetime(&d.and_hms_opt(0, 0, 0).unwrap()).single() {
            return (Local::now() - dt).num_days();
        }
    }
    0
}
