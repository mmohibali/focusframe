import { describe, expect, it } from "vitest";
import type { TelemetryTrack } from "../types/telemetry";
import { buildZoomKeyframes, clampCameraTarget } from "./zoomCluster";
import { bakeCameraTrack, sampleCameraAt, sampleCursorAt } from "./springCamera";

function makeTrack(overrides: Partial<TelemetryTrack> = {}): TelemetryTrack {
  return {
    version: 1,
    mode: "creator",
    fps: 60,
    captureRegion: { x: 0, y: 0, width: 1280, height: 1024 },
    cursorHidden: false,
    durationMs: 12000,
    events: [],
    ...overrides,
  };
}

describe("Zoom Cluster Engine", () => {
  it("merges rapid clicks within the cluster gap into one smooth keyframe", () => {
    const track = makeTrack({
      events: [
        { t: 1000, kind: "clickDown", x: 0.4, y: 0.4, button: "left" },
        { t: 1900, kind: "clickDown", x: 0.6, y: 0.5, button: "left" },
        { t: 7000, kind: "clickDown", x: 0.2, y: 0.3, button: "left" },
      ],
    });

    const keyframes = buildZoomKeyframes(track, {
      zoomScale: 1.8,
      clusterGapMs: 1800,
      leadInMs: 300,
      holdAfterMs: 1200,
    });

    expect(keyframes).toHaveLength(2);
    expect(keyframes[0].startMs).toBe(700);
    expect(keyframes[0].endMs).toBe(3100);
    expect(keyframes[0].waypoints).toHaveLength(2);
    expect(keyframes[1].startMs).toBe(6700);
  });

  it("ignores routine clicks in gameplay mode and only zooms on Ctrl+Shift+Z manualZoom markers", () => {
    const track = makeTrack({
      mode: "gameplay",
      events: [
        { t: 800, kind: "clickDown", x: 0.5, y: 0.5, button: "left" },
        { t: 1200, kind: "clickDown", x: 0.5, y: 0.5, button: "left" },
        { t: 6400, kind: "manualZoom", x: 0.53, y: 0.49 },
      ],
    });

    const keyframes = buildZoomKeyframes(track);

    expect(keyframes).toHaveLength(1);
    expect(keyframes[0].source).toBe("manual");
    expect(keyframes[0].waypoints[0].t).toBe(6400);
  });

  it("clamps corner clicks so zoomed viewports never expose black edges", () => {
    const scale = 1.8;
    const min = 0.5 / scale;
    const max = 1 - min;

    const topLeft = clampCameraTarget(0.01, 0.02, scale);
    expect(topLeft.x).toBeCloseTo(min, 5);
    expect(topLeft.y).toBeCloseTo(min, 5);

    const bottomRight = clampCameraTarget(0.99, 0.98, scale);
    expect(bottomRight.x).toBeCloseTo(max, 5);
    expect(bottomRight.y).toBeCloseTo(max, 5);
  });
});

describe("Hooke's Law Spring Camera", () => {
  it("smoothly zooms in to 1.8x around a marker and settles back to 1.0x", () => {
    const track = makeTrack({
      durationMs: 8000,
      events: [{ t: 2000, kind: "manualZoom", x: 0.7, y: 0.3 }],
    });

    const keyframes = buildZoomKeyframes(track, {
      zoomScale: 1.8,
      leadInMs: 300,
      holdAfterMs: 1500,
    });
    const baked = bakeCameraTrack(track.durationMs, keyframes);

    // Rest state at start
    const start = sampleCameraAt(baked, 0);
    expect(start.scale).toBeCloseTo(1.0, 3);

    // Mid-keyframe should converge near 1.8x and pan toward (0.7, 0.3)
    const peak = sampleCameraAt(baked, 3000);
    expect(peak.scale).toBeGreaterThan(1.7);
    expect(peak.scale).toBeLessThan(1.9);
    expect(peak.x).toBeGreaterThan(0.65);
    expect(peak.y).toBeLessThan(0.35);

    // After keyframe ends, camera returns smoothly to 1.0x
    const end = sampleCameraAt(baked, 7500);
    expect(end.scale).toBeCloseTo(1.0, 2);
  });

  it("linearly interpolates cursor coordinates between move events", () => {
    const pos = sampleCursorAt(
      [
        { t: 0, kind: "move", x: 0.2, y: 0.2 },
        { t: 100, kind: "move", x: 0.6, y: 0.8 },
      ],
      50
    );

    expect(pos.x).toBeCloseTo(0.4, 4);
    expect(pos.y).toBeCloseTo(0.5, 4);
  });
});