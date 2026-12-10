use chrono::Local;
use serde::{Deserialize, Serialize};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::Mutex;
use std::thread::{self, JoinHandle};
use tauri::AppHandle;

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportConfig {
    pub source_video_path: String,
    pub source_events_path: Option<String>,
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    /// "mp4" | "gif"
    pub format: String,
    /// e.g. "h264_qsv" | "libx264"
    pub encoder: String,
    pub overwrite_original: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportResult {
    pub output_path: String,
    pub size_bytes: u64,
    pub overwrote_original: bool,
}

struct ActiveExport {
    child: Child,
    stdin: Option<ChildStdin>,
    stderr_thread: Option<JoinHandle<String>>,
    temp_path: PathBuf,
    final_path: PathBuf,
    overwrite_original: bool,
    source_events_path: Option<String>,
}

#[derive(Default)]
pub struct ExportState {
    active: Mutex<Option<ActiveExport>>,
}

fn locate_ffmpeg_binary() -> PathBuf {
    // 1. Bundled sidecar next to the running executable (Tauri dev & release builds)
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let candidate = dir.join(if cfg!(windows) { "ffmpeg.exe" } else { "ffmpeg" });
            if candidate.exists() {
                return candidate;
            }
        }
    }

    // 2. Development binaries folder fallback
    if let Ok(cwd) = std::env::current_dir() {
        let dev_bin = cwd
            .join("binaries")
            .join("ffmpeg-x86_64-pc-windows-msvc.exe");
        if dev_bin.exists() {
            return dev_bin;
        }
    }

    // 3. System PATH fallback
    PathBuf::from(if cfg!(windows) { "ffmpeg.exe" } else { "ffmpeg" })
}

fn build_mp4_encoder_args(encoder: &str) -> Vec<String> {
    match encoder {
        "h264_nvenc" => vec![
            "-vf".into(), "format=nv12".into(),
            "-c:v".into(), "h264_nvenc".into(),
            "-preset".into(), "p4".into(),
            "-rc".into(), "vbr".into(),
            "-cq".into(), "19".into(),
        ],
        "h264_qsv" => vec![
            "-vf".into(), "format=nv12".into(),
            "-c:v".into(), "h264_qsv".into(),
            "-preset".into(), "veryfast".into(),
            "-global_quality".into(), "19".into(),
            "-bf".into(), "0".into(),
            "-look_ahead".into(), "0".into(),
        ],
        "h264_amf" => vec![
            "-vf".into(), "format=nv12".into(),
            "-c:v".into(), "h264_amf".into(),
            "-quality".into(), "balanced".into(),
            "-rc".into(), "cqp".into(),
            "-qp_i".into(), "19".into(),
            "-qp_p".into(), "19".into(),
        ],
        "h264_mf" => vec![
            "-vf".into(), "format=nv12".into(),
            "-c:v".into(), "h264_mf".into(),
            "-rate_control".into(), "quality".into(),
            "-quality".into(), "82".into(),
        ],
        _ => vec![
            "-vf".into(), "format=yuv420p".into(),
            "-c:v".into(), "libx264".into(),
            "-preset".into(), "veryfast".into(),
            "-crf".into(), "18".into(),
        ],
    }
}

pub fn start(app: &AppHandle, state: &ExportState, config: ExportConfig) -> Result<String, String> {
    let mut guard = state.active.lock().map_err(|_| "Export lock poisoned")?;
    if guard.is_some() {
        return Err("An export is already in progress.".into());
    }

    let source_path = PathBuf::from(&config.source_video_path);
    let parent_dir = source_path
        .parent()
        .map(Path::to_path_buf)
        .unwrap_or_else(|| crate::capture::library::default_recordings_dir(app));
    let stem = source_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("focusframe");

    let is_gif = config.format.eq_ignore_ascii_case("gif");
    let overwrite = config.overwrite_original && !is_gif;
    let timestamp = Local::now().format("%H%M%S");

    let (temp_path, final_path) = if overwrite {
        (
            parent_dir.join(format!("{stem}_export_tmp_{timestamp}.mp4")),
            source_path.clone(),
        )
    } else if is_gif {
        let out = parent_dir.join(format!("{stem}_studio_{timestamp}.gif"));
        (out.clone(), out)
    } else {
        let out = parent_dir.join(format!("{stem}_studio_{timestamp}.mp4"));
        (out.clone(), out)
    };

    let safe_w = config.width.max(2) & !1;
    let safe_h = config.height.max(2) & !1;
    let safe_fps = config.fps.clamp(5, 60);

    let mut args: Vec<String> = vec![
        "-hide_banner".into(),
        "-loglevel".into(),
        "error".into(),
        "-f".into(),
        "rawvideo".into(),
        "-pix_fmt".into(),
        "rgba".into(),
        "-s".into(),
        format!("{safe_w}x{safe_h}"),
        "-r".into(),
        safe_fps.to_string(),
        "-i".into(),
        "pipe:0".into(),
    ];

    if is_gif {
        args.extend([
            "-vf".into(),
            "scale='min(960,iw)':-2:flags=lanczos,split[s0][s1];[s0]palettegen=stats_mode=diff[p];[s1][p]paletteuse=dither=bayer:bayer_scale=3".into(),
            "-loop".into(),
            "0".into(),
            "-y".into(),
            temp_path.to_string_lossy().to_string(),
        ]);
    } else {
        // Attach original MP4 as input #1 solely to stream-copy its audio track (optional via `?`)
        args.extend([
            "-i".into(),
            config.source_video_path.clone(),
            "-map".into(),
            "0:v:0".into(),
            "-map".into(),
            "1:a:0?".into(),
        ]);
        args.extend(build_mp4_encoder_args(&config.encoder));
        args.extend([
            "-c:a".into(),
            "copy".into(),
            "-shortest".into(),
            "-movflags".into(),
            "+faststart".into(),
            "-y".into(),
            temp_path.to_string_lossy().to_string(),
        ]);
    }

    let ffmpeg_bin = locate_ffmpeg_binary();
    let mut cmd = Command::new(&ffmpeg_bin);
    cmd.args(&args)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());

    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to spawn ffmpeg exporter ({}): {e}", ffmpeg_bin.display()))?;

    let stdin = child
        .stdin
        .take()
        .ok_or_else(|| "Failed to open FFmpeg stdin pipe".to_string())?;

    let stderr_thread = child.stderr.take().map(|mut stderr| {
        thread::spawn(move || {
            let mut buf = String::new();
            let _ = stderr.read_to_string(&mut buf);
            buf
        })
    });

    let display_path = final_path.to_string_lossy().to_string();

    *guard = Some(ActiveExport {
        child,
        stdin: Some(stdin),
        stderr_thread,
        temp_path,
        final_path,
        overwrite_original: overwrite,
        source_events_path: config.source_events_path,
    });

    Ok(display_path)
}

