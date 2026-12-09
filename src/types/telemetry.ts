export type InputEventKind = "move" | "clickDown" | "clickUp" | "scroll" | "manualZoom";

export interface InputEventRecord {
  t: number;
  kind: InputEventKind;
  x: number;
  y: number;
  button?: "left" | "right" | "middle" | "other";
  deltaY?: number;
}

export interface CaptureRegion {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface TelemetryTrack {
  version: number;
  mode: "creator" | "gameplay" | string;
  fps: number;
  captureRegion: CaptureRegion;
  cursorHidden: boolean;
  durationMs: number;
  events: InputEventRecord[];
}

export interface ZoomWaypoint {
  t: number;
  x: number;
  y: number;
}

export interface ZoomKeyframe {
  id: string;
  startMs: number;
  endMs: number;
  scale: number;
  x: number;
  y: number;
  source: "auto-click" | "manual";
  waypoints: ZoomWaypoint[];
}

export interface ZoomClusterOptions {
  /** Target zoom magnification (default: 1.8) */
  zoomScale?: number;
  /** Lead-in before a click/marker so zoom arrives smoothly (default: 350ms) */
  leadInMs?: number;
  /** How long to hold zoom after the last click in a cluster (default: 1400ms) */
  holdAfterMs?: number;
  /** Maximum gap between consecutive clicks to merge into one smooth cluster (default: 1800ms) */
  clusterGapMs?: number;
  /** If true, ignores normal clicks and only zooms on Ctrl+Shift+Z manualZoom markers */
  manualOnly?: boolean;
}

export interface SpringConfig {
  /** Higher = snappier zoom (default: 180) */
  stiffness: number;
  /** Controls overshoot; ~26 is critically smooth for stiffness 180 */
  damping: number;
  /** Camera inertia (default: 1) */
  mass: number;
}

export interface CameraState {
  scale: number;
  x: number;
  y: number;
}

export interface BakedCameraTrack {
  sampleIntervalMs: number;
  durationMs: number;
  samples: CameraState[];
}