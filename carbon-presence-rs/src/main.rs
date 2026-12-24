#![cfg_attr(target_os = "windows", windows_subsystem = "windows")]

mod config;
mod discord;
mod platform;
mod ui;
mod worker;

use crate::config::load_config;
use crate::platform::os;
use crate::ui::CarbonApp;
use crate::worker::{spawn_worker, SharedState};
use eframe::egui;
use std::sync::Arc;

#[cfg(windows)]
fn setup_tray(shared: Arc<SharedState>, ctx: egui::Context) -> Option<tray_icon::TrayIcon> {
    use std::sync::atomic::Ordering;
    use tray_icon::menu::{Menu, MenuEvent, MenuItem};
    use tray_icon::{Icon, MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};

    // Monochrome 16x16 square icon (white ring on dark bg)
    let size: usize = 16;
    let mut rgba = Vec::with_capacity(size * size * 4);
    for y in 0..size {
        for x in 0..size {
            let border = x == 1 || x == size - 2 || y == 1 || y == size - 2;
            let dot = (6..10).contains(&x) && (6..10).contains(&y);
            if border || dot {
                rgba.extend_from_slice(&[245, 245, 245, 255]);
            } else {
                rgba.extend_from_slice(&[10, 10, 11, 255]);
            }
        }
    }
    let icon = Icon::from_rgba(rgba, size as u32, size as u32).ok()?;
    let menu = Menu::new();
    let item_open = MenuItem::new("Open Carbon Presence", true, None);
    let item_mask = MenuItem::new("Toggle Mask DMs", true, None);
    let item_hide_dc = MenuItem::new("Toggle Hide Discord", true, None);
    let item_quit = MenuItem::new("Quit", true, None);
    let _ = menu.append(&item_open);
    let _ = menu.append(&item_mask);
    let _ = menu.append(&item_hide_dc);
    let _ = menu.append(&item_quit);

    let id_open = item_open.id().clone();
    let id_mask = item_mask.id().clone();
    let id_hide = item_hide_dc.id().clone();
    let id_quit = item_quit.id().clone();

    let tray = TrayIconBuilder::new()
        .with_tooltip("Carbon Presence")
        .with_menu(Box::new(menu))
        .with_icon(icon)
        .build()
        .ok()?;

    std::thread::spawn(move || loop {
        if shared.stop.load(Ordering::Relaxed) {
            break;
        }
        if let Ok(ev) = TrayIconEvent::receiver().try_recv() {
            if matches!(
                ev,
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                } | TrayIconEvent::DoubleClick { .. }
            ) {
                ctx.send_viewport_cmd(egui::ViewportCommand::Visible(true));
                ctx.send_viewport_cmd(egui::ViewportCommand::Focus);
                ctx.request_repaint();
            }
        }
        if let Ok(ev) = MenuEvent::receiver().try_recv() {
            if ev.id == id_open {
                ctx.send_viewport_cmd(egui::ViewportCommand::Visible(true));
                ctx.send_viewport_cmd(egui::ViewportCommand::Focus);
                ctx.request_repaint();
            } else if ev.id == id_mask {
                let mut cfg = shared.cfg.lock().unwrap().clone();
                cfg.mask_dms = !cfg.mask_dms;
                cfg.dm_privacy_mode = if cfg.mask_dms {
                    "all".to_string()
                } else {
                    "off".to_string()
                };
                config::save_config(&cfg);
                *shared.cfg.lock().unwrap() = cfg;
                shared.wake_now.store(true, Ordering::Relaxed);
            } else if ev.id == id_hide {
                let mut cfg = shared.cfg.lock().unwrap().clone();
                cfg.hide_discord = !cfg.hide_discord;
                config::save_config(&cfg);
                *shared.cfg.lock().unwrap() = cfg;
                shared.wake_now.store(true, Ordering::Relaxed);
            } else if ev.id == id_quit {
                shared.stop.store(true, Ordering::Relaxed);
                let u = shared.usage.lock().unwrap().clone();
                config::save_usage(&u);
                std::process::exit(0);
            }
        }
        std::thread::sleep(std::time::Duration::from_millis(50));
    });

    Some(tray)
}

