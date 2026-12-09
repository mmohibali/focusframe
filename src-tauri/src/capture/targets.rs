use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MonitorInfo {
    pub index: usize,
    pub name: String,
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
    pub is_primary: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowTargetInfo {
    pub hwnd: isize,
    pub title: String,
    pub process_name: String,
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureTargetsSnapshot {
    pub monitors: Vec<MonitorInfo>,
    pub windows: Vec<WindowTargetInfo>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureTargetConfig {
    /// "monitor" | "window"
    pub kind: String,
    pub monitor_index: Option<usize>,
    pub window_hwnd: Option<isize>,
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureRegion {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

#[derive(Debug, Clone, Copy)]
pub struct ResolvedCaptureRegion {
    /// Monitor index for DXGI ddagrab output_idx
    pub monitor_index: usize,
    /// Offset relative to the chosen monitor (for ddagrab)
    pub rel_x: i32,
    pub rel_y: i32,
    /// True if capturing the full monitor without cropping
    pub is_full_monitor: bool,
    /// Absolute desktop coordinates (for gdigrab + rdev mouse normalization)
    pub region: CaptureRegion,
}

#[cfg(target_os = "windows")]
pub use crate::platform::windows::display::{list_capture_targets, resolve_capture_region};

#[cfg(not(target_os = "windows"))]
pub fn list_capture_targets() -> CaptureTargetsSnapshot {
    CaptureTargetsSnapshot {
        monitors: vec![],
        windows: vec![],
    }
}

#[cfg(not(target_os = "windows"))]
pub fn resolve_capture_region(_target: &CaptureTargetConfig) -> Result<ResolvedCaptureRegion, String> {
    Ok(ResolvedCaptureRegion {
        monitor_index: 0,
        rel_x: 0,
        rel_y: 0,
        is_full_monitor: true,
        region: CaptureRegion {
            x: 0,
            y: 0,
            width: 1920,
            height: 1080,
        },
    })
}