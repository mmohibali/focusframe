use chrono::Local;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::AppHandle;
use tauri_plugin_shell::process::{CommandChild, CommandEvent};
use tauri_plugin_shell::ShellExt;
use tokio::sync::oneshot;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordingConfig {
    pub fps: u32,
    pub quality: String,        // "low" | "balanced" | "high"
    pub mode: String,           // "creator" | "gameplay"
    pub encoder: String,        // e.g. "h264_qsv"
    pub capture_method: String, // "ddagrab" | "gdigrab"
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordingResult {
    pub output_path: String,
    pub duration_secs: f64,
}

pub struct ActiveRecording {
    child: CommandChild,
    output_path: String,
    started_at: Instant,
    terminated_rx: oneshot::Receiver<()>,
}

#[derive(Default)]
pub struct RecorderState {
    pub active: Mutex<Option<ActiveRecording>>,
}

fn build_encoder_args(encoder: &str, quality: &str) -> Vec<String> {
    let cq = match quality {
        "low" => "28",
        "high" => "18",
        _ => "23",
    };

    match encoder {
        "h264_nvenc" => vec![
            "-c:v".into(), "h264_nvenc".into(),
            "-preset".into(), "p4".into(),
            "-rc".into(), "vbr".into(),
            "-cq".into(), cq.into(),
        ],
        "h264_qsv" => vec![
            "-c:v".into(), "h264_qsv".into(),
            "-preset".into(), "veryfast".into(),
            "-global_quality".into(), cq.into(),
            "-bf".into(), "0".into(),
        ],
        "h264_amf" => vec![
            "-c:v".into(), "h264_amf".into(),
            "-quality".into(), "speed".into(),
            "-rc".into(), "cqp".into(),
            "-qp_i".into(), cq.into(),
            "-qp_p".into(), cq.into(),
        ],
        "h264_mf" => {
            let mf_q = match quality {
                "low" => "55",
                "high" => "85",
                _ => "72",
            };
            vec![
                "-c:v".into(), "h264_mf".into(),
                "-rate_control".into(), "quality".into(),
                "-quality".into(), mf_q.into(),
            ]
        }
        _ => vec![
            "-c:v".into(), "libx264".into(),
            "-preset".into(), "ultrafast".into(),
            "-tune".into(), "zerolatency".into(),
            "-crf".into(), cq.into(),
        ],
    }
}

pub fn start(
    app: &AppHandle,
    state: &RecorderState,
    config: RecordingConfig,
) -> Result<String, String> {
    let mut guard = state.active.lock().map_err(|_| "Recorder lock poisoned")?;
    if guard.is_some() {
        return Err("A recording is already in progress.".into());
    }

    let recordings_dir = PathBuf::from("recordings");
    std::fs::create_dir_all(&recordings_dir)
        .map_err(|e| format!("Failed to create recordings directory: {e}"))?;

    let timestamp = Local::now().format("%Y%m%d_%H%M%S");
    let filename = format!("focusframe_{}_{}.mp4", config.mode, timestamp);
    let output_path = recordings_dir
        .join(filename)
        .to_string_lossy()
        .to_string();

    let mut args: Vec<String> = vec!["-hide_banner".into(), "-loglevel".into(), "warning".into()];

    if config.capture_method == "ddagrab" {
        args.extend([
            "-f".into(),
            "lavfi".into(),
            "-i".into(),
            format!("ddagrab=framerate={}:draw_mouse=1", config.fps),
            "-vf".into(),
            "hwdownload,format=bgra,format=yuv420p".into(),
        ]);
    } else {
        args.extend([
            "-f".into(),
            "gdigrab".into(),
            "-framerate".into(),
            config.fps.to_string(),
            "-draw_mouse".into(),
            "1".into(),
            "-i".into(),
            "desktop".into(),
            "-pix_fmt".into(),
            "yuv420p".into(),
        ]);
    }

    args.extend(build_encoder_args(&config.encoder, &config.quality));
    args.extend([
        "-fps_mode".into(),
        "cfr".into(),
        "-r".into(),
        config.fps.to_string(),
        "-movflags".into(),
        "+faststart".into(),
        "-y".into(),
        output_path.clone(),
    ]);

    let cmd = app
        .shell()
        .sidecar("ffmpeg")
        .map_err(|e| format!("Failed to locate ffmpeg sidecar: {e}"))?
        .args(args);

    let (mut rx, child) = cmd
        .spawn()
        .map_err(|e| format!("Failed to spawn ffmpeg: {e}"))?;

    let (tx, terminated_rx) = oneshot::channel::<()>();

    // Drain FFmpeg stdout/stderr asynchronously so OS pipes never fill and stall capture.
    tauri::async_runtime::spawn(async move {
        let mut tx = Some(tx);
        while let Some(event) = rx.recv().await {
            match event {
                CommandEvent::Stderr(line) => {
                    let msg = String::from_utf8_lossy(&line);
                    eprintln!("[ffmpeg] {}", msg.trim());
                }
                CommandEvent::Terminated(_) => {
                    if let Some(sender) = tx.take() {
                        let _ = sender.send(());
                    }
                    break;
                }
                _ => {}
            }
        }
    });

    *guard = Some(ActiveRecording {
        child,
        output_path: output_path.clone(),
        started_at: Instant::now(),
        terminated_rx,
    });

    Ok(output_path)
}

pub async fn stop(state: &RecorderState) -> Result<RecordingResult, String> {
    let mut active = {
        let mut guard = state.active.lock().map_err(|_| "Recorder lock poisoned")?;
        guard
            .take()
            .ok_or_else(|| "No active recording to stop.".to_string())?
    };

    // Send graceful quit so FFmpeg flushes buffers and writes the MP4 moov atom.
    let _ = active.child.write(b"q\n");

    let _ = tokio::time::timeout(Duration::from_secs(5), active.terminated_rx).await;

    Ok(RecordingResult {
        output_path: active.output_path,
        duration_secs: active.started_at.elapsed().as_secs_f64(),
    })
}