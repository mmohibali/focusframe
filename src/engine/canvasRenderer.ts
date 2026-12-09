import type { CameraState } from "../types/telemetry";
import {
  BACKGROUND_PRESETS,
  DEFAULT_STUDIO_STYLE,
  type StudioStyleConfig,
} from "../types/studio";
import {
  computeVideoFrameRect,
  projectVideoPointToCanvas,
  type ActiveRipple,
  type CursorSample,
} from "./visualEffects";

export interface StudioOverlayState {
  cursor?: CursorSample | null;
  ripples?: ActiveRipple[];
}

function traceRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function drawBackdrop(
  ctx: CanvasRenderingContext2D,
  canvasWidth: number,
  canvasHeight: number,
  backgroundId: string
): void {
  const preset =
    BACKGROUND_PRESETS.find((p) => p.id === backgroundId) ?? BACKGROUND_PRESETS[0];

  if (preset.kind === "none" || preset.kind === "solid") {
    ctx.fillStyle = preset.colors[0] ?? "#09090b";
    ctx.fillRect(0, 0, canvasWidth, canvasHeight);
    return;
  }

  const rad = ((preset.angleDeg ?? 135) * Math.PI) / 180;
  const cx = canvasWidth / 2;
  const cy = canvasHeight / 2;
  const halfDiag = Math.hypot(canvasWidth, canvasHeight) / 2;
  const dx = Math.cos(rad) * halfDiag;
  const dy = Math.sin(rad) * halfDiag;

  const grad = ctx.createLinearGradient(cx - dx, cy - dy, cx + dx, cy + dy);
  const count = preset.colors.length;
  preset.colors.forEach((color, idx) => {
    grad.addColorStop(count > 1 ? idx / (count - 1) : 0, color);
  });

  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, canvasWidth, canvasHeight);
}

function drawVectorCursor(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  scale: number,
  isPressed: boolean,
  canvasWidth: number
): void {
  const baseUnit = Math.max(0.85, canvasWidth / 1280);
  const s = scale * baseUnit * (isPressed ? 0.86 : 1.0);

  ctx.save();
  ctx.translate(x, y);
  ctx.scale(s, s);

  ctx.shadowColor = "rgba(0, 0, 0, 0.45)";
  ctx.shadowBlur = 8;
  ctx.shadowOffsetX = 1;
  ctx.shadowOffsetY = 3;

  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(0, 22);
  ctx.lineTo(5.5, 16.8);
  ctx.lineTo(9.8, 25);
  ctx.lineTo(13.2, 23.2);
  ctx.lineTo(9, 15.2);
  ctx.lineTo(16.5, 15.2);
  ctx.closePath();

  ctx.fillStyle = "#09090b";
  ctx.fill();
  ctx.lineWidth = 2.1;
  ctx.lineJoin = "round";
  ctx.strokeStyle = "#ffffff";
  ctx.stroke();

  ctx.restore();
}

function drawRipples(
  ctx: CanvasRenderingContext2D,
  ripples: ActiveRipple[],
  camera: CameraState,
  frame: { x: number; y: number; width: number; height: number },
  rippleColor: string
): void {
  if (ripples.length === 0) return;

  const maxRadius = Math.max(24, frame.width * 0.032);

  for (const r of ripples) {
    const pos = projectVideoPointToCanvas(r.x, r.y, camera, frame);
    const eased = 1 - Math.pow(1 - r.progress, 3);
    const radius = 5 + eased * maxRadius;
    const alpha = Math.max(0, 1 - r.progress);

    ctx.save();
    ctx.globalAlpha = alpha * 0.9;
    ctx.strokeStyle = rippleColor;
    ctx.lineWidth = Math.max(2, frame.width * 0.0028) * (1 - r.progress * 0.45);
    ctx.beginPath();
    ctx.arc(pos.x, pos.y, radius, 0, Math.PI * 2);
    ctx.stroke();

    ctx.globalAlpha = alpha * 0.22;
    ctx.fillStyle = rippleColor;
    ctx.beginPath();
    ctx.arc(pos.x, pos.y, radius * 0.55, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
}

/**
 * Renders a complete polished Studio frame onto a 2D HTML5 Canvas:
 * Backdrop -> Drop Shadow -> Rounded Clip -> Spring-Zoomed Video -> Ripples -> Smooth Cursor.
 */
export function renderStudioFrame(
  ctx: CanvasRenderingContext2D,
  video: HTMLVideoElement,
  canvasWidth: number,
  canvasHeight: number,
  camera: CameraState,
  style: StudioStyleConfig = DEFAULT_STUDIO_STYLE,
  overlay?: StudioOverlayState
): void {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (vw === 0 || vh === 0) return;

  ctx.clearRect(0, 0, canvasWidth, canvasHeight);
  drawBackdrop(ctx, canvasWidth, canvasHeight, style.backgroundId);

  const frame = computeVideoFrameRect(
    canvasWidth,
    canvasHeight,
    vw,
    vh,
    style.paddingPct,
    style.frameAlignX,
    style.frameAlignY
  );

  const hasInset = frame.width < canvasWidth - 1 || frame.height < canvasHeight - 1;
  const effectiveRadius = hasInset ? style.borderRadiusPx : 0;

  // Soft elevation shadow behind the rounded video frame
  if (hasInset && style.shadowIntensity > 0) {
    ctx.save();
    ctx.shadowColor = `rgba(0, 0, 0, ${(0.55 * style.shadowIntensity).toFixed(2)})`;
    ctx.shadowBlur = Math.round(canvasWidth * 0.035 * style.shadowIntensity);
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = Math.round(canvasHeight * 0.014 * style.shadowIntensity);
    ctx.fillStyle = "#000000";
    traceRoundedRect(ctx, frame.x, frame.y, frame.width, frame.height, effectiveRadius);
    ctx.fill();
    ctx.restore();
  }

  // Clip to rounded window frame and draw zoomed video + overlays
  ctx.save();
  if (effectiveRadius > 0) {
    traceRoundedRect(ctx, frame.x, frame.y, frame.width, frame.height, effectiveRadius);
    ctx.clip();
  }

  const scale = Math.max(1, camera.scale);
  const srcW = vw / scale;
  const srcH = vh / scale;
  const rawSrcX = camera.x * vw - srcW / 2;
  const rawSrcY = camera.y * vh - srcH / 2;
  const srcX = Math.max(0, Math.min(vw - srcW, rawSrcX));
  const srcY = Math.max(0, Math.min(vh - srcH, rawSrcY));

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(video, srcX, srcY, srcW, srcH, frame.x, frame.y, frame.width, frame.height);

  if (style.showClickRipples && overlay?.ripples && overlay.ripples.length > 0) {
    drawRipples(ctx, overlay.ripples, camera, frame, style.rippleColor);
  }

  if (style.showCustomCursor && overlay?.cursor) {
    const pos = projectVideoPointToCanvas(overlay.cursor.x, overlay.cursor.y, camera, frame);
    drawVectorCursor(
      ctx,
      pos.x,
      pos.y,
      style.cursorScale,
      overlay.cursor.isPressed,
      canvasWidth
    );
  }

  ctx.restore();

  if (hasInset) {
    ctx.save();
    traceRoundedRect(ctx, frame.x, frame.y, frame.width, frame.height, effectiveRadius);
    ctx.strokeStyle = "rgba(255, 255, 255, 0.14)";
    ctx.lineWidth = Math.max(1, canvasWidth * 0.0012);
    ctx.stroke();
    ctx.restore();
  }
}