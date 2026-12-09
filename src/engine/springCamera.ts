import type {
  BakedCameraTrack,
  CameraState,
  InputEventRecord,
  SpringConfig,
  ZoomKeyframe,
} from "../types/telemetry";
import { clampCameraTarget, resolveTargetCameraAt } from "./zoomCluster";

export const DEFAULT_SPRING: SpringConfig = {
  stiffness: 180,
  damping: 26,
  mass: 1,
};

interface SpringAxis {
  value: number;
  velocity: number;
}

function stepSpring(axis: SpringAxis, target: number, cfg: SpringConfig, dtSec: number): void {
  const force = -cfg.stiffness * (axis.value - target) - cfg.damping * axis.velocity;
  const accel = force / cfg.mass;
  axis.velocity += accel * dtSec;
  axis.value += axis.velocity * dtSec;
}

/**
 * Pre-simulates the spring camera across the full timeline using fixed 120 Hz
 * physics sub-steps. Guarantees O(1) timeline scrubbing and 100% deterministic
 * frame-by-frame export.
 */
export function bakeCameraTrack(
  durationMs: number,
  keyframes: ZoomKeyframe[],
  spring: SpringConfig = DEFAULT_SPRING,
  sampleFps = 60
): BakedCameraTrack {
  const safeDuration = Math.max(0, durationMs);
  const sampleIntervalMs = 1000 / sampleFps;
  const totalSamples = Math.max(1, Math.ceil(safeDuration / sampleIntervalMs) + 1);

  const scaleAxis: SpringAxis = { value: 1, velocity: 0 };
  const xAxis: SpringAxis = { value: 0.5, velocity: 0 };
  const yAxis: SpringAxis = { value: 0.5, velocity: 0 };

  // Two 120 Hz physics sub-steps per 60 FPS video frame for numerical stability
  const subSteps = 2;
  const subDtMs = sampleIntervalMs / subSteps;
  const subDtSec = subDtMs / 1000;

  const samples: CameraState[] = [];

  for (let i = 0; i < totalSamples; i++) {
    const tMs = i * sampleIntervalMs;

    if (i > 0) {
      for (let s = 0; s < subSteps; s++) {
        const subTime = (i - 1) * sampleIntervalMs + (s + 1) * subDtMs;
        const target = resolveTargetCameraAt(keyframes, subTime);
        stepSpring(scaleAxis, target.scale, spring, subDtSec);
        stepSpring(xAxis, target.x, spring, subDtSec);
        stepSpring(yAxis, target.y, spring, subDtSec);
      }
    }

    const safeScale = Math.max(1, scaleAxis.value);
    const clamped = clampCameraTarget(xAxis.value, yAxis.value, safeScale);
    samples.push({
      scale: safeScale,
      x: clamped.x,
      y: clamped.y,
    });
  }

  return {
    sampleIntervalMs,
    durationMs: safeDuration,
    samples,
  };
}

/**
 * Samples the baked spring camera at any arbitrary timestamp `tMs` with linear interpolation.
 */
export function sampleCameraAt(baked: BakedCameraTrack, tMs: number): CameraState {
  if (baked.samples.length === 0) {
    return { scale: 1, x: 0.5, y: 0.5 };
  }

  const clampedT = Math.max(0, Math.min(baked.durationMs, tMs));
  const exactIdx = clampedT / baked.sampleIntervalMs;
  const i0 = Math.min(baked.samples.length - 1, Math.floor(exactIdx));
  const i1 = Math.min(baked.samples.length - 1, i0 + 1);
  const alpha = exactIdx - i0;

  const a = baked.samples[i0];
  const b = baked.samples[i1];

  return {
    scale: a.scale + (b.scale - a.scale) * alpha,
    x: a.x + (b.x - a.x) * alpha,
    y: a.y + (b.y - a.y) * alpha,
  };
}

/**
 * Interpolates the smoothed cursor position at `tMs` from raw mouse telemetry.
 */
export function sampleCursorAt(
  events: InputEventRecord[],
  tMs: number
): { x: number; y: number } {
  if (events.length === 0) {
    return { x: 0.5, y: 0.5 };
  }

  let prev = events[0];
  for (let i = 1; i < events.length; i++) {
    const curr = events[i];
    if (curr.t >= tMs) {
      const span = curr.t - prev.t;
      if (span <= 0) {
        return { x: curr.x, y: curr.y };
      }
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