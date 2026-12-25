use crate::config::{default_discord_lines, save_config, save_usage, APP_VERSION};
use crate::platform::os;
use crate::worker::{pair_with_code, SharedState};
use egui::{self, Color32, CornerRadius, Margin, RichText, Stroke, Vec2};
use egui_software_backend::SoftwareBackend;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

const BG: Color32 = Color32::from_rgb(5, 5, 5);
const CARD: Color32 = Color32::from_rgb(10, 10, 11);
const BORDER: Color32 = Color32::from_rgb(38, 38, 41);
const BORDER_HOVER: Color32 = Color32::from_rgb(82, 82, 91);
const TEXT: Color32 = Color32::from_rgb(245, 245, 245);
const MUTED: Color32 = Color32::from_rgb(140, 140, 146);
const DIM: Color32 = Color32::from_rgb(92, 92, 98);

#[derive(PartialEq, Eq, Clone, Copy)]
enum Tab {
    Overview,
    Discord,
    Apps,
    Pair,
}

pub struct CarbonApp {
    shared: Arc<SharedState>,
    tab: Tab,
    pair_code: String,
    pair_msg: String,
    new_app: String,
    new_dm_user: String,
    new_blocked_srv: String,
    new_blocked_ch: String,
    new_kw: String,
    start_hidden_done: bool,
    start_hidden: bool,
}

impl CarbonApp {
    pub fn new(ctx: &egui::Context, shared: Arc<SharedState>, start_hidden: bool) -> Self {
        ctx.set_theme(egui::Theme::Dark);
        let mut visuals = egui::Visuals::dark();
        visuals.panel_fill = BG;
        visuals.window_fill = BG;
        visuals.extreme_bg_color = Color32::from_rgb(14, 14, 16);
        visuals.faint_bg_color = Color32::from_rgb(18, 18, 20);
        visuals.override_text_color = Some(TEXT);
        visuals.widgets.noninteractive.bg_fill = CARD;
        visuals.widgets.noninteractive.bg_stroke = Stroke::new(1.0, BORDER);
        visuals.widgets.noninteractive.fg_stroke = Stroke::new(1.0, TEXT);
        visuals.widgets.inactive.bg_fill = Color32::from_rgb(18, 18, 20);
        visuals.widgets.inactive.bg_stroke = Stroke::new(1.0, BORDER);
        visuals.widgets.inactive.fg_stroke = Stroke::new(1.0, TEXT);
        visuals.widgets.hovered.bg_fill = Color32::from_rgb(28, 28, 32);
        visuals.widgets.hovered.bg_stroke = Stroke::new(1.0, BORDER_HOVER);
        visuals.widgets.hovered.fg_stroke = Stroke::new(1.0, TEXT);
        visuals.widgets.active.bg_fill = Color32::from_rgb(40, 40, 46);
        visuals.widgets.active.bg_stroke = Stroke::new(1.0, TEXT);
        visuals.widgets.active.fg_stroke = Stroke::new(1.0, TEXT);
        visuals.selection.bg_fill = Color32::from_rgb(245, 245, 245);
        visuals.selection.stroke = Stroke::new(1.0, Color32::from_rgb(10, 10, 10));
        ctx.set_visuals(visuals);

        let mut style = (*ctx.global_style()).clone();
        style.spacing.item_spacing = Vec2::new(8.0, 8.0);
        style.spacing.button_padding = Vec2::new(10.0, 6.0);
        ctx.set_global_style(style);

        Self {
            shared,
            tab: Tab::Overview,
            pair_code: String::new(),
            pair_msg: String::new(),
            new_app: String::new(),
            new_dm_user: String::new(),
            new_blocked_srv: String::new(),
            new_blocked_ch: String::new(),
            new_kw: String::new(),
            start_hidden_done: false,
            start_hidden,
        }
    }

