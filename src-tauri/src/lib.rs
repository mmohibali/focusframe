mod capture;

use capture::encoder_probe::{detect_hardware, HardwareProfile};
use capture::recorder::{self, RecorderState, RecordingConfig, RecordingResult};
use tauri::{AppHandle, State};

#[tauri::command]
async fn probe_hardware(app: AppHandle) -> HardwareProfile {
    detect_hardware(&app).await
}

#[tauri::command]
fn start_recording(
    app: AppHandle,
    state: State<'_, RecorderState>,
    config: RecordingConfig,
) -> Result<String, String> {
    recorder::start(&app, &state, config)
}

#[tauri::command]
async fn stop_recording(state: State<'_, RecorderState>) -> Result<RecordingResult, String> {
    recorder::stop(&state).await
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_shell::init())
        .manage(RecorderState::default())
        .invoke_handler(tauri::generate_handler![
            probe_hardware,
            start_recording,
            stop_recording
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}