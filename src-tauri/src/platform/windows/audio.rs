use crate::audio::{AudioAppInfo, AudioCaptureConfig, AudioDeviceInfo, AudioSourcesSnapshot};
use hound::{SampleFormat, WavSpec, WavWriter};
use std::collections::{BTreeMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread::{self, JoinHandle};
use std::time::Instant;
use sysinfo::{Pid, ProcessesToUpdate, System};
use wasapi::{
    initialize_mta, AudioClient, DeviceEnumerator, Direction, SampleType, StreamMode, WaveFormat,
};
use windows_sys::Win32::Foundation::{BOOL, HWND, LPARAM};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GetWindow, GetWindowTextLengthW, GetWindowTextW, GetWindowThreadProcessId,
    IsWindowVisible, GW_OWNER,
};

const SAMPLE_RATE: u32 = 48_000;
const CHANNELS: u16 = 2;
const BYTES_PER_FRAME: usize = 4; // 2 channels * 16-bit (2 bytes)

enum SourceKind {
    SystemLoopback,
    AppLoopback(u32),
    Microphone(String),
}

pub struct AudioCaptureSession {
    stop_flag: Arc<AtomicBool>,
    workers: Vec<JoinHandle<Option<PathBuf>>>,
}

struct WindowEntry {
    pid: u32,
    title: String,
}

unsafe extern "system" fn enum_windows_cb(hwnd: HWND, lparam: LPARAM) -> BOOL {
    unsafe {
        if IsWindowVisible(hwnd) == 0 {
            return 1;
        }
        if !GetWindow(hwnd, GW_OWNER).is_null() {
            return 1;
        }

        let len = GetWindowTextLengthW(hwnd);
        if len <= 0 {
            return 1;
        }

        let mut buf = vec![0u16; (len + 1) as usize];
        let copied = GetWindowTextW(hwnd, buf.as_mut_ptr(), buf.len() as i32);
        if copied <= 0 {
            return 1;
        }

        let title = String::from_utf16_lossy(&buf[..copied as usize])
            .trim()
            .to_string();
        if title.is_empty() {
            return 1;
        }

        let mut pid: u32 = 0;
        GetWindowThreadProcessId(hwnd, &mut pid);
        if pid != 0 {
            let list = &mut *(lparam as *mut Vec<WindowEntry>);
            list.push(WindowEntry { pid, title });
        }

        1
    }
}

fn enumerate_visible_windows() -> Vec<WindowEntry> {
    let mut entries = Vec::new();
    unsafe {
        EnumWindows(
            Some(enum_windows_cb),
            &mut entries as *mut Vec<WindowEntry> as LPARAM,
        );
    }
    entries
}

pub fn list_audio_sources() -> Result<AudioSourcesSnapshot, String> {
    let _ = initialize_mta();
    let mut microphones = Vec::new();

    if let Ok(enumerator) = DeviceEnumerator::new() {
        let default_mic_id = enumerator
            .get_default_device(Direction::Capture)
            .ok()
            .and_then(|d| d.get_id().ok());

        if let Ok(collection) = enumerator.get_device_collection(Direction::Capture) {
            let count = collection.get_nbr_devices().unwrap_or(0);
            for i in 0..count {
                if let Ok(dev) = collection.get_device_at_index(i) {
                    if let (Ok(id), Ok(name)) = (dev.get_id(), dev.get_friendlyname()) {
                        let is_default = default_mic_id.as_deref() == Some(id.as_str());
                        microphones.push(AudioDeviceInfo {
                            id,
                            name,
                            is_default,
                        });
                    }
                }
            }
        }
    }

    let mut sys = System::new();
    sys.refresh_processes(ProcessesToUpdate::All, true);
    let self_pid = std::process::id();

    let ignored_exes = [
        "applicationframehost.exe",
        "textinputhost.exe",
        "shellexperiencehost.exe",
        "searchhost.exe",
        "startmenuexperiencehost.exe",
        "systemsettings.exe",
    ];

    // Deduplicate by process ID so each running desktop app appears once with its active window title
    let mut by_pid: BTreeMap<u32, AudioAppInfo> = BTreeMap::new();
    for win in enumerate_visible_windows() {
        if win.pid == self_pid {
            continue;
        }
        let exe_name = sys
            .process(Pid::from_u32(win.pid))
            .map(|p| p.name().to_string_lossy().to_string())
            .unwrap_or_default();

        let lower = exe_name.to_lowercase();
        if lower.is_empty() || ignored_exes.contains(&lower.as_str()) {
            continue;
        }

        let display_name = exe_name
            .trim_end_matches(".exe")
            .trim_end_matches(".EXE")
            .to_string();

        by_pid
            .entry(win.pid)
            .and_modify(|existing| {
                if !existing.window_title.contains(&win.title) {
                    existing.window_title.push_str(" | ");
                    existing.window_title.push_str(&win.title);
                }
            })
            .or_insert(AudioAppInfo {
                pid: win.pid,
                name: display_name,
                window_title: win.title,
            });
    }

    let mut apps: Vec<AudioAppInfo> = by_pid.into_values().collect();
    apps.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));

    Ok(AudioSourcesSnapshot { microphones, apps })
}

