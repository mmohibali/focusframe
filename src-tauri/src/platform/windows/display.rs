use crate::capture::targets::{
    CaptureRegion, CaptureTargetConfig, CaptureTargetsSnapshot, MonitorInfo, ResolvedCaptureRegion,
    WindowTargetInfo,
};
use std::ffi::c_void;
use std::mem::size_of;
use sysinfo::{Pid, ProcessesToUpdate, System};
use windows_sys::Win32::Foundation::{BOOL, HWND, LPARAM, RECT};
use windows_sys::Win32::Graphics::Dwm::DwmGetWindowAttribute;
use windows_sys::Win32::Graphics::Gdi::{
    EnumDisplayMonitors, GetMonitorInfoW, HDC, HMONITOR, MONITORINFO,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GetWindow, GetWindowRect, GetWindowTextLengthW, GetWindowTextW,
    GetWindowThreadProcessId, IsIconic, IsWindowVisible, GW_OWNER,
};

const MONITORINFOF_PRIMARY: u32 = 1;
const DWMWA_EXTENDED_FRAME_BOUNDS: u32 = 9;

struct RawMonitor {
    x: i32,
    y: i32,
    width: i32,
    height: i32,
    is_primary: bool,
}

unsafe extern "system" fn enum_monitors_cb(
    hmonitor: HMONITOR,
    _hdc: HDC,
    _rect: *mut RECT,
    lparam: LPARAM,
) -> BOOL {
    unsafe {
        let mut info = MONITORINFO {
            cbSize: size_of::<MONITORINFO>() as u32,
            rcMonitor: RECT {
                left: 0,
                top: 0,
                right: 0,
                bottom: 0,
            },
            rcWork: RECT {
                left: 0,
                top: 0,
                right: 0,
                bottom: 0,
            },
            dwFlags: 0,
        };

        if GetMonitorInfoW(hmonitor, &mut info) != 0 {
            let r = info.rcMonitor;
            let list = &mut *(lparam as *mut Vec<RawMonitor>);
            list.push(RawMonitor {
                x: r.left,
                y: r.top,
                width: r.right - r.left,
                height: r.bottom - r.top,
                is_primary: (info.dwFlags & MONITORINFOF_PRIMARY) != 0,
            });
        }
        1
    }
}

pub fn enumerate_monitors() -> Vec<MonitorInfo> {
    let mut raw: Vec<RawMonitor> = Vec::new();
    unsafe {
        EnumDisplayMonitors(
            std::ptr::null_mut(),
            std::ptr::null(),
            Some(enum_monitors_cb),
            &mut raw as *mut Vec<RawMonitor> as LPARAM,
        );
    }

    // Place primary display first so index 0 matches DXGI output_idx=0
    raw.sort_by_key(|m| (!m.is_primary, m.x, m.y));

    raw.into_iter()
        .enumerate()
        .map(|(index, m)| {
            let tag = if m.is_primary { "Primary" } else { "Secondary" };
            MonitorInfo {
                index,
                name: format!("Display {} — {}×{} ({})", index + 1, m.width, m.height, tag),
                x: m.x,
                y: m.y,
                width: m.width,
                height: m.height,
                is_primary: m.is_primary,
            }
        })
        .collect()
}

fn get_accurate_window_rect(hwnd: HWND) -> Option<RECT> {
    unsafe {
        let mut rect = RECT {
            left: 0,
            top: 0,
            right: 0,
            bottom: 0,
        };
        // Prefer DWM extended frame bounds to exclude invisible Windows drop-shadow borders
        let hr = DwmGetWindowAttribute(
            hwnd,
            DWMWA_EXTENDED_FRAME_BOUNDS,
            &mut rect as *mut RECT as *mut c_void,
            size_of::<RECT>() as u32,
        );
        if hr == 0 && rect.right > rect.left && rect.bottom > rect.top {
            return Some(rect);
        }
        if GetWindowRect(hwnd, &mut rect) != 0 && rect.right > rect.left && rect.bottom > rect.top {
            return Some(rect);
        }
        None
    }
}

struct RawWindow {
    hwnd: isize,
    pid: u32,
    title: String,
    rect: RECT,
}

unsafe extern "system" fn enum_capture_windows_cb(hwnd: HWND, lparam: LPARAM) -> BOOL {
    unsafe {
        if IsWindowVisible(hwnd) == 0 || IsIconic(hwnd) != 0 {
            return 1;
        }
        if !GetWindow(hwnd, GW_OWNER).is_null() {
            return 1;
        }

        let len = GetWindowTextLengthW(hwnd);
        if len <= 0 {
            return 1;
        }

        let mut buf = vec![0u16; (len + 1) as usize];
        let copied = GetWindowTextW(hwnd, buf.as_mut_ptr(), buf.len() as i32);
        if copied <= 0 {
            return 1;
        }

        let title = String::from_utf16_lossy(&buf[..copied as usize])
            .trim()
            .to_string();
        if title.is_empty() || title == "Program Manager" {
            return 1;
        }

        let Some(rect) = get_accurate_window_rect(hwnd) else {
            return 1;
        };
        if (rect.right - rect.left) < 120 || (rect.bottom - rect.top) < 80 {
            return 1;
        }

        let mut pid: u32 = 0;
        GetWindowThreadProcessId(hwnd, &mut pid);
        if pid != 0 {
            let list = &mut *(lparam as *mut Vec<RawWindow>);
            list.push(RawWindow {
                hwnd: hwnd as isize,
                pid,
                title,
                rect,
            });
        }
        1
    }
}

