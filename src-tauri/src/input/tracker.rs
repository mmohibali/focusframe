use crate::capture::targets::CaptureRegion;
use rdev::{listen, Button, Event, EventType};
use serde::Serialize;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Instant;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InputEventRecord {
    /// Milliseconds elapsed since recording start
    pub t: u64,
    /// "move" | "clickDown" | "clickUp" | "scroll" | "manualZoom"
    pub kind: &'static str,
    /// Normalized [0.0, 1.0] cursor position relative to captured region
    pub x: f64,
    pub y: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub button: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub delta_y: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TelemetryTrack {
    pub version: u32,
    pub mode: String,
    pub fps: u32,
    pub capture_region: CaptureRegion,
    pub cursor_hidden: bool,
    pub duration_ms: u64,
    pub events: Vec<InputEventRecord>,
}

struct ActiveInputSession {
    mode: String,
    fps: u32,
    region: CaptureRegion,
    cursor_hidden: bool,
    started_at: Instant,
    last_move_ms: u64,
    last_move_px: (f64, f64),
    events: Vec<InputEventRecord>,
}

struct TrackerInner {
    is_recording: AtomicBool,
    last_cursor: Mutex<(f64, f64)>,
    session: Mutex<Option<ActiveInputSession>>,
}

#[derive(Clone)]
pub struct InputTracker {
    inner: Arc<TrackerInner>,
}

impl InputTracker {
    pub fn spawn() -> Self {
        let inner = Arc::new(TrackerInner {
            is_recording: AtomicBool::new(false),
            last_cursor: Mutex::new((0.0, 0.0)),
            session: Mutex::new(None),
        });

        let hook_inner = Arc::clone(&inner);
        thread::spawn(move || {
            if let Err(err) = listen(move |event| handle_rdev_event(&hook_inner, event)) {
                eprintln!("[input] global rdev hook exited: {err:?}");
            }
        });

        Self { inner }
    }

    pub fn start_session(
        &self,
        mode: String,
        fps: u32,
        region: CaptureRegion,
        cursor_hidden: bool,
        started_at: Instant,
    ) {
        let current = self
            .inner
            .last_cursor
            .lock()
            .map(|p| *p)
            .unwrap_or((region.x as f64 + region.width as f64 * 0.5, region.y as f64 + region.height as f64 * 0.5));

        let (nx, ny) = normalize(current.0, current.1, region);
        let initial_event = InputEventRecord {
            t: 0,
            kind: "move",
            x: nx,
            y: ny,
            button: None,
            delta_y: None,
        };

        if let Ok(mut guard) = self.inner.session.lock() {
            *guard = Some(ActiveInputSession {
                mode,
                fps,
                region,
                cursor_hidden,
                started_at,
                last_move_ms: 0,
                last_move_px: current,
                events: vec![initial_event],
            });
            self.inner.is_recording.store(true, Ordering::Release);
        }
    }

    pub fn record_manual_zoom(&self) -> Result<u64, String> {
        if !self.inner.is_recording.load(Ordering::Acquire) {
            return Err("No active recording for manual zoom marker.".into());
        }

        let pos = self
            .inner
            .last_cursor
            .lock()
            .map(|p| *p)
            .unwrap_or((0.0, 0.0));

        let mut guard = self
            .inner
            .session
            .lock()
            .map_err(|_| "Input tracker lock poisoned")?;
        let Some(session) = guard.as_mut() else {
            return Err("No active recording session.".into());
        };

        let t = session.started_at.elapsed().as_millis() as u64;
        let (nx, ny) = normalize(pos.0, pos.1, session.region);
        session.events.push(InputEventRecord {
            t,
            kind: "manualZoom",
            x: nx,
            y: ny,
            button: None,
            delta_y: None,
        });

        Ok(t)
    }

    pub fn stop_and_save(&self, output_path: &Path) -> Result<usize, String> {
        self.inner.is_recording.store(false, Ordering::Release);

        let session = {
            let mut guard = self
                .inner
                .session
                .lock()
                .map_err(|_| "Input tracker lock poisoned")?;
            guard.take()
        };

        let Some(session) = session else {
            return Ok(0);
        };

        let event_count = session.events.len();
        let track = TelemetryTrack {
            version: 1,
            mode: session.mode,
            fps: session.fps,
            capture_region: session.region,
            cursor_hidden: session.cursor_hidden,
            duration_ms: session.started_at.elapsed().as_millis() as u64,
            events: session.events,
        };

        let json = serde_json::to_string_pretty(&track)
            .map_err(|e| format!("Failed to serialize telemetry JSON: {e}"))?;
        std::fs::write(output_path, json)
            .map_err(|e| format!("Failed to write events.json: {e}"))?;

        Ok(event_count)
    }
}

fn normalize(global_x: f64, global_y: f64, region: CaptureRegion) -> (f64, f64) {
    let w = (region.width.max(1)) as f64;
    let h = (region.height.max(1)) as f64;
    let nx = ((global_x - region.x as f64) / w).clamp(0.0, 1.0);
    let ny = ((global_y - region.y as f64) / h).clamp(0.0, 1.0);
    // Round to 4 decimals for compact, crisp JSON
    ((nx * 10000.0).round() / 10000.0, (ny * 10000.0).round() / 10000.0)
}

fn map_button(btn: Button) -> &'static str {
    match btn {
        Button::Left => "left",
        Button::Right => "right",
        Button::Middle => "middle",
        _ => "other",
    }
}