impl AudioCaptureSession {
    pub fn start(
        config: &AudioCaptureConfig,
        output_dir: &Path,
        prefix: &str,
    ) -> Result<Self, String> {
        let mut sources: Vec<(SourceKind, PathBuf)> = Vec::new();

        match config.desktop_mode.as_str() {
            "system" => {
                sources.push((
                    SourceKind::SystemLoopback,
                    output_dir.join(format!("{prefix}_sys.wav")),
                ));
            }
            "apps" => {
                for (idx, &pid) in config.app_pids.iter().enumerate() {
                    sources.push((
                        SourceKind::AppLoopback(pid),
                        output_dir.join(format!("{prefix}_app_{idx}.wav")),
                    ));
                }
            }
            _ => {}
        }

        if let Some(ref mic_id) = config.mic_device_id {
            if !mic_id.is_empty() {
                sources.push((
                    SourceKind::Microphone(mic_id.clone()),
                    output_dir.join(format!("{prefix}_mic.wav")),
                ));
            }
        }

        let stop_flag = Arc::new(AtomicBool::new(false));
        let start_instant = Instant::now();
        let mut workers = Vec::new();

        for (kind, wav_path) in sources {
            let flag = Arc::clone(&stop_flag);
            let handle = thread::spawn(move || {
                match capture_thread(kind, wav_path.clone(), flag, start_instant) {
                    Ok(true) => Some(wav_path),
                    Ok(false) => {
                        let _ = std::fs::remove_file(&wav_path);
                        None
                    }
                    Err(err) => {
                        eprintln!("[audio] capture thread error: {err}");
                        let _ = std::fs::remove_file(&wav_path);
                        None
                    }
                }
            });
            workers.push(handle);
        }

        Ok(Self { stop_flag, workers })
    }

    pub fn stop(self) -> Vec<PathBuf> {
        self.stop_flag.store(true, Ordering::Relaxed);
        let mut files = Vec::new();
        for worker in self.workers {
            if let Ok(Some(path)) = worker.join() {
                files.push(path);
            }
        }
        files
    }
}

fn open_client(kind: &SourceKind) -> Result<AudioClient, String> {
    match kind {
        SourceKind::SystemLoopback => {
            let enumerator = DeviceEnumerator::new().map_err(|e| format!("Enumerator: {e}"))?;
            let device = enumerator
                .get_default_device(Direction::Render)
                .map_err(|e| format!("Default render device: {e}"))?;
            device
                .get_iaudioclient()
                .map_err(|e| format!("AudioClient: {e}"))
        }
        SourceKind::AppLoopback(pid) => {
            AudioClient::new_application_loopback_client(*pid, true)
                .map_err(|e| format!("App loopback PID {pid}: {e}"))
        }
        SourceKind::Microphone(id) => {
            let enumerator = DeviceEnumerator::new().map_err(|e| format!("Enumerator: {e}"))?;
            let device = enumerator
                .get_device(id)
                .map_err(|e| format!("Mic device: {e}"))?;
            device
                .get_iaudioclient()
                .map_err(|e| format!("Mic AudioClient: {e}"))
        }
    }
}

fn capture_thread(
    kind: SourceKind,
    wav_path: PathBuf,
    stop_flag: Arc<AtomicBool>,
    start_instant: Instant,
) -> Result<bool, String> {
    let _ = initialize_mta();

    let mut client = open_client(&kind)?;
    let desired_format = WaveFormat::new(
        16,
        16,
        SampleType::Int,
        SAMPLE_RATE as usize,
        CHANNELS as usize,
        None,
    );

    let mode = StreamMode::EventsShared {
        autoconvert: true,
        buffer_duration_hns: 1_000_000, // 100ms buffer prevents dropouts under heavy GPU/CPU load
    };

    client
        .initialize_client(&desired_format, Direction::Capture, mode, None)
        .map_err(|e| format!("initialize_client: {e}"))?;

    let event_handle = client
        .set_get_eventhandle()
        .map_err(|e| format!("set_get_eventhandle: {e}"))?;
    let capture_client = client
        .get_audiocaptureclient()
        .map_err(|e| format!("get_audiocaptureclient: {e}"))?;

    let spec = WavSpec {
        channels: CHANNELS,
        sample_rate: SAMPLE_RATE,
        bits_per_sample: 16,
        sample_format: SampleFormat::Int,
    };
    let mut writer = WavWriter::create(&wav_path, spec).map_err(|e| format!("WavWriter: {e}"))?;

    client
        .start_stream()
        .map_err(|e| format!("start_stream: {e}"))?;

    let mut deque: VecDeque<u8> = VecDeque::with_capacity(SAMPLE_RATE as usize * BYTES_PER_FRAME);
    let mut frames_written: u64 = 0;

    while !stop_flag.load(Ordering::Relaxed) {
        let got_event = event_handle.wait_for_event(50).is_ok();

        if got_event {
            let _ = capture_client.read_from_device_to_deque(&mut deque);
        }

        let target_frames = (start_instant.elapsed().as_secs_f64() * SAMPLE_RATE as f64) as u64;
        let incoming_frames = (deque.len() / BYTES_PER_FRAME) as u64;

        // Only pad silence if a true silence gap (>200ms = 9600 frames) occurs
        if incoming_frames == 0 {
            if target_frames > frames_written + 9600 {
                let pad_frames = target_frames - frames_written;
                for _ in 0..(pad_frames * CHANNELS as u64) {
                    let _ = writer.write_sample(0i16);
                }
                frames_written += pad_frames;
            }
            continue;
        }

        if target_frames > frames_written + incoming_frames + 9600 {
            let gap_frames = target_frames - frames_written - incoming_frames;
            for _ in 0..(gap_frames * CHANNELS as u64) {
                let _ = writer.write_sample(0i16);
            }
            frames_written += gap_frames;
        }

        while deque.len() >= BYTES_PER_FRAME {
            for _ in 0..CHANNELS {
                let lo = deque.pop_front().unwrap_or(0);
                let hi = deque.pop_front().unwrap_or(0);
                let sample = i16::from_le_bytes([lo, hi]);
                let _ = writer.write_sample(sample);
            }
            frames_written += 1;
        }
    }

    let _ = client.stop_stream();
    writer.finalize().map_err(|e| format!("finalize: {e}"))?;
    Ok(frames_written > 0)
}