pub fn list_capture_targets() -> CaptureTargetsSnapshot {
    let monitors = enumerate_monitors();

    let mut raw_windows: Vec<RawWindow> = Vec::new();
    unsafe {
        EnumWindows(
            Some(enum_capture_windows_cb),
            &mut raw_windows as *mut Vec<RawWindow> as LPARAM,
        );
    }

    let mut sys = System::new();
    sys.refresh_processes(ProcessesToUpdate::All, true);
    let self_pid = std::process::id();

    let ignored = [
        "applicationframehost.exe",
        "textinputhost.exe",
        "shellexperiencehost.exe",
        "searchhost.exe",
        "startmenuexperiencehost.exe",
    ];

    let mut windows: Vec<WindowTargetInfo> = raw_windows
        .into_iter()
        .filter(|w| w.pid != self_pid)
        .filter_map(|w| {
            let exe = sys
                .process(Pid::from_u32(w.pid))
                .map(|p| p.name().to_string_lossy().to_string())
                .unwrap_or_default();
            if ignored.contains(&exe.to_lowercase().as_str()) {
                return None;
            }
            let process_name = exe
                .trim_end_matches(".exe")
                .trim_end_matches(".EXE")
                .to_string();
            Some(WindowTargetInfo {
                hwnd: w.hwnd,
                title: w.title,
                process_name,
                x: w.rect.left,
                y: w.rect.top,
                width: w.rect.right - w.rect.left,
                height: w.rect.bottom - w.rect.top,
            })
        })
        .collect();

    windows.sort_by(|a, b| {
        a.process_name
            .to_lowercase()
            .cmp(&b.process_name.to_lowercase())
            .then_with(|| a.title.to_lowercase().cmp(&b.title.to_lowercase()))
    });

    CaptureTargetsSnapshot { monitors, windows }
}

pub fn resolve_capture_region(target: &CaptureTargetConfig) -> Result<ResolvedCaptureRegion, String> {
    let monitors = enumerate_monitors();
    if monitors.is_empty() {
        return Err("No active display monitors detected.".into());
    }

    if target.kind == "window" {
        let hwnd_val = target
            .window_hwnd
            .ok_or_else(|| "Select a window to capture.".to_string())?;
        let hwnd = hwnd_val as HWND;

        unsafe {
            if IsWindowVisible(hwnd) == 0 || IsIconic(hwnd) != 0 {
                return Err(
                    "The selected window is minimized or closed. Restore it on screen first."
                        .into(),
                );
            }
        }

        let rect = get_accurate_window_rect(hwnd)
            .ok_or_else(|| "Unable to read the selected window bounds.".to_string())?;

        // Find the monitor containing the center of this window
        let cx = (rect.left + rect.right) / 2;
        let cy = (rect.top + rect.bottom) / 2;
        let mon = monitors
            .iter()
            .find(|m| cx >= m.x && cx < m.x + m.width && cy >= m.y && cy < m.y + m.height)
            .unwrap_or(&monitors[0]);

        // Clamp inside the monitor bounds and align to even dimensions for H.264/NV12 encoders
        let left = rect.left.max(mon.x).min(mon.x + mon.width - 64);
        let top = rect.top.max(mon.y).min(mon.y + mon.height - 64);
        let right = rect.right.min(mon.x + mon.width);
        let bottom = rect.bottom.min(mon.y + mon.height);

        let width = ((right - left).max(64)) & !1;
        let height = ((bottom - top).max(64)) & !1;

        return Ok(ResolvedCaptureRegion {
            monitor_index: mon.index,
            rel_x: left - mon.x,
            rel_y: top - mon.y,
            is_full_monitor: false,
            region: CaptureRegion {
                x: left,
                y: top,
                width,
                height,
            },
        });
    }

    // Default: Full monitor capture
    let idx = target.monitor_index.unwrap_or(0);
    let mon = monitors.get(idx).unwrap_or(&monitors[0]);

    Ok(ResolvedCaptureRegion {
        monitor_index: mon.index,
        rel_x: 0,
        rel_y: 0,
        is_full_monitor: true,
        region: CaptureRegion {
            x: mon.x,
            y: mon.y,
            width: mon.width & !1,
            height: mon.height & !1,
        },
    })
}