fn main() {
    if !os::acquire_single_instance() {
        return;
    }
    let start_hidden = std::env::args().any(|a| a == "--minimized");
    let cfg = load_config();
    if cfg.start_with_windows {
        os::set_autostart(true);
    }
    let shared = SharedState::new(cfg);

    #[cfg(windows)]
    let (hw_accel, wgpu_options) = {
        use eframe::egui_wgpu::{WgpuConfiguration, WgpuSetup, WgpuSetupCreateNew};
        use eframe::wgpu::{Backends, DeviceType, Instance, InstanceDescriptor, PowerPreference};

        let mut log = String::new();
        let inst = Instance::new(InstanceDescriptor {
            backends: Backends::DX12 | Backends::VULKAN | Backends::GL,
            ..Default::default()
        });
        let adapters = inst.enumerate_adapters(Backends::DX12 | Backends::VULKAN | Backends::GL);
        let mut has_hw = false;
        for a in &adapters {
            let info = a.get_info();
            log.push_str(&format!("{:?} | {:?} | {}\n", info.backend, info.device_type, info.name));
            if matches!(info.device_type, DeviceType::DiscreteGpu | DeviceType::IntegratedGpu)
                && !info.name.to_lowercase().contains("hd graphics 3000")
                && !info.name.to_lowercase().contains("basic render")
            {
                has_hw = true;
            }
        }
        if !has_hw {
            log.push_str("-> forcing DX12 WARP software adapter (HardwareAcceleration::Off)\n");
        }
        let _ = std::fs::write(config::data_dir().join("rust_gpu.log"), &log);

        let mut setup = WgpuSetupCreateNew::without_display_handle();
        if has_hw {
            setup.instance_descriptor.backends = Backends::DX12 | Backends::VULKAN;
            setup.power_preference = PowerPreference::LowPower;
            (
                eframe::HardwareAcceleration::Preferred,
                WgpuConfiguration {
                    wgpu_setup: WgpuSetup::CreateNew(setup),
                    ..Default::default()
                },
            )
        } else {
            setup.instance_descriptor.backends = Backends::DX12;
            setup.power_preference = PowerPreference::None;
            (
                eframe::HardwareAcceleration::Off,
                WgpuConfiguration {
                    wgpu_setup: WgpuSetup::CreateNew(setup),
                    ..Default::default()
                },
            )
        }
    };

    #[cfg(not(windows))]
    let (hw_accel, wgpu_options) = (
        eframe::HardwareAcceleration::Preferred,
        eframe::egui_wgpu::WgpuConfiguration::default(),
    );

    let options = eframe::NativeOptions {
        viewport: egui::ViewportBuilder::default()
            .with_title("Carbon Presence")
            .with_inner_size([640.0, 760.0])
            .with_min_inner_size([520.0, 600.0]),
        hardware_acceleration: hw_accel,
        wgpu_options,
        ..Default::default()
    };

    let res = eframe::run_native(
        "Carbon Presence",
        options,
        Box::new(move |cc| {
            #[cfg(windows)]
            let _tray = setup_tray(Arc::clone(&shared), cc.egui_ctx.clone());
            // Keep tray handle alive by leaking once for process lifetime
            #[cfg(windows)]
            if let Some(t) = _tray {
                std::mem::forget(t);
            }
            spawn_worker(Arc::clone(&shared), Some(cc.egui_ctx.clone()));
            Ok(Box::new(CarbonApp::new(cc, shared, start_hidden)))
        }),
    );

    if let Err(e) = res {
        let log_path = config::data_dir().join("rust_error.log");
        let _ = std::fs::write(&log_path, format!("{e}\n"));
        std::process::exit(1);
    }
}
