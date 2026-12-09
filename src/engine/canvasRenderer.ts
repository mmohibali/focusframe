import type { CameraState } from "../types/telemetry";

/**
 * Renders a single spring-zoomed video frame onto a 2D HTML5 Canvas.
 * Phase 7 will extend this function with rounded frames, gradient backdrops,
 * drop shadows, custom smoothed cursor, and click-ripple particles.
 */
export function renderStudioFrame(
  ctx: CanvasRenderingContext2D,
  video: HTMLVideoElement,
  canvasWidth: number,
  canvasHeight: number,
  camera: CameraState
): void {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (vw === 0 || vh === 0) return;

  ctx.clearRect(0, 0, canvasWidth, canvasHeight);
  ctx.fillStyle = "#09090b";
  ctx.fillRect(0, 0, canvasWidth, canvasHeight);

  const scale = Math.max(1, camera.scale);
  const srcW = vw / scale;
  const srcH = vh / scale;

  const rawSrcX = camera.x * vw - srcW / 2;
  const rawSrcY = camera.y * vh - srcH / 2;

  const srcX = Math.max(0, Math.min(vw - srcW, rawSrcX));
  const srcY = Math.max(0, Math.min(vh - srcH, rawSrcY));

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";

  ctx.drawImage(video, srcX, srcY, srcW, srcH, 0, 0, canvasWidth, canvasHeight);
}