pub fn write_frame(state: &ExportState, rgba_bytes: &[u8]) -> Result<(), String> {
    let mut guard = state.active.lock().map_err(|_| "Export lock poisoned")?;
    let active = guard
        .as_mut()
        .ok_or_else(|| "No active export session.".to_string())?;
    let stdin = active
        .stdin
        .as_mut()
        .ok_or_else(|| "Export pipe already closed.".to_string())?;

    stdin
        .write_all(rgba_bytes)
        .map_err(|e| format!("FFmpeg frame write failed: {e}"))
}

pub fn finish(state: &ExportState) -> Result<ExportResult, String> {
    let mut active = {
        let mut guard = state.active.lock().map_err(|_| "Export lock poisoned")?;
        guard
            .take()
            .ok_or_else(|| "No active export to finalize.".to_string())?
    };

    // Close stdin cleanly so FFmpeg receives EOF and flushes the MP4/GIF container
    drop(active.stdin.take());

    let status = active
        .child
        .wait()
        .map_err(|e| format!("Failed waiting for FFmpeg exporter: {e}"))?;

    let stderr_text = active
        .stderr_thread
        .take()
        .and_then(|h| h.join().ok())
        .unwrap_or_default();

    if !status.success() {
        let _ = std::fs::remove_file(&active.temp_path);
        return Err(format!("FFmpeg export failed: {}", stderr_text.trim()));
    }

    if active.overwrite_original && active.temp_path != active.final_path {
        // On Windows, remove the destination before renaming over it
        if active.final_path.exists() {
            std::fs::remove_file(&active.final_path).map_err(|e| {
                format!(
                    "Could not replace original file (close any player using it): {e}"
                )
            })?;
        }
        std::fs::rename(&active.temp_path, &active.final_path)
            .map_err(|e| format!("Failed to move exported file into place: {e}"))?;

        // Remove stale telemetry so reopening the overwritten MP4 won't double-zoom
        if let Some(ref ev_path) = active.source_events_path {
            let _ = std::fs::remove_file(ev_path);
        }
    }

    let size_bytes = std::fs::metadata(&active.final_path)
        .map(|m| m.len())
        .unwrap_or(0);

    Ok(ExportResult {
        output_path: active.final_path.to_string_lossy().to_string(),
        size_bytes,
        overwrote_original: active.overwrite_original,
    })
}

pub fn cancel(state: &ExportState) -> Result<(), String> {
    let mut active = {
        let mut guard = state.active.lock().map_err(|_| "Export lock poisoned")?;
        match guard.take() {
            Some(a) => a,
            None => return Ok(()),
        }
    };

    drop(active.stdin.take());
    let _ = active.child.kill();
    let _ = active.child.wait();
    if let Some(h) = active.stderr_thread.take() {
        let _ = h.join();
    }
    let _ = std::fs::remove_file(&active.temp_path);
    Ok(())
}

pub fn reveal_in_explorer(path: String) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        Command::new("explorer")
            .arg(format!("/select,{}", path))
            .spawn()
            .map_err(|e| format!("Failed to open File Explorer: {e}"))?;
        return Ok(());
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = path;
        Err("Reveal in file manager is only implemented on Windows currently.".into())
    }
}

pub fn open_folder(path: &Path) -> Result<(), String> {
    std::fs::create_dir_all(path)
        .map_err(|e| format!("Failed to create recordings folder: {e}"))?;
    #[cfg(target_os = "windows")]
    {
        Command::new("explorer")
            .arg(path)
            .spawn()
            .map_err(|e| format!("Failed to open File Explorer: {e}"))?;
        return Ok(());
    }

    #[cfg(not(target_os = "windows"))]
    {
        Err("Open folder is only implemented on Windows currently.".into())
    }
}