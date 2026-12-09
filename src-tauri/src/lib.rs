mod audio;
mod capture;
mod input;
mod platform;

use audio::AudioSourcesSnapshot;
use capture::encoder_probe::{detect_hardware, HardwareProfile};
use capture::library::{self, RecordingEntry};
use capture::recorder::{self, RecorderState, RecordingConfig, RecordingResult};
use capture::targets::{list_capture_targets as enumerate_targets, CaptureTargetsSnapshot};
use input::tracker::InputTracker;
use tauri::{AppHandle, State};

#[tauri::command]
async fn probe_hardware(app: AppHandle) -> HardwareProfile {
    detect_hardware(&app).await
}

#[tauri::command]
fn list_audio_sources() -> Result<AudioSourcesSnapshot, String> {
    audio::list_audio_sources()
}

#[tauri::command]
fn list_capture_targets() -> CaptureTargetsSnapshot {
    enumerate_targets()
}

#[tauri::command]
fn list_recordings() -> Result<Vec<RecordingEntry>, String> {
    library::list_recordings()
}

#[tauri::command]
fn load_telemetry(events_path: String) -> Result<String, String> {
    library::load_telemetry(events_path)
}

#[tauri::command]
fn start_recording(
    app: AppHandle,
    state: State<'_, RecorderState>,
    tracker: State<'_, InputTracker>,
    config: RecordingConfig,
) -> Result<String, String> {
    recorder::start(&app, &state, &tracker, config)
}

#[tauri::command]
async fn stop_recording(
    app: AppHandle,
    state: State<'_, RecorderState>,
    tracker: State<'_, InputTracker>,
) -> Result<RecordingResult, String> {
    recorder::stop(&app, &state, &tracker).await
}

#[tauri::command]
fn trigger_manual_zoom(tracker: State<'_, InputTracker>) -> Result<u64, String> {
    tracker.record_manual_zoom()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let input_tracker = InputTracker::spawn();

    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_shell::init());

    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_global_shortcut::Builder::new().build());

    builder
        .manage(RecorderState::default())
        .manage(input_tracker)
        .invoke_handler(tauri::generate_handler![
            probe_hardware,
            list_audio_sources,
            list_capture_targets,
            list_recordings,
            load_telemetry,
            start_recording,
            stop_recording,
            trigger_manual_zoom
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}