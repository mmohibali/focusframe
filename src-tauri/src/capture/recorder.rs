use crate::audio::{AudioCaptureConfig, AudioCaptureSession};
use crate::capture::targets::{resolve_capture_region, CaptureTargetConfig};
use crate::input::tracker::InputTracker;
use chrono::Local;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};
use tauri_plugin_shell::process::{CommandChild, CommandEvent};
use tauri_plugin_shell::ShellExt;
use tokio::sync::oneshot;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordingConfig {
    pub fps: u32,
    pub quality: String,
    pub mode: String,
    pub encoder: String,
    pub capture_method: String,
    pub hide_cursor: bool,
    pub save_dir: Option<String>,
    pub target: CaptureTargetConfig,
    pub audio: AudioCaptureConfig,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordingResult {
    pub output_path: String,
    pub events_path: Option<String>,
    pub event_count: usize,
    pub duration_secs: f64,
    pub audio_tracks: usize,
}

pub struct ActiveRecording {
    child: CommandChild,
    video_path: String,
    final_path: String,
    events_path: PathBuf,
    audio_session: Option<AudioCaptureSession>,
    started_at: Instant,
    terminated_rx: oneshot::Receiver<()>,
    stopping: Arc<AtomicBool>,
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
    tracker: &InputTracker,
    config: RecordingConfig,
) -> Result<String, String> {
    let mut guard = state.active.lock().map_err(|_| "Recorder lock poisoned")?;
    if guard.is_some() {
        return Err("A recording is already in progress.".into());
    }

    let resolved = resolve_capture_region(&config.target)?;

    let recordings_dir =
        crate::capture::library::resolve_recordings_dir(app, config.save_dir.as_deref());
    std::fs::create_dir_all(&recordings_dir)
        .map_err(|e| format!("Failed to create recordings directory: {e}"))?;

    let timestamp = Local::now().format("%Y%m%d_%H%M%S");
    let prefix = format!("focusframe_{}_{}", config.mode, timestamp);
    let final_path = recordings_dir
        .join(format!("{prefix}.mp4"))
        .to_string_lossy()
        .to_string();
    let events_path = recordings_dir.join(format!("{prefix}.events.json"));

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
    let draw_mouse = if config.hide_cursor { "0" } else { "1" };

    if config.capture_method == "ddagrab" {
        let mut dda = format!(
            "ddagrab=output_idx={}:framerate={}:draw_mouse={}:dup_frames=1",
            resolved.monitor_index, config.fps, draw_mouse
        );
        if !resolved.is_full_monitor {
            dda.push_str(&format!(
                ":offset_x={}:offset_y={}:video_size={}x{}",
                resolved.rel_x, resolved.rel_y, resolved.region.width, resolved.region.height
            ));
        }

        args.extend([
            "-f".into(),
            "lavfi".into(),
            "-i".into(),
            dda,
            "-vf".into(),
            format!("hwdownload,format=bgra,setpts=PTS-STARTPTS,format={target_pix_fmt}"),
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
            draw_mouse.into(),
            "-offset_x".into(),
            resolved.region.x.to_string(),
            "-offset_y".into(),
            resolved.region.y.to_string(),
            "-video_size".into(),
            format!("{}x{}", resolved.region.width, resolved.region.height),
            "-i".into(),
            "desktop".into(),
            "-vf".into(),
            format!("setpts=PTS-STARTPTS,format={target_pix_fmt}"),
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

    let started_at = Instant::now();

    tracker.start_session(
        config.mode.clone(),
        config.fps,
        resolved.region,
        config.hide_cursor,
        started_at,
    );

    let audio_session = if wants_audio {
        Some(AudioCaptureSession::start(&config.audio, &recordings_dir, &prefix)?)
    } else {
        None
    };

    let (tx, terminated_rx) = oneshot::channel::<()>();
    let stopping = Arc::new(AtomicBool::new(false));
    let stopping_clone = Arc::clone(&stopping);
    let app_clone = app.clone();

    tauri::async_runtime::spawn(async move {
        let mut tx = Some(tx);
        let mut saw_dxgi_lost = false;

        while let Some(event) = rx.recv().await {
            match event {
                CommandEvent::Stderr(line) => {
                    let msg = String::from_utf8_lossy(&line);
                    let trimmed = msg.trim();
                    if trimmed.contains("887a0026") || trimmed.contains("AcquireNextFrame failed") {
                        saw_dxgi_lost = true;
                    }
                    if !trimmed.is_empty() {
                        eprintln!("[ffmpeg] {trimmed}");
                    }
                }
                CommandEvent::Terminated(_) => {
                    if let Some(sender) = tx.take() {
                        let _ = sender.send(());
                    }
                    if !stopping_clone.load(Ordering::Relaxed) {
                        let reason = if saw_dxgi_lost {
                            "DXGI capture lost display access (UAC prompt, lock screen, monitor change, or exclusive fullscreen game). Saved clip up to interruption — use Borderless Fullscreen or Windows GDI Capture if this repeats."
                        } else {
                            "FFmpeg capture stopped unexpectedly. Saved clip up to interruption."
                        };
                        let _ = app_clone.emit("recording-interrupted", reason);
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
        events_path,
        audio_session,
        started_at,
        terminated_rx,
        stopping,
    });

    Ok(final_path)
}

pub async fn stop(
    app: &AppHandle,
    state: &RecorderState,
    tracker: &InputTracker,
) -> Result<RecordingResult, String> {
    let mut active = {
        let mut guard = state.active.lock().map_err(|_| "Recorder lock poisoned")?;
        guard
            .take()
            .ok_or_else(|| "No active recording to stop.".to_string())?
    };

    active.stopping.store(true, Ordering::Relaxed);
    let duration_secs = active.started_at.elapsed().as_secs_f64();

    let _ = active.child.write(b"q\n");
    let event_count = tracker.stop_and_save(&active.events_path)?;
    let audio_files = active.audio_session.map(|s| s.stop()).unwrap_or_default();

    let _ = tokio::time::timeout(Duration::from_secs(5), active.terminated_rx).await;

    let video_exists = Path::new(&active.video_path).exists()
        && std::fs::metadata(&active.video_path)
            .map(|m| m.len() > 0)
            .unwrap_or(false);

    if !video_exists {
        for wav in &audio_files {
            let _ = std::fs::remove_file(wav);
        }
        return Err("Capture stopped before any video frames were written.".into());
    }

    let audio_tracks = audio_files.len();

    if audio_tracks > 0 {
        mux_av(app, &active.video_path, &audio_files, &active.final_path).await?;
        let _ = std::fs::remove_file(&active.video_path);
        for wav in &audio_files {
            let _ = std::fs::remove_file(wav);
        }
    } else if active.video_path != active.final_path {
        let _ = std::fs::rename(&active.video_path, &active.final_path);
    }

    Ok(RecordingResult {
        output_path: active.final_path,
        events_path: Some(active.events_path.to_string_lossy().to_string()),
        event_count,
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