fn handle_rdev_event(inner: &TrackerInner, event: Event) {
    if let EventType::MouseMove { x, y } = event.event_type {
        if let Ok(mut pos) = inner.last_cursor.lock() {
            *pos = (x, y);
        }
    }

    // Fast atomic exit (~2ns) when not actively recording
    if !inner.is_recording.load(Ordering::Acquire) {
        return;
    }

    let Ok(mut guard) = inner.session.lock() else {
        return;
    };
    let Some(session) = guard.as_mut() else {
        return;
    };

    let t = session.started_at.elapsed().as_millis() as u64;

    match event.event_type {
        EventType::MouseMove { x, y } => {
            // Throttle moves to max ~120 Hz and >= 2px movement so JSON stays lightweight
            let dx = x - session.last_move_px.0;
            let dy = y - session.last_move_px.1;
            if t.saturating_sub(session.last_move_ms) < 8 || (dx * dx + dy * dy) < 4.0 {
                return;
            }
            session.last_move_ms = t;
            session.last_move_px = (x, y);

            let (nx, ny) = normalize(x, y, session.region);
            session.events.push(InputEventRecord {
                t,
                kind: "move",
                x: nx,
                y: ny,
                button: None,
                delta_y: None,
            });
        }
        EventType::ButtonPress(btn) => {
            let (x, y) = inner.last_cursor.lock().map(|p| *p).unwrap_or((0.0, 0.0));
            let (nx, ny) = normalize(x, y, session.region);
            session.events.push(InputEventRecord {
                t,
                kind: "clickDown",
                x: nx,
                y: ny,
                button: Some(map_button(btn)),
                delta_y: None,
            });
        }
        EventType::ButtonRelease(btn) => {
            let (x, y) = inner.last_cursor.lock().map(|p| *p).unwrap_or((0.0, 0.0));
            let (nx, ny) = normalize(x, y, session.region);
            session.events.push(InputEventRecord {
                t,
                kind: "clickUp",
                x: nx,
                y: ny,
                button: Some(map_button(btn)),
                delta_y: None,
            });
        }
        EventType::Wheel { delta_y, .. } => {
            let (x, y) = inner.last_cursor.lock().map(|p| *p).unwrap_or((0.0, 0.0));
            let (nx, ny) = normalize(x, y, session.region);
            session.events.push(InputEventRecord {
                t,
                kind: "scroll",
                x: nx,
                y: ny,
                button: None,
                delta_y: Some(delta_y),
            });
        }
        _ => {}
    }
}