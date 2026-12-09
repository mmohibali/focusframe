use serde::{Deserialize, Serialize};
#[cfg(not(target_os = "windows"))]
use std::path::PathBuf;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioDeviceInfo {
    pub id: String,
    pub name: String,
    pub is_default: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioAppInfo {
    pub pid: u32,
    pub name: String,
    pub window_title: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioSourcesSnapshot {
    pub microphones: Vec<AudioDeviceInfo>,
    pub apps: Vec<AudioAppInfo>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioCaptureConfig {
    /// "none" | "system" | "apps"
    pub desktop_mode: String,
    /// Process IDs to capture when desktop_mode == "apps"
    pub app_pids: Vec<u32>,
    /// Optional microphone device ID (None = mic disabled)
    pub mic_device_id: Option<String>,
}

#[cfg(target_os = "windows")]
pub use crate::platform::windows::audio::{list_audio_sources, AudioCaptureSession};

#[cfg(not(target_os = "windows"))]
pub fn list_audio_sources() -> Result<AudioSourcesSnapshot, String> {
    Ok(AudioSourcesSnapshot {
        microphones: vec![],
        apps: vec![],
    })
}

#[cfg(not(target_os = "windows"))]
pub struct AudioCaptureSession;

#[cfg(not(target_os = "windows"))]
impl AudioCaptureSession {
    pub fn start(
        _config: &AudioCaptureConfig,
        _output_dir: &std::path::Path,
        _prefix: &str,
    ) -> Result<Self, String> {
        Ok(Self)
    }

    pub fn stop(self) -> Vec<PathBuf> {
        vec![]
    }
}