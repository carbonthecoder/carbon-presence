use crate::config::AppConfig;
use chrono::{Datelike, Local, Timelike};
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone)]
pub struct DiscordHistoryItem {
    pub kind: String,
    pub label: String,
}

#[derive(Debug, Clone)]
pub struct DiscordParsed {
    pub detail: String,
    pub state: String,
    pub channel_key: String,
    pub server_url: Option<String>,
}

#[derive(Default)]
pub struct DiscordTracker {
    pub was_afk: bool,
    pub returned_until: f64,
    pub last_minimized_at: f64,
    pub last_seen_title: String,
    pub last_coding_at: f64,
    pub history: Vec<DiscordHistoryItem>,
}

fn now_sec() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs_f64())
        .unwrap_or(0.0)
}

pub fn is_ignored_dc_title(raw: &str) -> bool {
    let low = raw.trim().to_lowercase();
    if low.is_empty()
        || matches!(
            low.as_str(),
            "discord" | "home" | "discord updater" | "updating discord" | "starting"
        )
    {
        return true;
    }
    let bad = [
        "discord.com/",
        "discordapp.com/",
        "http://",
        "https://",
        "app?_=",
        "updater",
    ];
    bad.iter().any(|tok| low.contains(tok))
}

fn hour_in_window(hour: u32, start_h: u32, end_h: u32) -> bool {
    if start_h == end_h {
        return true;
    }
    if start_h < end_h {
        hour >= start_h && hour < end_h
    } else {
        hour >= start_h || hour < end_h
    }
}

fn redact_keywords(text: &str, keywords: &[String]) -> String {
    let low = text.to_lowercase();
    for kw in keywords {
        let k = kw.trim().to_lowercase();
        if !k.is_empty() && low.contains(&k) {
            return "private".to_string();
        }
    }
    text.to_string()
}

fn strip_discord_suffix(title: &str) -> String {
    let mut s = title.trim().to_string();
    // Remove unread counter prefix like "(3) "
    if s.starts_with('(') {
        if let Some(idx) = s.find(") ") {
            if s[1..idx].chars().all(|c| c.is_ascii_digit()) {
                s = s[idx + 2..].trim().to_string();
            }
        }
    }
    for suf in [" - Discord", " — Discord", " | Discord"] {
        if s.ends_with(suf) {
            s = s[..s.len() - suf.len()].trim().to_string();
        }
    }
    if s.eq_ignore_ascii_case("discord") {
        return String::new();
    }
    s
}

impl DiscordTracker {
    pub fn record_history(&mut self, kind: &str, label: &str) {
        let lbl = label.trim();
        if is_ignored_dc_title(lbl) {
            return;
        }
        self.history
            .retain(|it| !(it.kind == kind && it.label.eq_ignore_ascii_case(lbl)));
        self.history.insert(
            0,
            DiscordHistoryItem {
                kind: kind.to_string(),
                label: lbl.to_string(),
            },
        );
        self.history.truncate(12);
    }

    pub fn update_return_flash(&mut self, idle_sec: f64) -> bool {
        let now = now_sec();
        if idle_sec >= 120.0 {
            self.was_afk = true;
        } else if idle_sec < 10.0 && self.was_afk {
            self.was_afk = false;
            self.returned_until = now + 10.0;
        }
        now < self.returned_until
    }

