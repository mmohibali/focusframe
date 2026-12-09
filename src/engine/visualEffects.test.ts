import { describe, expect, it } from "vitest";
import type { InputEventRecord } from "../types/telemetry";
import {
  bakeCursorTrack,
  computeVideoFrameRect,
  getActiveRipples,
  projectVideoPointToCanvas,
  resolveCanvasDimensions,
  sampleCursorStateAt,
} from "./visualEffects";

describe("Visual Effects Engine", () => {
  it("smooths cursor motion and tracks mouse press state between clickDown and clickUp", () => {
    const events: InputEventRecord[] = [
      { t: 0, kind: "move", x: 0.2, y: 0.2 },
      { t: 200, kind: "clickDown", x: 0.2, y: 0.2, button: "left" },
      { t: 400, kind: "clickUp", x: 0.2, y: 0.2, button: "left" },
      { t: 500, kind: "move", x: 0.8, y: 0.6 },
    ];

    const baked = bakeCursorTrack(1000, events, 60);

    const beforeClick = sampleCursorStateAt(baked, 100);
    expect(beforeClick?.isPressed).toBe(false);

    const duringClick = sampleCursorStateAt(baked, 300);
    expect(duringClick?.isPressed).toBe(true);

    const settled = sampleCursorStateAt(baked, 950);
    expect(settled?.isPressed).toBe(false);
    expect(settled?.x).toBeGreaterThan(0.75);
    expect(settled?.y).toBeGreaterThan(0.55);
  });

  it("emits click ripples strictly within the active ripple duration window", () => {
    const events: InputEventRecord[] = [
      { t: 1000, kind: "clickDown", x: 0.5, y: 0.5, button: "left" },
    ];

    expect(getActiveRipples(events, 950, 500)).toHaveLength(0);

    const mid = getActiveRipples(events, 1250, 500);
    expect(mid).toHaveLength(1);
    expect(mid[0].progress).toBeCloseTo(0.5, 4);

    expect(getActiveRipples(events, 1600, 500)).toHaveLength(0);
  });

  it("projects normalized video coordinates accurately into zoomed padded frames", () => {
    const frame = computeVideoFrameRect(1000, 1000, 1000, 1000, 10);
    expect(frame).toEqual({ x: 100, y: 100, width: 800, height: 800 });

    const center = projectVideoPointToCanvas(0.5, 0.5, { scale: 2, x: 0.5, y: 0.5 }, frame);
    expect(center.x).toBeCloseTo(500, 4);
    expect(center.y).toBeCloseTo(500, 4);

    const corner = projectVideoPointToCanvas(0.75, 0.25, { scale: 2, x: 0.5, y: 0.5 }, frame);
    expect(corner.x).toBeCloseTo(900, 4);
    expect(corner.y).toBeCloseTo(100, 4);
  });

  it("positions the video window off-center for overlay layouts", () => {
    // 5:4 recording (1280x1024) on a 16:9 canvas (1920x1080) with 10% padding
    const leftFrame = computeVideoFrameRect(1920, 1080, 1280, 1024, 10, 0, 0);
    expect(leftFrame.x).toBeCloseTo(0, 4);
    expect(leftFrame.y).toBeCloseTo(0, 4);
    expect(leftFrame.height).toBeCloseTo(864, 4);
    expect(leftFrame.width).toBeCloseTo(1080, 4);

    const rightFrame = computeVideoFrameRect(1920, 1080, 1280, 1024, 10, 1, 1);
    expect(rightFrame.x).toBeCloseTo(1920 - 1080, 4);
    expect(rightFrame.y).toBeCloseTo(1080 - 864, 4);
  });

  it("resolves standard even-dimension canvas sizes for aspect ratio presets", () => {
    expect(resolveCanvasDimensions(1280, 1024, "auto")).toEqual({ width: 1280, height: 1024 });
    expect(resolveCanvasDimensions(1280, 1024, "16:9")).toEqual({ width: 1920, height: 1080 });
    expect(resolveCanvasDimensions(1280, 1024, "9:16")).toEqual({ width: 1080, height: 1920 });
    expect(resolveCanvasDimensions(1280, 1024, "1:1")).toEqual({ width: 1080, height: 1080 });
  });
});