    fn card<R>(ui: &mut egui::Ui, add: impl FnOnce(&mut egui::Ui) -> R) -> R {
        egui::Frame::new()
            .fill(CARD)
            .stroke(Stroke::new(1.0, BORDER))
            .corner_radius(CornerRadius::same(2))
            .inner_margin(Margin::same(12))
            .show(ui, add)
            .inner
    }

    fn fmt_duration(mins: u64) -> String {
        let h = mins / 60;
        let m = mins % 60;
        if h > 0 {
            format!("{h}h {m}m")
        } else {
            format!("{m}m")
        }
    }

    fn fmt_hms(sec: f64) -> String {
        let s = sec.max(0.0) as u64;
        format!("{:02}:{:02}", s / 60, s % 60)
    }

    fn fmt_uptime(sec: u64) -> String {
        let h = sec / 3600;
        let m = (sec % 3600) / 60;
        format!("{h}h {m}m")
    }

    fn draw_overview(&mut self, ui: &mut egui::Ui) {
        let snap = self.shared.snap.lock().unwrap().clone();
        let mut cfg = self.shared.cfg.lock().unwrap().clone();
        let mut changed = false;

        Self::card(ui, |ui| {
            ui.horizontal(|ui| {
                ui.label(RichText::new("■").color(if snap.last_ok { TEXT } else { DIM }).size(12.0));
                ui.label(RichText::new(snap.status.to_uppercase()).strong().size(13.0));
                ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                    if !snap.last_sync_hms.is_empty() {
                        ui.label(RichText::new(format!("synced {}", snap.last_sync_hms)).color(MUTED).monospace().size(11.0));
                    }
                });
            });
            ui.add_space(6.0);
            ui.columns(4, |cols| {
                let stats = [
                    ("CPU", format!("{:.0}%", snap.cpu_pct)),
                    ("RAM", format!("{:.0}%", snap.ram_pct)),
                    ("DISK", format!("{:.0}%", snap.disk_pct)),
                    (
                        "BAT",
                        format!("{}%{}", snap.battery_pct, if snap.charging { "+" } else { "" }),
                    ),
                ];
                for (i, (k, v)) in stats.into_iter().enumerate() {
                    cols[i].label(RichText::new(k).color(DIM).size(10.0).monospace());
                    cols[i].label(RichText::new(v).strong().size(14.0).monospace());
                }
            });
            ui.add_space(4.0);
            ui.label(
                RichText::new(format!(
                    "uptime {}  ·  queue {}  ·  state {}",
                    Self::fmt_uptime(snap.uptime_sec),
                    snap.queue_len,
                    snap.idle_state
                ))
                .color(MUTED)
                .size(11.0)
                .monospace(),
            );
        });

        ui.add_space(8.0);
        Self::card(ui, |ui| {
            ui.label(RichText::new("LIVE ACTIVITY").color(DIM).size(10.0).monospace());
            ui.add_space(4.0);
            let title = if !snap.workspace_app.is_empty() {
                snap.workspace_app.clone()
            } else if !snap.active_app.is_empty() {
                snap.active_app.clone()
            } else {
                "idle".to_string()
            };
            ui.label(RichText::new(title).strong().size(16.0));
            if !snap.workspace_detail.is_empty() {
                ui.label(RichText::new(&snap.workspace_detail).color(MUTED).size(12.0));
            }
            if let Some(ref g) = snap.game {
                ui.add_space(4.0);
                ui.label(RichText::new(format!("game: {g}")).color(TEXT).monospace().size(12.0));
            }
            if let Some(ref m) = snap.media {
                ui.add_space(4.0);
                let state = if m.playing { "playing" } else { "paused" };
                ui.label(
                    RichText::new(format!(
                        "{state}: {} - {}  [{}/{}]",
                        m.title,
                        m.artist,
                        Self::fmt_hms(m.position_sec),
                        Self::fmt_hms(m.duration_sec)
                    ))
                    .color(MUTED)
                    .size(12.0),
                );
            }
        });

        ui.add_space(8.0);
        Self::card(ui, |ui| {
            ui.label(RichText::new("SCREEN TIME & GAMING").color(DIM).size(10.0).monospace());
            ui.add_space(4.0);
            ui.horizontal(|ui| {
                ui.label(RichText::new(format!("today {}", Self::fmt_duration(snap.today_mins))).monospace().size(12.0));
                ui.label(RichText::new("·").color(DIM));
                ui.label(RichText::new(format!("week {}", Self::fmt_duration(snap.week_mins))).monospace().size(12.0));
                ui.label(RichText::new("·").color(DIM));
                ui.label(RichText::new(format!("games {} this week", Self::fmt_duration(snap.game_week_mins))).monospace().size(12.0));
            });
            if !snap.top_app.is_empty() {
                ui.label(RichText::new(format!("most used: {}", snap.top_app)).color(MUTED).size(11.0));
            }
            if !snap.last_played_game.is_empty() {
                ui.label(RichText::new(format!("last played: {}", snap.last_played_game)).color(MUTED).size(11.0));
            }
        });

        ui.add_space(8.0);
        Self::card(ui, |ui| {
            ui.label(RichText::new("CONTROLS").color(DIM).size(10.0).monospace());
            ui.add_space(4.0);
            changed |= ui.checkbox(&mut cfg.sync_enabled, "sync enabled").changed();
            ui.horizontal_wrapped(|ui| {
                changed |= ui.checkbox(&mut cfg.share_music, "music").changed();
                changed |= ui.checkbox(&mut cfg.share_watching, "video").changed();
                changed |= ui.checkbox(&mut cfg.auto_game_exe, "games").changed();
                changed |= ui.checkbox(&mut cfg.afk_idle, "idle detection").changed();
                if ui.checkbox(&mut cfg.start_with_windows, "start with os").changed() {
                    os::set_autostart(cfg.start_with_windows);
                    changed = true;
                }
            });
            ui.add_space(4.0);
            let now = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs_f64()).unwrap_or(0.0);
            let snoozed = cfg.snooze_until > now;
            if ui.button(if snoozed { "resume sync" } else { "snooze 30m" }).clicked() {
                cfg.snooze_until = if snoozed { 0.0 } else { now + 1800.0 };
                changed = true;
            }
        });

        if changed {
            save_config(&cfg);
            *self.shared.cfg.lock().unwrap() = cfg;
            self.shared.wake_now.store(true, Ordering::Relaxed);
        }
    }

    fn draw_discord(&mut self, ui: &mut egui::Ui) {
        let snap = self.shared.snap.lock().unwrap().clone();
        let mut cfg = self.shared.cfg.lock().unwrap().clone();
        let mut changed = false;

        Self::card(ui, |ui| {
            ui.label(RichText::new("DISCORD PRIVACY").color(DIM).size(10.0).monospace());
            ui.add_space(4.0);
            ui.horizontal_wrapped(|ui| {
                changed |= ui.checkbox(&mut cfg.hide_discord, "hide discord").changed();
                changed |= ui.checkbox(&mut cfg.mask_dms, "mask all dms").changed();
                changed |= ui.checkbox(&mut cfg.discord_obs_safe_mode, "safe mode (fullscreen)").changed();
                changed |= ui.checkbox(&mut cfg.discord_late_night, "late night lines").changed();
                changed |= ui.checkbox(&mut cfg.discord_weekend, "weekend lines").changed();
                changed |= ui.checkbox(&mut cfg.discord_return_flash, "return flash").changed();
                changed |= ui.checkbox(&mut cfg.discord_post_coding_break, "post-coding break").changed();
            });
            ui.add_space(4.0);
            ui.horizontal(|ui| {
                ui.label("sticky note:");
                changed |= ui.text_edit_singleline(&mut cfg.discord_sticky_note).changed();
            });
        });

        ui.add_space(8.0);
        Self::card(ui, |ui| {
            ui.label(RichText::new("RECENT HISTORY (CLICK TO HIDE)").color(DIM).size(10.0).monospace());
            ui.add_space(4.0);
            if snap.discord_history.is_empty() {
                ui.label(RichText::new("no discord titles captured yet").color(MUTED).size(11.0));
            } else {
                for item in &snap.discord_history {
                    let lbl = format!("[{}] {}", item.kind, item.label);
                    if ui.selectable_label(false, lbl).clicked() {
                        match item.kind.as_str() {
                            "dm" => {
                                let u = item.label.trim_start_matches('@').to_lowercase();
                                if !cfg.private_dm_users.iter().any(|x| x == &u) {
                                    cfg.private_dm_users.push(u);
                                    changed = true;
                                }
                            }
                            "server" => {
                                let s = item.label.to_lowercase();
                                if !cfg.blocked_discord_servers.iter().any(|x| x == &s) {
                                    cfg.blocked_discord_servers.push(s);
                                    changed = true;
                                }
                            }
                            "channel" => {
                                let c = item.label.to_lowercase();
                                if !cfg.blocked_discord_channels.iter().any(|x| x == &c) {
                                    cfg.blocked_discord_channels.push(c);
                                    changed = true;
                                }
                            }
                            _ => {}
                        }
                    }
                }
            }
        });

        ui.add_space(8.0);
        Self::card(ui, |ui| {
            ui.label(RichText::new("PRIVATE DM USERS / BLOCKED LISTS").color(DIM).size(10.0).monospace());
            ui.add_space(4.0);
            ui.horizontal(|ui| {
                ui.add(egui::TextEdit::singleline(&mut self.new_dm_user).hint_text("@username"));
                if ui.button("hide dm").clicked() && !self.new_dm_user.trim().is_empty() {
                    let u = self.new_dm_user.trim().trim_start_matches('@').to_lowercase();
                    if !cfg.private_dm_users.contains(&u) {
                        cfg.private_dm_users.push(u);
                        changed = true;
                    }
                    self.new_dm_user.clear();
                }
            });
            ui.horizontal_wrapped(|ui| {
                let mut remove_idx = None;
                for (i, u) in cfg.private_dm_users.iter().enumerate() {
                    if ui.small_button(format!("@{u} x")).clicked() {
                        remove_idx = Some(i);
                    }
                }
                if let Some(i) = remove_idx {
                    cfg.private_dm_users.remove(i);
                    changed = true;
                }
            });

            ui.horizontal(|ui| {
                ui.add(egui::TextEdit::singleline(&mut self.new_blocked_srv).hint_text("server name"));
                if ui.button("block server").clicked() && !self.new_blocked_srv.trim().is_empty() {
                    cfg.blocked_discord_servers.push(self.new_blocked_srv.trim().to_lowercase());
                    self.new_blocked_srv.clear();
                    changed = true;
                }
            });
            ui.horizontal(|ui| {
                ui.add(egui::TextEdit::singleline(&mut self.new_blocked_ch).hint_text("#channel"));
                if ui.button("block ch").clicked() && !self.new_blocked_ch.trim().is_empty() {
                    cfg.blocked_discord_channels.push(self.new_blocked_ch.trim().to_lowercase());
                    self.new_blocked_ch.clear();
                    changed = true;
                }
            });
            ui.horizontal(|ui| {
                ui.add(egui::TextEdit::singleline(&mut self.new_kw).hint_text("redact keyword"));
                if ui.button("add kw").clicked() && !self.new_kw.trim().is_empty() {
                    cfg.discord_keyword_redact.push(self.new_kw.trim().to_lowercase());
                    self.new_kw.clear();
                    changed = true;
                }
            });
        });

        ui.add_space(8.0);
        Self::card(ui, |ui| {
            ui.horizontal(|ui| {
                ui.label(RichText::new("CUSTOM STATUS LINES").color(DIM).size(10.0).monospace());
                ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                    if ui.small_button("reset defaults").clicked() {
                        cfg.discord_custom_lines = default_discord_lines();
                        changed = true;
                    }
                });
            });
            ui.add_space(4.0);
            let keys = [
                ("scrolling_detail", "home line"),
                ("afk_detail", "afk line"),
                ("late_night_detail", "late night"),
                ("weekend_detail", "weekend"),
                ("vc_detail", "in vc"),
                ("vc_music_detail", "vc + music"),
                ("lurking_prefix", "channel prefix"),
                ("afking_prefix", "afk prefix"),
                ("dm_prefix", "dm prefix"),
                ("masked_dm_detail", "masked dm"),
                ("friends_detail", "friends"),
                ("requests_detail", "requests"),
            ];
            for (k, label) in keys {
                ui.horizontal(|ui| {
                    ui.add_sized([110.0, 20.0], egui::Label::new(RichText::new(label).color(MUTED).size(11.0)));
                    let entry = cfg.discord_custom_lines.entry(k.to_string()).or_default();
                    changed |= ui.text_edit_singleline(entry).changed();
                });
            }
        });

        if changed {
            save_config(&cfg);
            *self.shared.cfg.lock().unwrap() = cfg;
            self.shared.wake_now.store(true, Ordering::Relaxed);
        }
    }

    fn draw_apps(&mut self, ui: &mut egui::Ui) {
        let snap = self.shared.snap.lock().unwrap().clone();
        let mut cfg = self.shared.cfg.lock().unwrap().clone();
        let mut changed = false;

        Self::card(ui, |ui| {
            ui.label(RichText::new("ALLOWED APPS").color(DIM).size(10.0).monospace());
            ui.add_space(4.0);
            ui.horizontal(|ui| {
                ui.add(egui::TextEdit::singleline(&mut self.new_app).hint_text("app.exe"));
                if ui.button("add").clicked() && !self.new_app.trim().is_empty() {
                    let a = self.new_app.trim().to_lowercase();
                    if !cfg.allowed_apps.contains(&a) {
                        cfg.allowed_apps.push(a);
                        cfg.allowed_apps.sort();
                        changed = true;
                    }
                    self.new_app.clear();
                }
            });
            ui.add_space(4.0);
            let mut remove_idx = None;
            for (i, a) in cfg.allowed_apps.iter().enumerate() {
                ui.horizontal(|ui| {
                    ui.label(RichText::new(a).monospace().size(12.0));
                    ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                        if ui.small_button("remove").clicked() {
                            remove_idx = Some(i);
                        }
                    });
                });
            }
            if let Some(i) = remove_idx {
                cfg.allowed_apps.remove(i);
                changed = true;
            }
        });

        ui.add_space(8.0);
        Self::card(ui, |ui| {
            ui.label(RichText::new("RUNNING PROCESSES").color(DIM).size(10.0).monospace());
            ui.add_space(4.0);
            for p in snap.running_apps.iter().take(25) {
                if !cfg.allowed_apps.contains(p) {
                    if ui.small_button(format!("+ {p}")).clicked() {
                        cfg.allowed_apps.push(p.clone());
                        cfg.allowed_apps.sort();
                        changed = true;
                    }
                }
            }
        });

        if changed {
            save_config(&cfg);
            *self.shared.cfg.lock().unwrap() = cfg;
        }
    }

    fn draw_pair(&mut self, ui: &mut egui::Ui) {
        let mut cfg = self.shared.cfg.lock().unwrap().clone();
        let mut changed = false;

        Self::card(ui, |ui| {
            ui.label(RichText::new("PAIR DEVICE").color(DIM).size(10.0).monospace());
            ui.add_space(4.0);
            ui.horizontal(|ui| {
                ui.add(egui::TextEdit::singleline(&mut self.pair_code).hint_text("6-digit code"));
                if ui.button("pair").clicked() {
                    match pair_with_code(&self.shared, &self.pair_code) {
                        Ok(msg) => {
                            self.pair_msg = msg;
                            self.pair_code.clear();
                            cfg = self.shared.cfg.lock().unwrap().clone();
                        }
                        Err(e) => {
                            self.pair_msg = e;
                        }
                    }
                }
            });
            if !self.pair_msg.is_empty() {
                ui.label(RichText::new(&self.pair_msg).color(MUTED).size(11.0));
            }
        });

        ui.add_space(8.0);
        Self::card(ui, |ui| {
            ui.label(RichText::new("HUB CONNECTION").color(DIM).size(10.0).monospace());
            ui.add_space(4.0);
            ui.label(RichText::new("ingest url").color(MUTED).size(11.0));
            changed |= ui.text_edit_singleline(&mut cfg.hub_url).changed();
            ui.add_space(4.0);
            ui.label(RichText::new("device token").color(MUTED).size(11.0));
            changed |= ui.add(egui::TextEdit::singleline(&mut cfg.token).password(true)).changed();
            ui.add_space(6.0);
            ui.label(
                RichText::new(format!("config: {}", crate::config::config_path().display()))
                    .color(DIM)
                    .size(10.0)
                    .monospace(),
            );
        });

        if changed {
            save_config(&cfg);
            *self.shared.cfg.lock().unwrap() = cfg;
            self.shared.wake_now.store(true, Ordering::Relaxed);
        }
    }
}

