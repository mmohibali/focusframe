use serde::Serialize;
use std::path::PathBuf;
use std::time::UNIX_EPOCH;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordingEntry {
    pub name: String,
    pub video_path: String,
    pub events_path: Option<String>,
    pub size_bytes: u64,
    pub modified_ms: u64,
}

pub fn recordings_dir() -> PathBuf {
    std::env::current_dir()
        .unwrap_or_else(|_| PathBuf::from("."))
        .join("recordings")
}

pub fn list_recordings() -> Result<Vec<RecordingEntry>, String> {
    let dir = recordings_dir();
    if !dir.exists() {
        return Ok(vec![]);
    }

    let mut entries = Vec::new();
    let read_dir = std::fs::read_dir(&dir)
        .map_err(|e| format!("Failed to read recordings directory: {e}"))?;

    for item in read_dir.flatten() {
        let path = item.path();
        if !path.is_file() {
            continue;
        }
        let Some(ext) = path.extension().and_then(|e| e.to_str()) else {
            continue;
        };
        if !ext.eq_ignore_ascii_case("mp4") {
            continue;
        }

        let name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("recording.mp4")
            .to_string();

        // Skip intermediate unmuxed temp video files
        if name.ends_with("_video.mp4") {
            continue;
        }

        let stem = path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or_default();
        let candidate_events = dir.join(format!("{stem}.events.json"));
        let events_path = if candidate_events.exists() {
            Some(candidate_events.to_string_lossy().to_string())
        } else {
            None
        };

        let meta = item.metadata().ok();
        let size_bytes = meta.as_ref().map(|m| m.len()).unwrap_or(0);
        let modified_ms = meta
            .and_then(|m| m.modified().ok())
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);

        entries.push(RecordingEntry {
            name,
            video_path: path.to_string_lossy().to_string(),
            events_path,
            size_bytes,
            modified_ms,
        });
    }

    // Newest recordings first
    entries.sort_by(|a, b| b.modified_ms.cmp(&a.modified_ms));
    Ok(entries)
}

pub fn load_telemetry(events_path: String) -> Result<String, String> {
    std::fs::read_to_string(&events_path)
        .map_err(|e| format!("Failed to read telemetry file '{events_path}': {e}"))
}