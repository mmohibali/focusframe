import type {
  InputEventRecord,
  TelemetryTrack,
  ZoomClusterOptions,
  ZoomKeyframe,
} from "../types/telemetry";

export const DEFAULT_ZOOM_OPTIONS: Required<ZoomClusterOptions> = {
  zoomScale: 1.8,
  leadInMs: 350,
  holdAfterMs: 1400,
  clusterGapMs: 1800,
  manualOnly: false,
};

/**
 * Clamps a normalized focal point (x, y) so a viewport zoomed by `scale`
 * never extends outside the [0, 1] video frame.
 */
export function clampCameraTarget(
  x: number,
  y: number,
  scale: number
): { x: number; y: number } {
  if (scale <= 1) {
    return { x: 0.5, y: 0.5 };
  }
  const halfSpan = 0.5 / scale;
  const min = halfSpan;
  const max = 1 - halfSpan;

  return {
    x: Math.min(max, Math.max(min, x)),
    y: Math.min(max, Math.max(min, y)),
  };
}

/**
 * Groups clickDown and manualZoom events into smooth, non-overlapping zoom keyframes.
 * In gameplay mode (or when manualOnly is true), normal clicks are ignored so
 * only explicit Ctrl+Shift+Z markers trigger zoom.
 */
export function buildZoomKeyframes(
  track: TelemetryTrack,
  options: ZoomClusterOptions = {}
): ZoomKeyframe[] {
  const cfg: Required<ZoomClusterOptions> = {
    ...DEFAULT_ZOOM_OPTIONS,
    manualOnly: options.manualOnly ?? track.mode === "gameplay",
    ...options,
  };

  const triggers: InputEventRecord[] = track.events
    .filter((ev) => {
      if (ev.kind === "manualZoom") return true;
      if (!cfg.manualOnly && ev.kind === "clickDown" && ev.button !== "middle") {
        return true;
      }
      return false;
    })
    .sort((a, b) => a.t - b.t);

  if (triggers.length === 0) {
    return [];
  }

  const clusters: InputEventRecord[][] = [];
  let current: InputEventRecord[] = [triggers[0]];

  for (let i = 1; i < triggers.length; i++) {
    const prev = current[current.length - 1];
    const next = triggers[i];

    if (next.t - prev.t <= cfg.clusterGapMs) {
      current.push(next);
    } else {
      clusters.push(current);
      current = [next];
    }
  }
  clusters.push(current);

  const duration = Math.max(track.durationMs, triggers[triggers.length - 1].t + cfg.holdAfterMs);

  return clusters.map((cluster, idx) => {
    const first = cluster[0];
    const last = cluster[cluster.length - 1];
    const hasManual = cluster.some((e) => e.kind === "manualZoom");

    const startMs = Math.max(0, first.t - cfg.leadInMs);
    const endMs = Math.min(duration, last.t + cfg.holdAfterMs);

    const waypoints = cluster.map((ev) => {
      const clamped = clampCameraTarget(ev.x, ev.y, cfg.zoomScale);
      return { t: ev.t, x: clamped.x, y: clamped.y };
    });

    // Primary focal point defaults to the first trigger in the cluster
    const primary = waypoints[0];

    return {
      id: `zoom-${idx + 1}`,
      startMs,
      endMs,
      scale: cfg.zoomScale,
      x: primary.x,
      y: primary.y,
      source: hasManual ? "manual" : "auto-click",
      waypoints,
    };
  });
}

/**
 * Resolves the desired camera target (scale, x, y) at timestamp `tMs` before spring smoothing.
 */
export function resolveTargetCameraAt(
  keyframes: ZoomKeyframe[],
  tMs: number
): { scale: number; x: number; y: number } {
  for (const kf of keyframes) {
    if (tMs >= kf.startMs && tMs <= kf.endMs) {
      // Glide smoothly through waypoints inside a multi-click cluster
      let activeX = kf.x;
      let activeY = kf.y;

      for (const wp of kf.waypoints) {
        if (wp.t <= tMs) {
          activeX = wp.x;
          activeY = wp.y;
        } else {
          break;
        }
      }

      const clamped = clampCameraTarget(activeX, activeY, kf.scale);
      return { scale: kf.scale, x: clamped.x, y: clamped.y };
    }
  }

  return { scale: 1, x: 0.5, y: 0.5 };
}