impl egui_software_backend::App for CarbonApp {
    fn ui(&mut self, ui: &mut egui::Ui, _backend: &mut SoftwareBackend) {
        let ctx = ui.ctx().clone();
        // Force dark theme every frame so system light mode never washes out text
        ctx.set_theme(egui::Theme::Dark);
        if self.start_hidden && !self.start_hidden_done {
            self.start_hidden_done = true;
            ctx.send_viewport_cmd(egui::ViewportCommand::Visible(false));
        }

        if ctx.input(|i| i.viewport().close_requested()) {
            #[cfg(windows)]
            {
                ctx.send_viewport_cmd(egui::ViewportCommand::CancelClose);
                ctx.send_viewport_cmd(egui::ViewportCommand::Visible(false));
            }
            #[cfg(not(windows))]
            {
                self.shared.stop.store(true, Ordering::Relaxed);
                let u = self.shared.usage.lock().unwrap().clone();
                save_usage(&u);
            }
        }

        egui::TopBottomPanel::top("header")
            .frame(
                egui::Frame::new()
                    .fill(BG)
                    .inner_margin(Margin::symmetric(14, 10))
                    .stroke(Stroke::new(1.0, BORDER)),
            )
            .show_inside(ui, |ui| {
                ui.horizontal(|ui| {
                    ui.label(RichText::new("■").color(TEXT).size(13.0));
                    ui.label(RichText::new("carbon presence").strong().size(15.0));
                    ui.label(RichText::new(format!("v{APP_VERSION}")).color(DIM).monospace().size(11.0));
                    ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                        for (t, label) in [
                            (Tab::Pair, "pair"),
                            (Tab::Apps, "apps"),
                            (Tab::Discord, "discord"),
                            (Tab::Overview, "overview"),
                        ] {
                            let active = self.tab == t;
                            if ui
                                .selectable_label(active, RichText::new(label).monospace().size(11.5))
                                .clicked()
                            {
                                self.tab = t;
                            }
                        }
                    });
                });
            });

        egui::CentralPanel::default()
            .frame(egui::Frame::new().fill(BG).inner_margin(Margin::same(14)))
            .show_inside(ui, |ui| {
                egui::ScrollArea::vertical().show(ui, |ui| match self.tab {
                    Tab::Overview => self.draw_overview(ui),
                    Tab::Discord => self.draw_discord(ui),
                    Tab::Apps => self.draw_apps(ui),
                    Tab::Pair => self.draw_pair(ui),
                });
            });
    }
}

impl Drop for CarbonApp {
    fn drop(&mut self) {
        self.shared.stop.store(true, Ordering::Relaxed);
        let u = self.shared.usage.lock().unwrap().clone();
        save_usage(&u);
    }
}
