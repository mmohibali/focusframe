use serde::Serialize;
use tauri::AppHandle;
use tauri_plugin_shell::ShellExt;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EncoderOption {
    pub id: String,
    pub label: String,
    pub is_hardware: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureOption {
    pub id: String,
    pub label: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HardwareProfile {
    pub recommended_encoder: String,
    pub available_encoders: Vec<EncoderOption>,
    pub recommended_capture: String,
    pub available_captures: Vec<CaptureOption>,
}

async fn test_encoder(app: &AppHandle, encoder: &str) -> bool {
    let Ok(cmd) = app.shell().sidecar("ffmpeg") else {
        return false;
    };

    let output = cmd
        .args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "color=c=black:s=256x256:d=0.1",
            "-frames:v",
            "1",
            "-c:v",
            encoder,
            "-f",
            "null",
            "-",
        ])
        .output()
        .await;

    matches!(output, Ok(out) if out.status.success())
}

async fn test_ddagrab(app: &AppHandle) -> bool {
    let Ok(cmd) = app.shell().sidecar("ffmpeg") else {
        return false;
    };

    let output = cmd
        .args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "ddagrab=framerate=30",
            "-vf",
            "hwdownload,format=bgra",
            "-frames:v",
            "1",
            "-f",
            "null",
            "-",
        ])
        .output()
        .await;

    matches!(output, Ok(out) if out.status.success())
}

pub async fn detect_hardware(app: &AppHandle) -> HardwareProfile {
    let candidates = [
        ("h264_nvenc", "NVIDIA NVENC (Dedicated GPU)", true),
        ("h264_qsv", "Intel QuickSync (Integrated GPU)", true),
        ("h264_amf", "AMD AMF (GPU / APU)", true),
        ("h264_mf", "Windows Media Foundation (Hardware)", true),
    ];

    let mut available_encoders = Vec::new();
    for (id, label, is_hardware) in candidates {
        if test_encoder(app, id).await {
            available_encoders.push(EncoderOption {
                id: id.to_string(),
                label: label.to_string(),
                is_hardware,
            });
        }
    }

    // Always include CPU software fallback as a selectable option
    available_encoders.push(EncoderOption {
        id: "libx264".to_string(),
        label: "CPU Software (x264 Ultrafast)".to_string(),
        is_hardware: false,
    });

    let recommended_encoder = available_encoders[0].id.clone();

    let mut available_captures = Vec::new();
    if test_ddagrab(app).await {
        available_captures.push(CaptureOption {
            id: "ddagrab".to_string(),
            label: "DXGI Desktop Duplication (GPU)".to_string(),
        });
    }
    available_captures.push(CaptureOption {
        id: "gdigrab".to_string(),
        label: "Windows GDI Capture (Fallback)".to_string(),
    });

    let recommended_capture = available_captures[0].id.clone();

    HardwareProfile {
        recommended_encoder,
        available_encoders,
        recommended_capture,
        available_captures,
    }
}