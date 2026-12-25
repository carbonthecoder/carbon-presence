use serde::Serialize;

#[derive(Debug, Clone, Default, Serialize)]
pub struct MediaInfo {
    pub title: String,
    pub artist: String,
    pub album: String,
    pub app: String,
    pub playing: bool,
    pub position_sec: f64,
    pub duration_sec: f64,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct BatteryInfo {
    pub percent: u8,
    pub charging: bool,
}

#[derive(Debug, Clone, Default)]
pub struct ForegroundWindow {
    pub title: String,
    pub exe: String,
    pub is_fullscreen: bool,
}

#[cfg(windows)]
pub mod os {
    use super::{BatteryInfo, ForegroundWindow, MediaInfo};
    use std::ffi::OsString;
    use std::os::windows::ffi::OsStringExt;
    use windows::core::PWSTR;
    use windows::Media::Control::{
        GlobalSystemMediaTransportControlsSessionManager,
        GlobalSystemMediaTransportControlsSessionPlaybackStatus,
    };
    use windows::Win32::Foundation::{CloseHandle, BOOL, HWND, LPARAM, RECT};
    use windows::Win32::System::Power::{GetSystemPowerStatus, SYSTEM_POWER_STATUS};
    use windows::Win32::System::SystemInformation::GetTickCount;
    use windows::Win32::System::Threading::{
        CreateMutexW, OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
        PROCESS_QUERY_LIMITED_INFORMATION,
    };
    use windows::Win32::Foundation::{GetLastError, ERROR_ALREADY_EXISTS};
    use windows::Win32::UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO};
    use windows::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetForegroundWindow, GetSystemMetrics, GetWindowRect, GetWindowTextLengthW,
        GetWindowTextW, GetWindowThreadProcessId, IsWindowVisible, SM_CXSCREEN, SM_CYSCREEN,
    };

    fn read_hwnd_title(hwnd: HWND) -> String {
        unsafe {
            let len = GetWindowTextLengthW(hwnd);
            if len <= 0 {
                return String::new();
            }
            let mut buf = vec![0u16; (len + 1) as usize];
            let read = GetWindowTextW(hwnd, &mut buf);
            if read <= 0 {
                return String::new();
            }
            OsString::from_wide(&buf[..read as usize])
                .to_string_lossy()
                .trim()
                .to_string()
        }
    }

    fn exe_name_for_pid(pid: u32) -> String {
        if pid == 0 {
            return String::new();
        }
        unsafe {
            let Ok(handle) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else {
                return String::new();
            };
            let mut buf = vec![0u16; 512];
            let mut size = buf.len() as u32;
            let ok = QueryFullProcessImageNameW(
                handle,
                PROCESS_NAME_WIN32,
                PWSTR(buf.as_mut_ptr()),
                &mut size,
            )
            .is_ok();
            let _ = CloseHandle(handle);
            if !ok || size == 0 {
                return String::new();
            }
            let full = OsString::from_wide(&buf[..size as usize])
                .to_string_lossy()
                .to_string();
            full.rsplit(['\\', '/'])
                .next()
                .unwrap_or("")
                .to_lowercase()
        }
    }

    pub fn foreground_window() -> ForegroundWindow {
        unsafe {
            let hwnd = GetForegroundWindow();
            if hwnd.0.is_null() {
                return ForegroundWindow::default();
            }
            let title = read_hwnd_title(hwnd);
            let mut pid: u32 = 0;
            GetWindowThreadProcessId(hwnd, Some(&mut pid));
            let exe = exe_name_for_pid(pid);

            let mut rect = RECT::default();
            let mut is_fullscreen = false;
            if GetWindowRect(hwnd, &mut rect).is_ok() {
                let sw = GetSystemMetrics(SM_CXSCREEN);
                let sh = GetSystemMetrics(SM_CYSCREEN);
                if sw > 0
                    && sh > 0
                    && rect.left <= 0
                    && rect.top <= 0
                    && rect.right >= sw
                    && rect.bottom >= sh
                    && !matches!(
                        exe.as_str(),
                        "explorer.exe" | "discord.exe" | "searchhost.exe" | "shellexperiencehost.exe"
                    )
                {
                    is_fullscreen = true;
                }
            }
            ForegroundWindow {
                title,
                exe,
                is_fullscreen,
            }
        }
    }

    pub fn find_discord_title() -> Option<String> {
        unsafe extern "system" fn enum_cb(hwnd: HWND, lparam: LPARAM) -> BOOL {
            if !IsWindowVisible(hwnd).as_bool() {
                return BOOL(1);
            }
            let mut pid: u32 = 0;
            GetWindowThreadProcessId(hwnd, Some(&mut pid));
            let exe = exe_name_for_pid(pid);
            if exe == "discord.exe" || exe == "discordcanary.exe" || exe == "discordptb.exe" {
                let title = read_hwnd_title(hwnd);
                if !title.is_empty() && !title.eq_ignore_ascii_case("discord updater") {
                    let out = &mut *(lparam.0 as *mut Option<String>);
                    *out = Some(title);
                    return BOOL(0);
                }
            }
            BOOL(1)
        }
        let mut found: Option<String> = None;
        unsafe {
            let _ = EnumWindows(Some(enum_cb), LPARAM(&mut found as *mut _ as isize));
        }
        found
    }

    pub fn idle_seconds() -> f64 {
        unsafe {
            let mut lii = LASTINPUTINFO {
                cbSize: std::mem::size_of::<LASTINPUTINFO>() as u32,
                dwTime: 0,
            };
            if GetLastInputInfo(&mut lii).as_bool() {
                let elapsed_ms = GetTickCount().wrapping_sub(lii.dwTime);
                elapsed_ms as f64 / 1000.0
            } else {
                0.0
            }
        }
    }

    pub fn battery_info() -> BatteryInfo {
        unsafe {
            let mut sps = SYSTEM_POWER_STATUS::default();
            if GetSystemPowerStatus(&mut sps).is_ok() {
                let pct = if sps.BatteryLifePercent <= 100 {
                    sps.BatteryLifePercent
                } else {
                    100
                };
                let charging = sps.ACLineStatus == 1;
                BatteryInfo {
                    percent: pct,
                    charging,
                }
            } else {
                BatteryInfo {
                    percent: 100,
                    charging: true,
                }
            }
        }
    }

    pub fn poll_media() -> Option<MediaInfo> {
        let mgr = GlobalSystemMediaTransportControlsSessionManager::RequestAsync()
            .ok()?
            .get()
            .ok()?;
        let session = mgr.GetCurrentSession().ok()?;
        let info = session.GetPlaybackInfo().ok()?;
        let status = info.PlaybackStatus().ok()?;
        let playing = status == GlobalSystemMediaTransportControlsSessionPlaybackStatus::Playing;
        let paused = status == GlobalSystemMediaTransportControlsSessionPlaybackStatus::Paused;
        if !playing && !paused {
            return None;
        }
        let props = session.TryGetMediaPropertiesAsync().ok()?.get().ok()?;
        let title = props.Title().ok()?.to_string();
        if title.trim().is_empty() {
            return None;
        }
        let artist = props.Artist().ok().map(|s| s.to_string()).unwrap_or_default();
        let album = props
            .AlbumTitle()
            .ok()
            .map(|s| s.to_string())
            .unwrap_or_default();
        let app = session
            .SourceAppUserModelId()
            .ok()
            .map(|s| s.to_string())
            .unwrap_or_default();
        let (position_sec, duration_sec) = session
            .GetTimelineProperties()
            .ok()
            .map(|tl| {
                let pos = tl.Position().map(|d| d.Duration as f64 / 10_000_000.0).unwrap_or(0.0);
                let end = tl.EndTime().map(|d| d.Duration as f64 / 10_000_000.0).unwrap_or(0.0);
                (pos.max(0.0), end.max(0.0))
            })
            .unwrap_or((0.0, 0.0));

        Some(MediaInfo {
            title,
            artist,
            album,
            app,
            playing,
            position_sec,
            duration_sec,
        })
    }

    pub fn acquire_single_instance() -> bool {
        unsafe {
            let _handle = CreateMutexW(None, false, windows::core::w!("Local\\CarbonPresenceRustV3"));
            GetLastError() != ERROR_ALREADY_EXISTS
        }
    }

    pub fn set_autostart(enabled: bool) {
        use winreg::enums::HKEY_CURRENT_USER;
        use winreg::RegKey;
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        if let Ok((key, _)) =
            hkcu.create_subkey("Software\\Microsoft\\Windows\\CurrentVersion\\Run")
        {
            if enabled {
                if let Ok(exe) = std::env::current_exe() {
                    let cmd = format!("\"{}\" --minimized", exe.display());
                    let _ = key.set_value("CarbonPresence", &cmd);
                }
            } else {
                let _ = key.delete_value("CarbonPresence");
            }
        }
    }
}

