mod audio;
mod capture;
mod input;
mod platform;

use audio::AudioSourcesSnapshot;
use capture::encoder_probe::{detect_hardware, HardwareProfile};
use capture::exporter::{self, ExportConfig, ExportResult, ExportState};
use capture::library::{self, RecordingEntry};
use capture::recorder::{self, RecorderState, RecordingConfig, RecordingResult};
use capture::targets::{list_capture_targets as enumerate_targets, CaptureTargetsSnapshot};
use input::tracker::InputTracker;
use std::path::PathBuf;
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
fn get_default_recordings_dir(app: AppHandle) -> String {
    library::default_recordings_dir(&app)
        .to_string_lossy()
        .to_string()
}

#[tauri::command]
async fn pick_recordings_folder(initial_dir: Option<String>) -> Option<String> {
    let mut dialog = rfd::AsyncFileDialog::new().set_title("Select Recording Save Folder");
    if let Some(dir) = initial_dir {
        let trimmed = dir.trim();
        if !trimmed.is_empty() {
            let path = PathBuf::from(trimmed);
            if path.exists() {
                dialog = dialog.set_directory(path);
            }
        }
    }
    dialog
        .pick_folder()
        .await
        .map(|handle| handle.path().to_string_lossy().to_string())
}

#[tauri::command]
fn list_recordings(
    app: AppHandle,
    save_dir: Option<String>,
) -> Result<Vec<RecordingEntry>, String> {
    library::list_recordings(&app, save_dir.as_deref())
}

#[tauri::command]
fn open_recordings_folder(app: AppHandle, save_dir: Option<String>) -> Result<(), String> {
    let dir = library::resolve_recordings_dir(&app, save_dir.as_deref());
    exporter::open_folder(&dir)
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

#[tauri::command]
fn start_export(
    app: AppHandle,
    state: State<'_, ExportState>,
    config: ExportConfig,
) -> Result<String, String> {
    exporter::start(&app, &state, config)
}

#[tauri::command]
fn push_export_frame(
    state: State<'_, ExportState>,
    request: tauri::ipc::Request<'_>,
) -> Result<(), String> {
    match request.body() {
        tauri::ipc::InvokeBody::Raw(bytes) => exporter::write_frame(&state, bytes),
        tauri::ipc::InvokeBody::Json(_) => Err("Expected raw binary RGBA frame bytes.".into()),
    }
}

#[tauri::command]
async fn finish_export(state: State<'_, ExportState>) -> Result<ExportResult, String> {
    exporter::finish(&state)
}

#[tauri::command]
fn cancel_export(state: State<'_, ExportState>) -> Result<(), String> {
    exporter::cancel(&state)
}

#[tauri::command]
fn reveal_in_explorer(path: String) -> Result<(), String> {
    exporter::reveal_in_explorer(path)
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
        .manage(ExportState::default())
        .manage(input_tracker)
        .invoke_handler(tauri::generate_handler![
            probe_hardware,
            list_audio_sources,
            list_capture_targets,
            get_default_recordings_dir,
            pick_recordings_folder,
            list_recordings,
            open_recordings_folder,
            load_telemetry,
            start_recording,
            stop_recording,
            trigger_manual_zoom,
            start_export,
            push_export_frame,
            finish_export,
            cancel_export,
            reveal_in_explorer
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}