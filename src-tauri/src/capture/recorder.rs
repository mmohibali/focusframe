use crate::audio::{AudioCaptureConfig, AudioCaptureSession};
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
    pub audio: AudioCaptureConfig,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordingResult {
    pub output_path: String,
    pub duration_secs: f64,
    pub audio_tracks: usize,
}

pub struct ActiveRecording {
    child: CommandChild,
    video_path: String,
    final_path: String,
    audio_session: Option<AudioCaptureSession>,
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
            "-look_ahead".into(), "0".into(),
            "-async_depth".into(), "4".into(),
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
    let prefix = format!("focusframe_{}_{}", config.mode, timestamp);
    let final_path = recordings_dir
        .join(format!("{prefix}.mp4"))
        .to_string_lossy()
        .to_string();

    let wants_audio = config.audio.desktop_mode == "system"
        || (config.audio.desktop_mode == "apps" && !config.audio.app_pids.is_empty())
        || config.audio.mic_device_id.as_deref().is_some_and(|s| !s.is_empty());

    let video_path = if wants_audio {
        recordings_dir
            .join(format!("{prefix}_video.mp4"))
            .to_string_lossy()
            .to_string()
    } else {
        final_path.clone()
    };

    let mut args: Vec<String> = vec!["-hide_banner".into(), "-loglevel".into(), "warning".into()];

    let target_pix_fmt = if config.encoder == "libx264" { "yuv420p" } else { "nv12" };

    if config.capture_method == "ddagrab" {
        args.extend([
            "-f".into(),
            "lavfi".into(),
            "-i".into(),
            format!("ddagrab=framerate={}:draw_mouse=1", config.fps),
            "-vf".into(),
            format!("hwdownload,format=bgra,format={target_pix_fmt}"),
        ]);
    } else {
        args.extend([
            "-thread_queue_size".into(),
            "1024".into(),
            "-f".into(),
            "gdigrab".into(),
            "-framerate".into(),
            config.fps.to_string(),
            "-draw_mouse".into(),
            "1".into(),
            "-i".into(),
            "desktop".into(),
            "-pix_fmt".into(),
            target_pix_fmt.into(),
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
        video_path.clone(),
    ]);

    let cmd = app
        .shell()
        .sidecar("ffmpeg")
        .map_err(|e| format!("Failed to locate ffmpeg sidecar: {e}"))?
        .args(args);

    let (mut rx, child) = cmd
        .spawn()
        .map_err(|e| format!("Failed to spawn ffmpeg: {e}"))?;

    let audio_session = if wants_audio {
        Some(AudioCaptureSession::start(&config.audio, &recordings_dir, &prefix)?)
    } else {
        None
    };

    let (tx, terminated_rx) = oneshot::channel::<()>();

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
        video_path,
        final_path: final_path.clone(),
        audio_session,
        started_at: Instant::now(),
        terminated_rx,
    });

    Ok(final_path)
}

pub async fn stop(app: &AppHandle, state: &RecorderState) -> Result<RecordingResult, String> {
    let mut active = {
        let mut guard = state.active.lock().map_err(|_| "Recorder lock poisoned")?;
        guard
            .take()
            .ok_or_else(|| "No active recording to stop.".to_string())?
    };

    let duration_secs = active.started_at.elapsed().as_secs_f64();

    // Stop video and audio simultaneously
    let _ = active.child.write(b"q\n");
    let audio_files = active
        .audio_session
        .map(|s| s.stop())
        .unwrap_or_default();

    let _ = tokio::time::timeout(Duration::from_secs(5), active.terminated_rx).await;

    let audio_tracks = audio_files.len();

    if audio_tracks > 0 {
        mux_av(app, &active.video_path, &audio_files, &active.final_path).await?;
        let _ = std::fs::remove_file(&active.video_path);
        for wav in &audio_files {
            let _ = std::fs::remove_file(wav);
        }
    } else if active.video_path != active.final_path {
        // Audio was enabled but captured 0 frames (e.g., muted/exited app) — preserve the video
        let _ = std::fs::rename(&active.video_path, &active.final_path);
    }

    Ok(RecordingResult {
        output_path: active.final_path,
        duration_secs,
        audio_tracks,
    })
}

async fn mux_av(
    app: &AppHandle,
    video_path: &str,
    audio_files: &[PathBuf],
    final_path: &str,
) -> Result<(), String> {
    let mut args: Vec<String> = vec![
        "-hide_banner".into(),
        "-loglevel".into(),
        "error".into(),
        "-i".into(),
        video_path.to_string(),
    ];

    for wav in audio_files {
        args.extend(["-i".into(), wav.to_string_lossy().to_string()]);
    }

    if audio_files.len() == 1 {
        args.extend([
            "-map".into(), "0:v:0".into(),
            "-map".into(), "1:a:0".into(),
            "-c:v".into(), "copy".into(),
            "-c:a".into(), "aac".into(),
            "-b:a".into(), "192k".into(),
            "-shortest".into(),
        ]);
    } else {
        let inputs: String = (1..=audio_files.len())
            .map(|i| format!("[{i}:a]"))
            .collect();
        let filter = format!(
            "{inputs}amix=inputs={}:duration=longest:dropout_transition=0:normalize=0[aout]",
            audio_files.len()
        );
        args.extend([
            "-filter_complex".into(), filter,
            "-map".into(), "0:v:0".into(),
            "-map".into(), "[aout]".into(),
            "-c:v".into(), "copy".into(),
            "-c:a".into(), "aac".into(),
            "-b:a".into(), "192k".into(),
            "-shortest".into(),
        ]);
    }

    args.extend(["-movflags".into(), "+faststart".into(), "-y".into(), final_path.to_string()]);

    let output = app
        .shell()
        .sidecar("ffmpeg")
        .map_err(|e| format!("Failed to locate ffmpeg sidecar for muxing: {e}"))?
        .args(args)
        .output()
        .await
        .map_err(|e| format!("Failed to run audio muxer: {e}"))?;

    if !output.status.success() {
        let err = String::from_utf8_lossy(&output.stderr);
        return Err(format!("Audio muxing failed: {err}"));
    }

    Ok(())
}