#[cfg(not(windows))]
pub mod os {
    use super::{BatteryInfo, ForegroundWindow, MediaInfo};
    use std::process::Command;

    fn run_cmd(bin: &str, args: &[&str]) -> Option<String> {
        let out = Command::new(bin).args(args).output().ok()?;
        if !out.status.success() {
            return None;
        }
        let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if s.is_empty() {
            None
        } else {
            Some(s)
        }
    }

    pub fn foreground_window() -> ForegroundWindow {
        let title = run_cmd("xdotool", &["getactivewindow", "getwindowname"]).unwrap_or_default();
        let exe = run_cmd("xdotool", &["getactivewindow", "getwindowclassname"])
            .unwrap_or_default()
            .to_lowercase();
        ForegroundWindow {
            title,
            exe,
            is_fullscreen: false,
        }
    }

    pub fn find_discord_title() -> Option<String> {
        let fg = foreground_window();
        if fg.exe.contains("discord") {
            return Some(fg.title);
        }
        let out = run_cmd("wmctrl", &["-l"])?;
        for line in out.lines() {
            let low = line.to_lowercase();
            if low.contains(" - discord") || low.contains(" — discord") {
                let parts: Vec<&str> = line.splitn(4, char::is_whitespace).collect();
                if parts.len() == 4 {
                    return Some(parts[3].trim().to_string());
                }
            }
        }
        None
    }