    pub fn parse(
        &mut self,
        raw_title: &str,
        cfg: &AppConfig,
        idle_sec: f64,
        in_vc: bool,
        music_playing: bool,
        is_fullscreen_other: bool,
    ) -> DiscordParsed {
        let now = now_sec();
        let dt = Local::now();
        let hour = dt.hour();
        let is_weekend = matches!(dt.weekday(), chrono::Weekday::Sat | chrono::Weekday::Sun)
            && cfg.discord_weekend;
        let is_late_night = (hour >= 23 || hour < 5) && cfg.discord_late_night;
        let is_idle = idle_sec >= cfg.discord_afk_sec as f64;
        let just_returned = cfg.discord_return_flash && self.update_return_flash(idle_sec);
        let post_coding = cfg.discord_post_coding_break && (now - self.last_coding_at) < 300.0;
        let safe_mode = cfg.discord_obs_safe_mode && is_fullscreen_other;
        let vc_music = in_vc && music_playing;

        let mut clean = strip_discord_suffix(raw_title);
        if clean.is_empty() && !self.last_seen_title.is_empty() {
            let hold = cfg.discord_minimized_hold_sec as f64;
            if now - self.last_minimized_at < hold {
                clean = self.last_seen_title.clone();
            }
        } else if !clean.is_empty() {
            self.last_seen_title = clean.clone();
            self.last_minimized_at = now;
        }

        let finish = |state: String, detail: String, key: &str, url: Option<String>| -> DiscordParsed {
            let sticky = cfg.discord_sticky_note.trim();
            let final_state = if !sticky.is_empty() && !safe_mode {
                format!("{state} · {sticky}")
            } else {
                state
            };
            DiscordParsed {
                detail: redact_keywords(&detail, &cfg.discord_keyword_redact),
                state: redact_keywords(&final_state, &cfg.discord_keyword_redact),
                channel_key: key.to_string(),
                server_url: url,
            }
        };

        // Channel | Server split
        if let Some((left_raw, right_raw)) = clean.split_once(" | ") {
            let left = left_raw.trim();
            let right = right_raw.trim();
            let (chan, raw_srv) = if right.starts_with('#') || !left.starts_with('#') {
                (right, left)
            } else {
                (left, right)
            };
            self.record_history("server", raw_srv);
            self.record_history("channel", chan);

            let srv_low = raw_srv.to_lowercase();
            let chan_low = chan.to_lowercase();
            let chan_plain = chan_low.trim_start_matches('#');

            let blocked = safe_mode
                || cfg
                    .blocked_discord_servers
                    .iter()
                    .any(|s| s.eq_ignore_ascii_case(&srv_low))
                || cfg
                    .blocked_discord_channels
                    .iter()
                    .any(|c| c.eq_ignore_ascii_case(&chan_low) || c.eq_ignore_ascii_case(chan_plain));

            if blocked {
                if in_vc {
                    let d = if vc_music {
                        cfg.line("vc_music_detail")
                    } else {
                        cfg.line("vc_detail")
                    };
                    return finish("Discord".to_string(), d, "vc", None);
                }
                return finish(
                    cfg.line("scrolling_state"),
                    cfg.line("scrolling_detail"),
                    "home",
                    None,
                );
            }

            let srv_name = cfg
                .discord_server_nicknames
                .iter()
                .find(|(k, _)| srv_low.contains(&k.to_lowercase()))
                .map(|(_, v)| v.clone())
                .unwrap_or_else(|| raw_srv.to_string());
            let srv_url = cfg
                .discord_server_links
                .iter()
                .find(|(k, _)| srv_low.contains(&k.to_lowercase()))
                .map(|(_, v)| v.clone());

            if in_vc {
                let d = if vc_music {
                    cfg.line("vc_music_detail")
                } else {
                    cfg.line("vc_detail")
                };
                return finish(format!("on {srv_name}"), d, &format!("vc:{srv_low}"), srv_url);
            }

            let prefix = if is_idle {
                cfg.line("afking_prefix")
            } else if just_returned {
                cfg.line("return_flash_prefix")
            } else if is_late_night {
                cfg.line("late_lurking_prefix")
            } else {
                cfg.line("lurking_prefix")
            };

            let chan_short: String = chan.chars().take(38).collect();
            return finish(
                format!("on {srv_name}"),
                format!("{prefix} {chan_short}"),
                &format!("ch:{srv_low}:{chan_low}"),
                srv_url,
            );
        }

        if in_vc {
            let d = if vc_music {
                cfg.line("vc_music_detail")
            } else {
                cfg.line("vc_detail")
            };
            return finish("Discord".to_string(), d, "vc", None);
        }

        let low = clean.to_lowercase();
        if clean.is_empty() || is_ignored_dc_title(&low) {
            if is_idle {
                return finish(cfg.line("afk_state"), cfg.line("afk_detail"), "afk", None);
            }
            if post_coding {
                return finish(
                    cfg.line("post_coding_state"),
                    cfg.line("post_coding_detail"),
                    "break",
                    None,
                );
            }
            if is_late_night {
                return finish(
                    cfg.line("late_night_state"),
                    cfg.line("late_night_detail"),
                    "night",
                    None,
                );
            }
            if is_weekend {
                return finish(
                    cfg.line("weekend_state"),
                    cfg.line("weekend_detail"),
                    "weekend",
                    None,
                );
            }
            return finish(
                cfg.line("scrolling_state"),
                cfg.line("scrolling_detail"),
                "home",
                None,
            );
        }

        match low.as_str() {
            "friends" => {
                return finish(cfg.line("friends_state"), cfg.line("friends_detail"), "friends", None);
            }
            "message requests" => {
                return finish(cfg.line("requests_state"), cfg.line("requests_detail"), "requests", None);
            }
            "nitro" | "shop" | "quests" => {
                return finish(cfg.line("shop_state"), cfg.line("shop_detail"), "shop", None);
            }
            "discover" | "server discovery" | "app directory" => {
                return finish(cfg.line("discover_state"), cfg.line("discover_detail"), "discover", None);
            }
            _ => {}
        }
        if low.contains("settings") {
            return finish(cfg.line("settings_state"), cfg.line("settings_detail"), "settings", None);
        }

        // DM handling
        let is_dm = clean.starts_with('@');
        let auto_mask = cfg.dm_auto_mask_enabled
            && hour_in_window(hour, cfg.dm_auto_mask_start, cfg.dm_auto_mask_end);
        let mask_all = safe_mode || cfg.mask_dms || cfg.dm_privacy_mode == "all" || auto_mask;

        if is_dm {
            let uname = clean.trim_start_matches('@').trim().to_lowercase();
            self.record_history("dm", &clean);
            let is_private_user = cfg
                .private_dm_users
                .iter()
                .any(|u| u.trim().trim_start_matches('@').eq_ignore_ascii_case(&uname));
            if mask_all || is_private_user {
                return finish(
                    cfg.line("masked_dm_state"),
                    cfg.line("masked_dm_detail"),
                    "dm:masked",
                    None,
                );
            }
            let alias = cfg
                .private_dm_aliases
                .iter()
                .find(|(k, _)| k.trim().trim_start_matches('@').eq_ignore_ascii_case(&uname))
                .map(|(_, v)| v.clone());
            let target = alias.unwrap_or_else(|| clean.clone());
            let prefix = cfg.line("dm_prefix");
            return finish("Discord".to_string(), format!("{prefix} {target}"), &format!("dm:{uname}"), None);
        }

        // Group DM fallback
        if clean.contains(',') {
            self.record_history("group", &clean);
            if mask_all {
                return finish(
                    cfg.line("masked_dm_state"),
                    cfg.line("masked_dm_detail"),
                    "group:masked",
                    None,
                );
            }
            let d = if is_idle {
                cfg.line("group_dm_afk_detail")
            } else {
                cfg.line("group_dm_detail")
            };
            return finish(cfg.line("group_dm_state"), d, "group", None);
        }

        self.record_history("dm", &clean);
        if mask_all {
            return finish(
                cfg.line("masked_dm_state"),
                cfg.line("masked_dm_detail"),
                "dm:masked",
                None,
            );
        }
        let prefix = cfg.line("dm_prefix");
        finish("Discord".to_string(), format!("{prefix} {clean}"), &format!("dm:{low}"), None)
    }
}
