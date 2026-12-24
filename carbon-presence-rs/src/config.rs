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
pub struct UsageStore {
    pub week_start: String,
    pub today_date: String,
    pub today_seconds: f64,
    pub week_seconds: f64,
    pub today_apps: HashMap<String, f64>,
    pub week_apps: HashMap<String, f64>,
    pub week_games: HashMap<String, f64>,
    pub last_played_game: Option<String>,
    pub last_played_at: Option<String>,
    #[serde(flatten)]
    pub extra: HashMap<String, serde_json::Value>,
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

impl UsageStore {
    pub fn ensure_buckets(&mut self) {
        let week = current_week_start_sunday();
        let today = today_ymd();
        if self.week_start != week {
            self.week_start = week;
            self.week_seconds = 0.0;
            self.week_apps.clear();
            self.week_games.clear();
        }
        if self.today_date != today {
            self.today_date = today;
            self.today_seconds = 0.0;
            self.today_apps.clear();
        }
    }

    pub fn tick(&mut self, dt_sec: f64, active_app: Option<&str>, active_game: Option<&str>, is_idle: bool) {
        self.ensure_buckets();
        let clamped = dt_sec.clamp(0.0, 15.0);
        if !is_idle {
            self.today_seconds += clamped;
            self.week_seconds += clamped;
            if let Some(app) = active_app {
                if !app.is_empty() {
                    *self.today_apps.entry(app.to_string()).or_insert(0.0) += clamped;
                    *self.week_apps.entry(app.to_string()).or_insert(0.0) += clamped;
                }
            }
        }
        if let Some(game) = active_game {
            if !game.is_empty() {
                *self.week_games.entry(game.to_string()).or_insert(0.0) += clamped;
                self.last_played_game = Some(game.to_string());
                self.last_played_at = Some(chrono::Utc::now().to_rfc3339());
            }
        }
    }

    pub fn top_app_week(&self) -> (Option<String>, u64) {
        self.week_apps
            .iter()
            .max_by(|a, b| a.1.total_cmp(b.1))
            .map(|(k, v)| (Some(k.clone()), (*v / 60.0) as u64))
            .unwrap_or((None, 0))
    }

    pub fn to_screen_time_json(&self, active_app: Option<&str>) -> serde_json::Value {
        let (top_app, top_mins) = self.top_app_week();
        let mut game_minutes_week: u64 = 0;
        for v in self.week_games.values() {
            game_minutes_week += (*v / 60.0) as u64;
        }
        serde_json::json!({
            "active_app": active_app,
            "today_minutes": (self.today_seconds / 60.0) as u64,
            "week_minutes": (self.week_seconds / 60.0) as u64,
            "week_start": self.week_start,
            "most_used": top_app,
            "most_used_minutes": top_mins,
            "game_minutes_week": game_minutes_week,
            "last_played_game": self.last_played_game,
            "last_played_at": self.last_played_at,
        })
    }
}

pub fn load_usage() -> UsageStore {
    let mut store = fs::read_to_string(usage_path())
        .ok()
        .and_then(|s| serde_json::from_str::<UsageStore>(&s).ok())
        .unwrap_or_default();
    store.ensure_buckets();
    store
}

pub fn save_usage(store: &UsageStore) {
    let path = usage_path();
    if let Ok(json) = serde_json::to_string_pretty(store) {
        let tmp = path.with_extension("json.tmp");
        if fs::write(&tmp, json).is_ok() {
            let _ = fs::rename(&tmp, &path);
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