    pub fn idle_seconds() -> f64 {
        run_cmd("xprintidle", &[])
            .and_then(|s| s.parse::<f64>().ok())
            .map(|ms| ms / 1000.0)
            .unwrap_or(0.0)
    }

    pub fn battery_info() -> BatteryInfo {
        for base in ["/sys/class/power_supply/BAT0", "/sys/class/power_supply/BAT1"] {
            if let Ok(cap) = std::fs::read_to_string(format!("{base}/capacity")) {
                let pct = cap.trim().parse::<u8>().unwrap_or(100);
                let charging = std::fs::read_to_string(format!("{base}/status"))
                    .map(|s| s.trim().eq_ignore_ascii_case("charging") || s.trim().eq_ignore_ascii_case("full"))
                    .unwrap_or(false);
                return BatteryInfo {
                    percent: pct,
                    charging,
                };
            }
        }
        BatteryInfo {
            percent: 100,
            charging: true,
        }
    }

    pub fn poll_media() -> Option<MediaInfo> {
        let status = run_cmd("playerctl", &["status"])?;
        let playing = status.eq_ignore_ascii_case("playing");
        let meta = run_cmd(
            "playerctl",
            &[
                "metadata",
                "--format",
                "{{title}}\t{{artist}}\t{{album}}\t{{playerName}}\t{{position}}\t{{mpris:length}}",
            ],
        )?;
        let cols: Vec<&str> = meta.split('\t').collect();
        let title = cols.first().copied().unwrap_or("").trim().to_string();
        if title.is_empty() {
            return None;
        }
        let pos = cols
            .get(4)
            .and_then(|s| s.parse::<f64>().ok())
            .map(|us| us / 1_000_000.0)
            .unwrap_or(0.0);
        let dur = cols
            .get(5)
            .and_then(|s| s.parse::<f64>().ok())
            .map(|us| us / 1_000_000.0)
            .unwrap_or(0.0);
        Some(MediaInfo {
            title,
            artist: cols.get(1).copied().unwrap_or("").to_string(),
            album: cols.get(2).copied().unwrap_or("").to_string(),
            app: cols.get(3).copied().unwrap_or("").to_string(),
            playing,
            position_sec: pos.max(0.0),
            duration_sec: dur.max(0.0),
        })
    }

    pub fn acquire_single_instance() -> bool {
        true
    }

    pub fn set_autostart(enabled: bool) {
        let Some(home) = std::env::var_os("HOME").map(std::path::PathBuf::from) else {
            return;
        };
        let path = home.join(".config/autostart/carbon-presence.desktop");
        if enabled {
            if let Ok(exe) = std::env::current_exe() {
                let _ = std::fs::create_dir_all(path.parent().unwrap());
                let content = format!(
                    "[Desktop Entry]\nType=Application\nName=Carbon Presence\nExec=\"{}\" --minimized\nX-GNOME-Autostart-enabled=true\n",
                    exe.display()
                );
                let _ = std::fs::write(path, content);
            }
        } else {
            let _ = std::fs::remove_file(path);
        }
    }
}
