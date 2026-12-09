import type { CanvasAspectRatio } from "../types/studio";
import type { CameraState, InputEventRecord } from "../types/telemetry";

export interface CursorSample {
  x: number;
  y: number;
  isPressed: boolean;
}

export interface BakedCursorTrack {
  sampleIntervalMs: number;
  durationMs: number;
  samples: CursorSample[];
}

export interface ActiveRipple {
  x: number;
  y: number;
  /** Normalized animation progress in [0, 1] */
  progress: number;
  button: string;
}

export interface FrameRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface SpringAxis {
  value: number;
  velocity: number;
}

function stepAxis(axis: SpringAxis, target: number, stiffness: number, damping: number, dt: number) {
  const accel = -stiffness * (axis.value - target) - damping * axis.velocity;
  axis.velocity += accel * dt;
  axis.value += axis.velocity * dt;
}

function sampleRawCursor(
  events: InputEventRecord[],
  tMs: number
): { x: number; y: number } {
  if (events.length === 0) return { x: 0.5, y: 0.5 };
  let prev = events[0];
  for (let i = 1; i < events.length; i++) {
    const curr = events[i];
    if (curr.t >= tMs) {
      const span = curr.t - prev.t;
      if (span <= 0) return { x: curr.x, y: curr.y };
      const alpha = Math.max(0, Math.min(1, (tMs - prev.t) / span));
      return {
        x: prev.x + (curr.x - prev.x) * alpha,
        y: prev.y + (curr.y - prev.y) * alpha,
      };
    }
    prev = curr;
  }
  return { x: prev.x, y: prev.y };
}

/**
 * Resolves output canvas pixel dimensions (always even for H.264/NV12 export)
 * based on the selected aspect ratio preset.
 */
export function resolveCanvasDimensions(
  videoW: number,
  videoH: number,
  aspectRatio: CanvasAspectRatio
): { width: number; height: number } {
  switch (aspectRatio) {
    case "16:9":
      return { width: 1920, height: 1080 };
    case "9:16":
      return { width: 1080, height: 1920 };
    case "1:1":
      return { width: 1080, height: 1080 };
    default:
      return {
        width: Math.max(2, videoW & ~1),
        height: Math.max(2, videoH & ~1),
      };
  }
}

/**
 * Pre-bakes a fast, jitter-free spring-smoothed cursor track and mouse button state
 * from raw telemetry events. Deterministic for both live preview and FFmpeg export.
 */
export function bakeCursorTrack(
  durationMs: number,
  events: InputEventRecord[],
  sampleFps = 60
): BakedCursorTrack {
  const safeDuration = Math.max(0, durationMs);
  const sampleIntervalMs = 1000 / sampleFps;
  const totalSamples = Math.max(1, Math.ceil(safeDuration / sampleIntervalMs) + 1);

  if (events.length === 0) {
    return {
      sampleIntervalMs,
      durationMs: safeDuration,
      samples: [],
    };
  }

  const initial = sampleRawCursor(events, 0);
  const xAxis: SpringAxis = { value: initial.x, velocity: 0 };
  const yAxis: SpringAxis = { value: initial.y, velocity: 0 };

  const stiffness = 360;
  const damping = 38;
  const subSteps = 2;
  const subDtMs = sampleIntervalMs / subSteps;
  const subDtSec = subDtMs / 1000;

  let pressed = false;
  let evIdx = 0;

  const samples: CursorSample[] = [];

  for (let i = 0; i < totalSamples; i++) {
    const tMs = i * sampleIntervalMs;

    while (evIdx < events.length && events[evIdx].t <= tMs) {
      const kind = events[evIdx].kind;
      if (kind === "clickDown") pressed = true;
      else if (kind === "clickUp") pressed = false;
      evIdx++;
    }

    if (i > 0) {
      for (let s = 0; s < subSteps; s++) {
        const subT = (i - 1) * sampleIntervalMs + (s + 1) * subDtMs;
        const target = sampleRawCursor(events, subT);
        stepAxis(xAxis, target.x, stiffness, damping, subDtSec);
        stepAxis(yAxis, target.y, stiffness, damping, subDtSec);
      }
    }

    samples.push({
      x: Math.max(0, Math.min(1, xAxis.value)),
      y: Math.max(0, Math.min(1, yAxis.value)),
      isPressed: pressed,
    });
  }

  return {
    sampleIntervalMs,
    durationMs: safeDuration,
    samples,
  };
}

export function sampleCursorStateAt(
  baked: BakedCursorTrack,
  tMs: number
): CursorSample | null {
  if (baked.samples.length === 0) return null;

  const clampedT = Math.max(0, Math.min(baked.durationMs, tMs));
  const exactIdx = clampedT / baked.sampleIntervalMs;
  const i0 = Math.min(baked.samples.length - 1, Math.floor(exactIdx));
  const i1 = Math.min(baked.samples.length - 1, i0 + 1);
  const alpha = exactIdx - i0;

  const a = baked.samples[i0];
  const b = baked.samples[i1];

  return {
    x: a.x + (b.x - a.x) * alpha,
    y: a.y + (b.y - a.y) * alpha,
    isPressed: a.isPressed,
  };
}

/**
 * Returns all active click-ripple animations at timestamp `tMs`.
 */
export function getActiveRipples(
  events: InputEventRecord[],
  tMs: number,
  rippleDurationMs = 520
): ActiveRipple[] {
  const ripples: ActiveRipple[] = [];
  for (const ev of events) {
    if (ev.kind !== "clickDown") continue;
    const age = tMs - ev.t;
    if (age >= 0 && age <= rippleDurationMs) {
      ripples.push({
        x: ev.x,
        y: ev.y,
        progress: age / rippleDurationMs,
        button: ev.button ?? "left",
      });
    }
  }
  return ripples;
}

/**
 * Computes the inner rectangle where the video is drawn inside the canvas
 * given padding and normalized horizontal/vertical alignment (0..1).
 */
export function computeVideoFrameRect(
  canvasW: number,
  canvasH: number,
  videoW: number,
  videoH: number,
  paddingPct: number,
  alignX = 0.5,
  alignY = 0.5
): FrameRect {
  const safePad = Math.max(0, Math.min(35, paddingPct)) / 100;
  const availW = canvasW * (1 - safePad * 2);
  const availH = canvasH * (1 - safePad * 2);

  let drawW = availW;
  let drawH = availH;

  if (videoW > 0 && videoH > 0) {
    const videoAspect = videoW / videoH;
    const availAspect = availW / availH;

    if (videoAspect > availAspect) {
      drawH = availW / videoAspect;
    } else {
      drawW = availH * videoAspect;
    }
  }

  const ax = Math.max(0, Math.min(1, alignX));
  const ay = Math.max(0, Math.min(1, alignY));
  const slackX = Math.max(0, canvasW - drawW);
  const slackY = Math.max(0, canvasH - drawH);

  return {
    x: slackX * ax,
    y: slackY * ay,
    width: drawW,
    height: drawH,
  };
}

/**
 * Projects a normalized [0, 1] point in raw video space onto canvas pixel coordinates,
 * accounting for both camera zoom/pan and the positioned inner frame rectangle.
 */
export function projectVideoPointToCanvas(
  normX: number,
  normY: number,
  camera: CameraState,
  frame: FrameRect
): { x: number; y: number } {
  const s = Math.max(1, camera.scale);
  const viewW = 1 / s;
  const viewH = 1 / s;
  const viewX = Math.max(0, Math.min(1 - viewW, camera.x - viewW / 2));
  const viewY = Math.max(0, Math.min(1 - viewH, camera.y - viewH / 2));

  const u = (normX - viewX) / viewW;
  const v = (normY - viewY) / viewH;

  return {
    x: frame.x + u * frame.width,
    y: frame.y + v * frame.height,
  };
}