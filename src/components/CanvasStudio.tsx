import { useEffect, useMemo, useRef, useState } from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import {
  ArrowLeft,
  Check,
  CheckCircle2,
  Crosshair,
  Download,
  FolderOpen,
  MousePointer2,
  Move,
  Palette,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Trash2,
  X,
  ZoomIn,
} from "lucide-react";
import type { ExportResult } from "../types/recording";
import type { SpringConfig, TelemetryTrack, ZoomKeyframe } from "../types/telemetry";
import {
  BACKGROUND_PRESETS,
  DEFAULT_STUDIO_STYLE,
  RIPPLE_SWATCHES,
  type CanvasAspectRatio,
  type StudioStyleConfig,
} from "../types/studio";
import { buildZoomKeyframes, clampCameraTarget } from "../engine/zoomCluster";
import { bakeCameraTrack, sampleCameraAt, sampleCursorAt } from "../engine/springCamera";
import {
  bakeCursorTrack,
  computeVideoFrameRect,
  getActiveRipples,
  resolveCanvasDimensions,
  sampleCursorStateAt,
} from "../engine/visualEffects";
import { renderStudioFrame } from "../engine/canvasRenderer";

interface CanvasStudioProps {
  videoPath: string;
  eventsPath: string | null;
  recommendedEncoder: string;
  onOverwroteOriginal: () => void;
  onBack: () => void;
}

const SPRING_PRESETS: Record<"snappy" | "balanced" | "cinematic", SpringConfig> = {
  snappy: { stiffness: 260, damping: 30, mass: 1 },
  balanced: { stiffness: 180, damping: 26, mass: 1 },
  cinematic: { stiffness: 110, damping: 22, mass: 1.15 },
};

const ASPECT_OPTIONS: { id: CanvasAspectRatio; label: string }[] = [
  { id: "auto", label: "Auto" },
  { id: "16:9", label: "16:9" },
  { id: "9:16", label: "9:16" },
  { id: "1:1", label: "1:1" },
];

const ALIGN_GRID = [
  { label: "Top Left", x: 0, y: 0 },
  { label: "Top Center", x: 0.5, y: 0 },
  { label: "Top Right", x: 1, y: 0 },
  { label: "Middle Left", x: 0, y: 0.5 },
  { label: "Center", x: 0.5, y: 0.5 },
  { label: "Middle Right", x: 1, y: 0.5 },
  { label: "Bottom Left", x: 0, y: 1 },
  { label: "Bottom Center", x: 0.5, y: 1 },
  { label: "Bottom Right", x: 1, y: 1 },
];

const MIN_KEYFRAME_MS = 300;
const MIN_SEGMENT_SCALE = 1.2;
const MAX_SEGMENT_SCALE = 3.0;

type CanvasInteractionMode = "none" | "zoomFrame" | "moveFrame";

interface TimelineDragState {
  id: string;
  edge: "left" | "right" | "move";
  originClientX: number;
  origStartMs: number;
  origEndMs: number;
}

type BoxHandle = "move" | "tl" | "tr" | "bl" | "br";

interface BoxDragState {
  handle: BoxHandle;
  offsetX: number;
  offsetY: number;
  anchorX: number;
  anchorY: number;
}

interface FrameMoveDragState {
  grabOffsetX: number;
  grabOffsetY: number;
}

function getNormalizedBox(kf: ZoomKeyframe) {
  const s = Math.max(1, kf.scale);
  const w = 1 / s;
  const h = 1 / s;
  const x = Math.max(0, Math.min(1 - w, kf.x - w / 2));
  const y = Math.max(0, Math.min(1 - h, kf.y - h / 2));
  return { x, y, w, h };
}

function hitTestBox(
  mx: number,
  my: number,
  kf: ZoomKeyframe,
  framePixelW: number,
  framePixelH: number
): BoxHandle | null {
  const box = getNormalizedBox(kf);
  const tolX = 14 / Math.max(1, framePixelW);
  const tolY = 14 / Math.max(1, framePixelH);

  const near = (px: number, py: number) =>
    Math.abs(mx - px) <= tolX && Math.abs(my - py) <= tolY;

  if (near(box.x, box.y)) return "tl";
  if (near(box.x + box.w, box.y)) return "tr";
  if (near(box.x, box.y + box.h)) return "bl";
  if (near(box.x + box.w, box.y + box.h)) return "br";

  if (mx >= box.x && mx <= box.x + box.w && my >= box.y && my <= box.y + box.h) {
    return "move";
  }
  return null;
}

function cursorForHandle(handle: BoxHandle | null): string {
  switch (handle) {
    case "tl":
    case "br":
      return "cursor-nwse-resize";
    case "tr":
    case "bl":
      return "cursor-nesw-resize";
    case "move":
      return "cursor-grab active:cursor-grabbing";
    default:
      return "cursor-crosshair";
  }
}

function formatTimecode(ms: number): string {
  const totalSecs = Math.max(0, ms / 1000);
  const mins = Math.floor(totalSecs / 60);
  const secs = Math.floor(totalSecs % 60);
  const tenths = Math.floor((totalSecs - Math.floor(totalSecs)) * 10);
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}.${tenths}`;
}

function presetPreviewCss(preset: (typeof BACKGROUND_PRESETS)[number]): string {
  if (preset.kind === "gradient") {
    return `linear-gradient(${preset.angleDeg ?? 135}deg, ${preset.colors.join(", ")})`;
  }
  return preset.colors[0] ?? "#09090b";
}

function seekVideoDeterministic(video: HTMLVideoElement, targetSec: number): Promise<void> {
  return new Promise((resolve) => {
    const safeTarget = Math.max(0, Math.min(Math.max(0, video.duration - 0.004), targetSec));
    if (Math.abs(video.currentTime - safeTarget) < 0.0005 && video.readyState >= 2) {
      resolve();
      return;
    }

    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      video.removeEventListener("seeked", onSeeked);
      window.clearTimeout(timer);
      resolve();
    };
    const onSeeked = () => finish();
    const timer = window.setTimeout(finish, 1500);

    video.addEventListener("seeked", onSeeked, { once: true });
    video.currentTime = safeTarget;
  });
}

export function CanvasStudio({
  videoPath,
  eventsPath,
  recommendedEncoder,
  onOverwroteOriginal,
  onBack,
}: CanvasStudioProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const timelineRef = useRef<HTMLDivElement | null>(null);

  const [telemetry, setTelemetry] = useState<TelemetryTrack | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [videoReloadKey, setVideoReloadKey] = useState(0);

  const [durationMs, setDurationMs] = useState(0);
  const [currentMs, setCurrentMs] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [liveScale, setLiveScale] = useState(1);

  // Sidebar tab
  const [activeTab, setActiveTab] = useState<"zoom" | "style">("zoom");

  // Global zoom & spring settings
  const [zoomScale, setZoomScale] = useState(1.8);
  const [manualOnly, setManualOnly] = useState(false);
  const [springPreset, setSpringPreset] = useState<"snappy" | "balanced" | "cinematic">("balanced");
  const [keyframes, setKeyframes] = useState<ZoomKeyframe[]>([]);

  // Phase 7 Visual Polish & Layout settings
  const [style, setStyle] = useState<StudioStyleConfig>(DEFAULT_STUDIO_STYLE);

  // Per-keyframe selection, timeline drag, and canvas interaction mode
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [canvasMode, setCanvasMode] = useState<CanvasInteractionMode>("none");
  const [dragState, setDragState] = useState<TimelineDragState | null>(null);
  const [hoverHandle, setHoverHandle] = useState<BoxHandle | null>(null);
  const boxDragRef = useRef<BoxDragState | null>(null);
  const frameMoveRef = useRef<FrameMoveDragState | null>(null);

  // Phase 8 Export modal & pipeline state
  const [exportOpen, setExportOpen] = useState(false);
  const [exportFormat, setExportFormat] = useState<"mp4" | "gif">("mp4");
  const [exportFps, setExportFps] = useState<number>(60);
  const [exportEncoder, setExportEncoder] = useState<string>(recommendedEncoder || "libx264");
  const [overwriteOriginal, setOverwriteOriginal] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [exportProgress, setExportProgress] = useState(0);
  const [exportStatus, setExportStatus] = useState("");
  const [exportError, setExportError] = useState<string | null>(null);
  const [exportResult, setExportResult] = useState<ExportResult | null>(null);
  const cancelExportRef = useRef(false);

  const videoSrc = useMemo(() => convertFileSrc(videoPath), [videoPath]);
  const fileName = useMemo(
    () => videoPath.split(/[\\/]/).pop() || "Recording",
    [videoPath]
  );

  const selectedKeyframe = useMemo(
    () => keyframes.find((kf) => kf.id === selectedId) ?? null,
    [keyframes, selectedId]
  );

  // Load companion .events.json telemetry
  useEffect(() => {
    setTelemetry(null);
    setLoadError(null);
    setSelectedId(null);
    setCanvasMode("none");

    if (!eventsPath) {
      setKeyframes([]);
      return;
    }

    invoke<string>("load_telemetry", { eventsPath })
      .then((raw) => {
        const parsed = JSON.parse(raw) as TelemetryTrack;
        setTelemetry(parsed);
        const defaultManual = parsed.mode === "gameplay";
        setManualOnly(defaultManual);
        setStyle((prev) => ({
          ...prev,
          showCustomCursor: parsed.cursorHidden,
        }));
        setKeyframes(
          buildZoomKeyframes(parsed, {
            zoomScale: 1.8,
            manualOnly: defaultManual,
          })
        );
      })
      .catch((err) => setLoadError(String(err)));
  }, [eventsPath]);

  const effectiveDurationMs = Math.max(durationMs, telemetry?.durationMs ?? 0, 1000);

  // Bake deterministic 60 FPS spring camera & smoothed cursor tracks
  const bakedTrack = useMemo(
    () => bakeCameraTrack(effectiveDurationMs, keyframes, SPRING_PRESETS[springPreset], 60),
    [effectiveDurationMs, keyframes, springPreset]
  );

  const bakedCursor = useMemo(
    () => bakeCursorTrack(effectiveDurationMs, telemetry?.events ?? [], 60),
    [effectiveDurationMs, telemetry]
  );

  const bakedRef = useRef(bakedTrack);
  bakedRef.current = bakedTrack;

  const bakedCursorRef = useRef(bakedCursor);
  bakedCursorRef.current = bakedCursor;

  const styleRef = useRef(style);
  styleRef.current = style;

  const telemetryRef = useRef(telemetry);
  telemetryRef.current = telemetry;

  const canvasModeRef = useRef(canvasMode);
  canvasModeRef.current = canvasMode;

  const selectedKfRef = useRef(selectedKeyframe);
  selectedKfRef.current = selectedKeyframe;

  const isExportingRef = useRef(isExporting);
  isExportingRef.current = isExporting;

  const setInteractionMode = (next: CanvasInteractionMode) => {
    canvasModeRef.current = next;
    setCanvasMode(next);
  };

  const drawAtTime = (tMs: number) => {
    if (isExportingRef.current) return;
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas || video.readyState < 2 || video.videoWidth === 0) return;

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const currentStyle = styleRef.current;
    const dims = resolveCanvasDimensions(
      video.videoWidth,
      video.videoHeight,
      currentStyle.aspectRatio
    );

    if (canvas.width !== dims.width || canvas.height !== dims.height) {
      canvas.width = dims.width;
      canvas.height = dims.height;
    }

    const mode = canvasModeRef.current;
    const isFramingZoom = mode === "zoomFrame" && selectedKfRef.current !== null;

    if (isFramingZoom && selectedKfRef.current) {
      renderStudioFrame(
        ctx,
        video,
        canvas.width,
        canvas.height,
        { scale: 1, x: 0.5, y: 0.5 },
        currentStyle
      );

      const frame = computeVideoFrameRect(
        canvas.width,
        canvas.height,
        video.videoWidth,
        video.videoHeight,
        currentStyle.paddingPct,
        currentStyle.frameAlignX,
        currentStyle.frameAlignY
      );

      const kf = selectedKfRef.current;
      const box = getNormalizedBox(kf);
      const boxX = frame.x + box.x * frame.width;
      const boxY = frame.y + box.y * frame.height;
      const boxW = box.w * frame.width;
      const boxH = box.h * frame.height;

      ctx.fillStyle = "rgba(0, 0, 0, 0.52)";
      ctx.fillRect(frame.x, frame.y, frame.width, boxY - frame.y);
      ctx.fillRect(frame.x, boxY + boxH, frame.width, frame.y + frame.height - (boxY + boxH));
      ctx.fillRect(frame.x, boxY, boxX - frame.x, boxH);
      ctx.fillRect(boxX + boxW, boxY, frame.x + frame.width - (boxX + boxW), boxH);

      const lw = Math.max(2, canvas.width * 0.0022);
      ctx.strokeStyle = "#818cf8";
      ctx.lineWidth = lw;
      ctx.strokeRect(boxX, boxY, boxW, boxH);

      ctx.strokeStyle = "rgba(129, 140, 248, 0.25)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(boxX + boxW / 3, boxY);
      ctx.lineTo(boxX + boxW / 3, boxY + boxH);
      ctx.moveTo(boxX + (2 * boxW) / 3, boxY);
      ctx.lineTo(boxX + (2 * boxW) / 3, boxY + boxH);
      ctx.moveTo(boxX, boxY + boxH / 3);
      ctx.lineTo(boxX + boxW, boxY + boxH / 3);
      ctx.moveTo(boxX, boxY + (2 * boxH) / 3);
      ctx.lineTo(boxX + boxW, boxY + (2 * boxH) / 3);
      ctx.stroke();

      const handleSize = Math.max(10, canvas.width * 0.011);
      const corners = [
        [boxX, boxY],
        [boxX + boxW, boxY],
        [boxX, boxY + boxH],
        [boxX + boxW, boxY + boxH],
      ];
      for (const [cx, cy] of corners) {
        ctx.fillStyle = "#ffffff";
        ctx.strokeStyle = "#4f46e5";
        ctx.lineWidth = 2;
        ctx.fillRect(cx - handleSize / 2, cy - handleSize / 2, handleSize, handleSize);
        ctx.strokeRect(cx - handleSize / 2, cy - handleSize / 2, handleSize, handleSize);
      }

      const fontSize = Math.max(12, Math.round(canvas.width * 0.013));
      ctx.font = `600 ${fontSize}px ui-monospace, SFMono-Regular, monospace`;
      const label = `${kf.scale.toFixed(2)}×`;
      const textW = ctx.measureText(label).width;
      const padX = 8;
      const padY = 4;
      ctx.fillStyle = "rgba(79, 70, 229, 0.92)";
      ctx.fillRect(boxX + 8, boxY + 8, textW + padX * 2, fontSize + padY * 2);
      ctx.fillStyle = "#ffffff";
      ctx.fillText(label, boxX + 8 + padX, boxY + 8 + fontSize + padY - 2);

      setLiveScale(1);
      return;
    }

    const cam = sampleCameraAt(bakedRef.current, tMs);
    const cursor = currentStyle.showCustomCursor
      ? sampleCursorStateAt(bakedCursorRef.current, tMs)
      : null;
    const ripples = currentStyle.showClickRipples
      ? getActiveRipples(telemetryRef.current?.events ?? [], tMs)
      : [];

    renderStudioFrame(ctx, video, canvas.width, canvas.height, cam, currentStyle, {
      cursor,
      ripples,
    });

    if (mode === "moveFrame") {
      const frame = computeVideoFrameRect(
        canvas.width,
        canvas.height,
        video.videoWidth,
        video.videoHeight,
        currentStyle.paddingPct,
        currentStyle.frameAlignX,
        currentStyle.frameAlignY
      );
      ctx.save();
      ctx.strokeStyle = "#34d399";
      ctx.lineWidth = Math.max(2, canvas.width * 0.0022);
      ctx.setLineDash([10, 6]);
      ctx.strokeRect(frame.x, frame.y, frame.width, frame.height);
      ctx.restore();
    }

    setLiveScale(cam.scale);
  };

  // 60 FPS playback loop
  useEffect(() => {
    let rafId = 0;

    const tick = () => {
      const video = videoRef.current;
      if (video && !video.paused && !video.ended && !isExportingRef.current) {
        const tMs = video.currentTime * 1000;
        setCurrentMs(tMs);
        drawAtTime(tMs);
        rafId = requestAnimationFrame(tick);
      }
    };

    if (isPlaying) {
      rafId = requestAnimationFrame(tick);
    }

    return () => cancelAnimationFrame(rafId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPlaying]);

  useEffect(() => {
    if (!isPlaying && !isExporting) {
      drawAtTime(currentMs);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bakedTrack, bakedCursor, style, canvasMode, selectedKeyframe]);

  // Spacebar play/pause + Esc/Enter to exit canvas interaction mode
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (exportOpen) return;
      const el = e.target as HTMLElement | null;
      const isTextInput =
        el instanceof HTMLTextAreaElement ||
        (el instanceof HTMLInputElement && el.type === "text");

      if (e.code === "Space" && !isTextInput) {
        if (e.repeat) return;
        e.preventDefault();
        if (el instanceof HTMLButtonElement) {
          el.blur();
        }
        togglePlay();
      } else if (e.key === "Escape" || e.key === "Enter") {
        if (canvasModeRef.current !== "none") {
          setInteractionMode("none");
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [exportOpen]);

  // Handle timeline drag to resize or move a zoom block
  useEffect(() => {
    if (!dragState) return;

    const onPointerMove = (e: PointerEvent) => {
      const rect = timelineRef.current?.getBoundingClientRect();
      if (!rect || rect.width <= 0) return;

      const deltaMs = ((e.clientX - dragState.originClientX) / rect.width) * effectiveDurationMs;

      setKeyframes((prev) =>
        prev.map((kf) => {
          if (kf.id !== dragState.id) return kf;

          let nextStart = dragState.origStartMs;
          let nextEnd = dragState.origEndMs;

          if (dragState.edge === "left") {
            nextStart = Math.max(
              0,
              Math.min(dragState.origEndMs - MIN_KEYFRAME_MS, dragState.origStartMs + deltaMs)
            );
          } else if (dragState.edge === "right") {
            nextEnd = Math.min(
              effectiveDurationMs,
              Math.max(dragState.origStartMs + MIN_KEYFRAME_MS, dragState.origEndMs + deltaMs)
            );
          } else {
            const len = dragState.origEndMs - dragState.origStartMs;
            nextStart = Math.max(
              0,
              Math.min(effectiveDurationMs - len, dragState.origStartMs + deltaMs)
            );
            nextEnd = nextStart + len;
          }

          return {
            ...kf,
            startMs: Math.round(nextStart),
            endMs: Math.round(nextEnd),
          };
        })
      );
    };

    const onPointerUp = () => {
      setDragState(null);
      setKeyframes((prev) => [...prev].sort((a, b) => a.startMs - b.startMs));
    };

    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    return () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
    };
  }, [dragState, effectiveDurationMs]);

  function togglePlay() {
    if (isExportingRef.current) return;
    const video = videoRef.current;
    if (!video) return;
    if (video.paused || video.ended) {
      if (video.ended) video.currentTime = 0;
      if (canvasModeRef.current === "zoomFrame") {
        setInteractionMode("none");
      }
      video
        .play()
        .then(() => {
          setLoadError(null);
          setIsPlaying(true);
        })
        .catch((err) => {
          if (err && typeof err === "object" && "name" in err && err.name === "AbortError") {
            return;
          }
          setLoadError(String(err));
        });
    } else {
      video.pause();
      setIsPlaying(false);
    }
  }

  function seekToMs(tMs: number) {
    if (isExportingRef.current) return;
    const clamped = Math.max(0, Math.min(effectiveDurationMs, tMs));
    const video = videoRef.current;
    if (video) {
      video.currentTime = clamped / 1000;
    }
    setCurrentMs(clamped);
    drawAtTime(clamped);
  }

  function handleTimelineClick(e: React.MouseEvent<HTMLDivElement>) {
    if (dragState || isExporting) return;
    const rect = timelineRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return;
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    seekToMs(ratio * effectiveDurationMs);
  }

  function handleGlobalScaleChange(nextScale: number) {
    setZoomScale(nextScale);
    setKeyframes((prev) =>
      prev.map((kf) => {
        const clamped = clampCameraTarget(kf.x, kf.y, nextScale);
        return {
          ...kf,
          scale: nextScale,
          x: clamped.x,
          y: clamped.y,
          waypoints: kf.waypoints.map((wp) => {
            const c = clampCameraTarget(wp.x, wp.y, nextScale);
            return { ...wp, x: c.x, y: c.y };
          }),
        };
      })
    );
  }

  function handleManualOnlyToggle(checked: boolean) {
    setManualOnly(checked);
    setSelectedId(null);
    setInteractionMode("none");
    if (!telemetry) return;
    setKeyframes(
      buildZoomKeyframes(telemetry, {
        zoomScale,
        manualOnly: checked,
      })
    );
  }

  function handleResetAll() {
    const defaultManual = telemetry?.mode === "gameplay";
    setZoomScale(1.8);
    setSpringPreset("balanced");
    setManualOnly(defaultManual);
    setStyle({
      ...DEFAULT_STUDIO_STYLE,
      showCustomCursor: telemetry?.cursorHidden ?? false,
    });
    setSelectedId(null);
    setInteractionMode("none");

    if (!telemetry) {
      setKeyframes([]);
      return;
    }
    setKeyframes(
      buildZoomKeyframes(telemetry, {
        zoomScale: 1.8,
        manualOnly: defaultManual,
      })
    );
  }

  function updateSelectedKeyframe(updater: (kf: ZoomKeyframe) => ZoomKeyframe) {
    if (!selectedId) return;
    setKeyframes((prev) => prev.map((kf) => (kf.id === selectedId ? updater(kf) : kf)));
  }

  function setSelectedTarget(rawX: number, rawY: number, nextScale?: number) {
    updateSelectedKeyframe((kf) => {
      const s = nextScale
        ? Math.max(MIN_SEGMENT_SCALE, Math.min(MAX_SEGMENT_SCALE, nextScale))
        : kf.scale;
      const clamped = clampCameraTarget(rawX, rawY, s);
      return {
        ...kf,
        scale: Math.round(s * 100) / 100,
        x: clamped.x,
        y: clamped.y,
        waypoints: [{ t: kf.startMs, x: clamped.x, y: clamped.y }],
      };
    });
  }

  function pointerToCanvasAndFrame(e: React.PointerEvent<HTMLCanvasElement>) {
    const canvas = canvasRef.current;
    const video = videoRef.current;
    if (!canvas || !video || canvas.width <= 0 || canvas.height <= 0) return null;

    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;

    const canvasPxX = ((e.clientX - rect.left) / rect.width) * canvas.width;
    const canvasPxY = ((e.clientY - rect.top) / rect.height) * canvas.height;

    const frame = computeVideoFrameRect(
      canvas.width,
      canvas.height,
      video.videoWidth,
      video.videoHeight,
      style.paddingPct,
      style.frameAlignX,
      style.frameAlignY
    );

    const mx = Math.max(0, Math.min(1, (canvasPxX - frame.x) / Math.max(1, frame.width)));
    const my = Math.max(0, Math.min(1, (canvasPxY - frame.y) / Math.max(1, frame.height)));

    const frameDomW = (frame.width / canvas.width) * rect.width;
    const frameDomH = (frame.height / canvas.height) * rect.height;

    return {
      canvasPxX,
      canvasPxY,
      canvasW: canvas.width,
      canvasH: canvas.height,
      frame,
      mx,
      my,
      frameDomW,
      frameDomH,
    };
  }

  function handleCanvasPointerDown(e: React.PointerEvent<HTMLCanvasElement>) {
    if (isExporting) return;
    if (canvasMode === "none") {
      togglePlay();
      return;
    }

    const pt = pointerToCanvasAndFrame(e);
    if (!pt) return;

    if (canvasMode === "moveFrame") {
      e.currentTarget.setPointerCapture(e.pointerId);
      const inside =
        pt.canvasPxX >= pt.frame.x &&
        pt.canvasPxX <= pt.frame.x + pt.frame.width &&
        pt.canvasPxY >= pt.frame.y &&
        pt.canvasPxY <= pt.frame.y + pt.frame.height;

      if (inside) {
        frameMoveRef.current = {
          grabOffsetX: pt.canvasPxX - pt.frame.x,
          grabOffsetY: pt.canvasPxY - pt.frame.y,
        };
      } else {
        const grabOffsetX = pt.frame.width / 2;
        const grabOffsetY = pt.frame.height / 2;
        frameMoveRef.current = { grabOffsetX, grabOffsetY };
        const slackX = pt.canvasW - pt.frame.width;
        const slackY = pt.canvasH - pt.frame.height;
        const nextX =
          slackX > 1 ? Math.max(0, Math.min(1, (pt.canvasPxX - grabOffsetX) / slackX)) : 0.5;
        const nextY =
          slackY > 1 ? Math.max(0, Math.min(1, (pt.canvasPxY - grabOffsetY) / slackY)) : 0.5;
        setStyle((prev) => ({
          ...prev,
          frameAlignX: Math.round(nextX * 100) / 100,
          frameAlignY: Math.round(nextY * 100) / 100,
        }));
      }
      return;
    }

    if (canvasMode === "zoomFrame" && selectedKeyframe) {
      const hit = hitTestBox(pt.mx, pt.my, selectedKeyframe, pt.frameDomW, pt.frameDomH);
      const box = getNormalizedBox(selectedKeyframe);

      e.currentTarget.setPointerCapture(e.pointerId);

      if (hit === "move") {
        boxDragRef.current = {
          handle: "move",
          offsetX: pt.mx - selectedKeyframe.x,
          offsetY: pt.my - selectedKeyframe.y,
          anchorX: 0,
          anchorY: 0,
        };
      } else if (hit === "tl") {
        boxDragRef.current = {
          handle: "tl",
          offsetX: 0,
          offsetY: 0,
          anchorX: box.x + box.w,
          anchorY: box.y + box.h,
        };
      } else if (hit === "tr") {
        boxDragRef.current = {
          handle: "tr",
          offsetX: 0,
          offsetY: 0,
          anchorX: box.x,
          anchorY: box.y + box.h,
        };
      } else if (hit === "bl") {
        boxDragRef.current = {
          handle: "bl",
          offsetX: 0,
          offsetY: 0,
          anchorX: box.x + box.w,
          anchorY: box.y,
        };
      } else if (hit === "br") {
        boxDragRef.current = {
          handle: "br",
          offsetX: 0,
          offsetY: 0,
          anchorX: box.x,
          anchorY: box.y,
        };
      } else {
        setSelectedTarget(pt.mx, pt.my);
        boxDragRef.current = {
          handle: "move",
          offsetX: 0,
          offsetY: 0,
          anchorX: 0,
          anchorY: 0,
        };
      }
    }
  }

  function handleCanvasPointerMove(e: React.PointerEvent<HTMLCanvasElement>) {
    if (canvasMode === "none" || isExporting) return;

    const pt = pointerToCanvasAndFrame(e);
    if (!pt) return;

    if (canvasMode === "moveFrame") {
      const move = frameMoveRef.current;
      if (!move) return;
      const slackX = pt.canvasW - pt.frame.width;
      const slackY = pt.canvasH - pt.frame.height;
      const nextX =
        slackX > 1
          ? Math.max(0, Math.min(1, (pt.canvasPxX - move.grabOffsetX) / slackX))
          : 0.5;
      const nextY =
        slackY > 1
          ? Math.max(0, Math.min(1, (pt.canvasPxY - move.grabOffsetY) / slackY))
          : 0.5;
      setStyle((prev) => ({
        ...prev,
        frameAlignX: Math.round(nextX * 100) / 100,
        frameAlignY: Math.round(nextY * 100) / 100,
      }));
      return;
    }

    if (canvasMode === "zoomFrame" && selectedKeyframe) {
      const active = boxDragRef.current;
      if (!active) {
        setHoverHandle(hitTestBox(pt.mx, pt.my, selectedKeyframe, pt.frameDomW, pt.frameDomH));
        return;
      }

      if (active.handle === "move") {
        setSelectedTarget(pt.mx - active.offsetX, pt.my - active.offsetY);
        return;
      }

      const minSize = 1 / MAX_SEGMENT_SCALE;
      const maxScaleSize = 1 / MIN_SEGMENT_SCALE;
      const { anchorX: ax, anchorY: ay } = active;

      if (active.handle === "br") {
        const maxSize = Math.max(minSize, Math.min(maxScaleSize, 1 - ax, 1 - ay));
        const size = Math.max(minSize, Math.min(maxSize, Math.max(pt.mx - ax, pt.my - ay)));
        setSelectedTarget(ax + size / 2, ay + size / 2, 1 / size);
      } else if (active.handle === "tl") {
        const maxSize = Math.max(minSize, Math.min(maxScaleSize, ax, ay));
        const size = Math.max(minSize, Math.min(maxSize, Math.max(ax - pt.mx, ay - pt.my)));
        setSelectedTarget(ax - size / 2, ay - size / 2, 1 / size);
      } else if (active.handle === "tr") {
        const maxSize = Math.max(minSize, Math.min(maxScaleSize, 1 - ax, ay));
        const size = Math.max(minSize, Math.min(maxSize, Math.max(pt.mx - ax, ay - pt.my)));
        setSelectedTarget(ax + size / 2, ay - size / 2, 1 / size);
      } else if (active.handle === "bl") {
        const maxSize = Math.max(minSize, Math.min(maxScaleSize, ax, 1 - ay));
        const size = Math.max(minSize, Math.min(maxSize, Math.max(ax - pt.mx, pt.my - ay)));
        setSelectedTarget(ax - size / 2, ay + size / 2, 1 / size);
      }
    }
  }

  function handleCanvasPointerUp(e: React.PointerEvent<HTMLCanvasElement>) {
    if (boxDragRef.current || frameMoveRef.current) {
      boxDragRef.current = null;
      frameMoveRef.current = null;
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    }
  }

  function addZoomAtPlayhead() {
    const cursor = telemetry
      ? sampleCursorAt(telemetry.events, currentMs)
      : { x: 0.5, y: 0.5 };
    const clamped = clampCameraTarget(cursor.x, cursor.y, zoomScale);
    const startMs = Math.max(0, Math.round(currentMs - 300));
    const endMs = Math.min(effectiveDurationMs, Math.round(currentMs + 1500));

    const id = `manual-${Date.now()}`;
    const newKf: ZoomKeyframe = {
      id,
      startMs,
      endMs,
      scale: zoomScale,
      x: clamped.x,
      y: clamped.y,
      source: "manual",
      waypoints: [{ t: startMs, x: clamped.x, y: clamped.y }],
    };

    setKeyframes((prev) => [...prev, newKf].sort((a, b) => a.startMs - b.startMs));
    setSelectedId(id);
  }

  function removeKeyframe(id: string) {
    setKeyframes((prev) => prev.filter((kf) => kf.id !== id));
    if (selectedId === id) {
      setSelectedId(null);
      if (canvasMode === "zoomFrame") setInteractionMode("none");
    }
  }

  // Deterministic frame-by-frame Canvas -> Raw RGBA IPC -> FFmpeg pipe export
  async function handleRunExport() {
    const video = videoRef.current;
    if (!video || video.videoWidth === 0 || video.duration <= 0) {
      setExportError("Video is still loading. Wait a moment and try again.");
      return;
    }

    video.pause();
    setIsPlaying(false);
    setInteractionMode("none");
    setExportError(null);
    setExportResult(null);
    setExportProgress(0);
    setExportStatus("Starting FFmpeg encoder...");
    setIsExporting(true);
    isExportingRef.current = true;
    cancelExportRef.current = false;

    const prevTimeSec = video.currentTime;
    const totalDurationMs = video.duration * 1000;
    const dims = resolveCanvasDimensions(video.videoWidth, video.videoHeight, style.aspectRatio);
    const totalFrames = Math.max(1, Math.ceil((totalDurationMs / 1000) * exportFps));

    const exportCanvas = document.createElement("canvas");
    exportCanvas.width = dims.width;
    exportCanvas.height = dims.height;
    const exportCtx = exportCanvas.getContext("2d", { willReadFrequently: true });

    if (!exportCtx) {
      setExportError("Unable to initialize 2D export canvas.");
      setIsExporting(false);
      isExportingRef.current = false;
      return;
    }

    try {
      await invoke<string>("start_export", {
        config: {
          sourceVideoPath: videoPath,
          sourceEventsPath: eventsPath,
          width: dims.width,
          height: dims.height,
          fps: exportFps,
          format: exportFormat,
          encoder: exportEncoder,
          overwriteOriginal: exportFormat === "mp4" && overwriteOriginal,
        },
      });

      const events = telemetry?.events ?? [];

      for (let i = 0; i < totalFrames; i++) {
        if (cancelExportRef.current) {
          setExportStatus("Cancelling export...");
          await invoke("cancel_export");
          setExportStatus("");
          return;
        }

        const tMs = Math.min(totalDurationMs - 4, (i / exportFps) * 1000);
        await seekVideoDeterministic(video, tMs / 1000);

        const cam = sampleCameraAt(bakedTrack, tMs);
        const cursor = style.showCustomCursor
          ? sampleCursorStateAt(bakedCursor, tMs)
          : null;
        const ripples = style.showClickRipples ? getActiveRipples(events, tMs) : [];

        renderStudioFrame(exportCtx, video, dims.width, dims.height, cam, style, {
          cursor,
          ripples,
        });

        const imgData = exportCtx.getImageData(0, 0, dims.width, dims.height);
        await invoke("push_export_frame", imgData.data.buffer);

        const pct = Math.round(((i + 1) / totalFrames) * 100);
        setExportProgress(pct);
        setExportStatus(`Rendering frame ${i + 1} / ${totalFrames} (${pct}%)`);

        // Yield every few frames so UI progress bar and Cancel button stay responsive
        if (i % 4 === 0) {
          await new Promise((r) => window.setTimeout(r, 0));
        }
      }

      setExportStatus(
        exportFormat === "gif"
          ? "Building color palette & finalizing GIF..."
          : "Muxing audio & finalizing MP4..."
      );

      const res = await invoke<ExportResult>("finish_export");
      setExportResult(res);
      setExportStatus("Export complete!");

      if (res.overwroteOriginal) {
        onOverwroteOriginal();
        setVideoReloadKey((k) => k + 1);
      }
    } catch (err) {
      await invoke("cancel_export").catch(() => {});
      setExportError(String(err));
    } finally {
      setIsExporting(false);
      isExportingRef.current = false;
      if (!cancelExportRef.current && videoRef.current) {
        videoRef.current.currentTime = prevTimeSec;
      }
    }
  }

  const clickEvents = useMemo(
    () =>
      (telemetry?.events ?? []).filter(
        (ev) => ev.kind === "clickDown" || ev.kind === "manualZoom"
      ),
    [telemetry]
  );

  const playheadPct = effectiveDurationMs > 0 ? (currentMs / effectiveDurationMs) * 100 : 0;

  const canvasCursorClass =
    canvasMode === "zoomFrame"
      ? cursorForHandle(hoverHandle)
      : canvasMode === "moveFrame"
      ? "cursor-move"
      : "cursor-pointer";

  const hasHardwareOption = recommendedEncoder && recommendedEncoder !== "libx264";

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100 flex flex-col select-none">
      {/* Studio Top Bar */}
      <header className="flex items-center justify-between px-5 py-3 border-b border-zinc-800 bg-zinc-900/60">
        <div className="flex items-center gap-3 min-w-0">
          <button
            disabled={isExporting}
            onClick={() => {
              videoRef.current?.pause();
              onBack();
            }}
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-800 hover:border-zinc-700 disabled:opacity-40 text-xs text-zinc-200 cursor-pointer shrink-0"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Recorder
          </button>
          <div className="min-w-0">
            <h2 className="text-sm font-semibold truncate">{fileName}</h2>
            <p className="text-[11px] text-zinc-400">
              Canvas Studio • {keyframes.length} zoom{" "}
              {keyframes.length === 1 ? "segment" : "segments"}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            disabled={isExporting}
            onClick={handleResetAll}
            title="Reset all zoom, spring, layout, and visual style settings"
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-800 hover:border-zinc-700 disabled:opacity-40 text-xs text-zinc-300 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Reset All
          </button>
          <span className="flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-indigo-500/15 border border-indigo-500/40 text-xs font-mono text-indigo-300">
            <ZoomIn className="w-3.5 h-3.5" />
            {canvasMode === "zoomFrame" ? "1.00× (Framing)" : `${liveScale.toFixed(2)}×`}
          </span>
          <button
            disabled={isExporting}
            onClick={() => {
              videoRef.current?.pause();
              setIsPlaying(false);
              setExportError(null);
              setExportResult(null);
              setExportProgress(0);
              setExportOpen(true);
            }}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-xs font-medium text-white cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            Export
          </button>
        </div>
      </header>

      {/* Main Stage + Tabbed Inspector */}
      <div className="flex-1 grid grid-cols-1 lg:grid-cols-[1fr_310px] min-h-0">
        {/* Video Canvas Preview */}
        <div className="flex flex-col items-center justify-center p-5 bg-zinc-950 relative overflow-hidden">
          <video
            key={videoReloadKey}
            ref={videoRef}
            crossOrigin="anonymous"
            src={videoSrc}
            playsInline
            preload="auto"
            className="fixed -left-[9999px] top-0 w-px h-px opacity-0 pointer-events-none"
            onLoadedMetadata={(e) => {
              const v = e.currentTarget;
              setDurationMs(v.duration * 1000);
            }}
            onLoadedData={() => {
              setLoadError(null);
              drawAtTime(currentMs);
            }}
            onCanPlay={() => setLoadError(null)}
            onSeeked={() => drawAtTime((videoRef.current?.currentTime ?? 0) * 1000)}
            onEnded={() => setIsPlaying(false)}
            onError={(e) => {
              const mediaErr = e.currentTarget.error;
              if (mediaErr && mediaErr.code === 1) return;
              setIsPlaying(false);
              setLoadError("Video stream interrupted. Click Reload Video to recover.");
            }}
          />

          {canvasMode !== "none" && (
            <div
              className={`mb-2 flex items-center gap-2 px-3 py-1 rounded-full border text-xs ${
                canvasMode === "moveFrame"
                  ? "bg-emerald-500/20 border-emerald-400/60 text-emerald-200"
                  : "bg-indigo-500/20 border-indigo-400/60 text-indigo-200"
              }`}
            >
              <span>
                {canvasMode === "moveFrame"
                  ? "Drag the video window anywhere inside the canvas"
                  : "Drag the box to pan • Drag corners to resize"}
              </span>
              <button
                onClick={() => setInteractionMode("none")}
                className={`flex items-center gap-1 px-2 py-0.5 rounded-full text-white text-[11px] font-medium cursor-pointer ${
                  canvasMode === "moveFrame"
                    ? "bg-emerald-600 hover:bg-emerald-500"
                    : "bg-indigo-500 hover:bg-indigo-400"
                }`}
              >
                <Check className="w-3 h-3" />
                Done
              </button>
            </div>
          )}

          <div
            className={`w-full max-w-4xl aspect-video bg-black rounded-xl border overflow-hidden flex items-center justify-center shadow-2xl ${
              canvasMode === "zoomFrame"
                ? "border-indigo-400 ring-2 ring-indigo-500/40"
                : canvasMode === "moveFrame"
                ? "border-emerald-400 ring-2 ring-emerald-500/40"
                : "border-zinc-800"
            }`}
          >
            <canvas
              ref={canvasRef}
              onPointerDown={handleCanvasPointerDown}
              onPointerMove={handleCanvasPointerMove}
              onPointerUp={handleCanvasPointerUp}
              className={`max-w-full max-h-full object-contain touch-none ${canvasCursorClass}`}
            />
          </div>

          {loadError && (
            <div className="mt-3 flex items-center gap-3 rounded-lg bg-red-500/10 border border-red-500/30 px-3 py-2 text-xs text-red-300">
              <span>{loadError}</span>
              <button
                onClick={() => {
                  setLoadError(null);
                  setVideoReloadKey((k) => k + 1);
                }}
                className="flex items-center gap-1 px-2 py-1 rounded bg-red-500/20 hover:bg-red-500/30 text-red-100 cursor-pointer"
              >
                <RefreshCw className="w-3 h-3" />
                Reload Video
              </button>
            </div>
          )}
        </div>

        {/* Right Controls Sidebar */}
        <aside className="border-l border-zinc-800 bg-zinc-900/40 flex flex-col min-h-0">
          <div className="grid grid-cols-2 border-b border-zinc-800 p-2 gap-1.5">
            <button
              onClick={() => {
                setActiveTab("zoom");
                if (canvasMode === "moveFrame") setInteractionMode("none");
              }}
              className={`py-1.5 rounded-lg text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer ${
                activeTab === "zoom"
                  ? "bg-zinc-100 text-zinc-950"
                  : "text-zinc-400 hover:text-zinc-200 hover:bg-zinc-900"
              }`}
            >
              <Sparkles className="w-3.5 h-3.5" />
              Zoom &amp; Motion
            </button>
            <button
              onClick={() => {
                setActiveTab("style");
                if (canvasMode === "zoomFrame") setInteractionMode("none");
              }}
              className={`py-1.5 rounded-lg text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer ${
                activeTab === "style"
                  ? "bg-zinc-100 text-zinc-950"
                  : "text-zinc-400 hover:text-zinc-200 hover:bg-zinc-900"
              }`}
            >
              <Palette className="w-3.5 h-3.5" />
              Style &amp; Layout
            </button>
          </div>

          <div className="p-4 space-y-4 overflow-y-auto flex-1">
            {activeTab === "zoom" ? (
              <>
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-zinc-400">Default Zoom Strength</span>
                    <span className="font-mono text-zinc-200">{zoomScale.toFixed(1)}×</span>
                  </div>
                  <input
                    type="range"
                    min={1.2}
                    max={2.5}
                    step={0.1}
                    value={zoomScale}
                    onChange={(e) => handleGlobalScaleChange(Number(e.target.value))}
                    className="w-full accent-indigo-500"
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="block text-xs text-zinc-400">Spring Feel</label>
                  <div className="grid grid-cols-3 gap-1.5">
                    {(["snappy", "balanced", "cinematic"] as const).map((preset) => (
                      <button
                        key={preset}
                        onClick={() => setSpringPreset(preset)}
                        className={`py-1.5 rounded-lg text-[11px] font-medium capitalize border cursor-pointer ${
                          springPreset === preset
                            ? "bg-zinc-100 text-zinc-950 border-zinc-100"
                            : "bg-zinc-950 text-zinc-400 border-zinc-800 hover:border-zinc-700"
                        }`}
                      >
                        {preset}
                      </button>
                    ))}
                  </div>
                </div>

                <label className="flex items-center gap-2 text-xs text-zinc-300 cursor-pointer pt-1">
                  <input
                    type="checkbox"
                    checked={manualOnly}
                    onChange={(e) => handleManualOnlyToggle(e.target.checked)}
                    className="accent-emerald-500"
                  />
                  Manual zoom markers only (ignore routine clicks)
                </label>

                {selectedKeyframe && (
                  <div className="rounded-xl bg-zinc-950 border border-indigo-500/40 p-3 space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-medium text-indigo-300">Selected Zoom</span>
                      <span className="font-mono text-[11px] text-zinc-400">
                        {((selectedKeyframe.endMs - selectedKeyframe.startMs) / 1000).toFixed(1)}s
                      </span>
                    </div>

                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="text-zinc-400">Segment Zoom</span>
                        <span className="font-mono text-zinc-200">
                          {selectedKeyframe.scale.toFixed(2)}×
                        </span>
                      </div>
                      <input
                        type="range"
                        min={MIN_SEGMENT_SCALE}
                        max={MAX_SEGMENT_SCALE}
                        step={0.05}
                        value={selectedKeyframe.scale}
                        onChange={(e) =>
                          setSelectedTarget(
                            selectedKeyframe.x,
                            selectedKeyframe.y,
                            Number(e.target.value)
                          )
                        }
                        className="w-full accent-indigo-500"
                      />
                    </div>

                    <button
                      onClick={() => {
                        const next: CanvasInteractionMode =
                          canvasMode === "zoomFrame" ? "none" : "zoomFrame";
                        videoRef.current?.pause();
                        setIsPlaying(false);
                        setInteractionMode(next);
                        seekToMs((selectedKeyframe.startMs + selectedKeyframe.endMs) / 2);
                      }}
                      className={`w-full py-1.5 px-2.5 rounded-lg text-xs font-medium border flex items-center justify-center gap-1.5 cursor-pointer ${
                        canvasMode === "zoomFrame"
                          ? "bg-indigo-500 text-white border-indigo-400"
                          : "bg-zinc-900 text-indigo-200 border-zinc-700 hover:border-indigo-400"
                      }`}
                    >
                      {canvasMode === "zoomFrame" ? (
                        <>
                          <Check className="w-3.5 h-3.5" />
                          Done Framing
                        </>
                      ) : (
                        <>
                          <Crosshair className="w-3.5 h-3.5" />
                          Adjust Zoom Frame on Video
                        </>
                      )}
                    </button>

                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <div className="flex justify-between text-[10px] text-zinc-400">
                          <span>Focus X</span>
                          <span>{Math.round(selectedKeyframe.x * 100)}%</span>
                        </div>
                        <input
                          type="range"
                          min={0}
                          max={1}
                          step={0.01}
                          value={selectedKeyframe.x}
                          onChange={(e) =>
                            setSelectedTarget(Number(e.target.value), selectedKeyframe.y)
                          }
                          className="w-full accent-indigo-500"
                        />
                      </div>
                      <div>
                        <div className="flex justify-between text-[10px] text-zinc-400">
                          <span>Focus Y</span>
                          <span>{Math.round(selectedKeyframe.y * 100)}%</span>
                        </div>
                        <input
                          type="range"
                          min={0}
                          max={1}
                          step={0.01}
                          value={selectedKeyframe.y}
                          onChange={(e) =>
                            setSelectedTarget(selectedKeyframe.x, Number(e.target.value))
                          }
                          className="w-full accent-indigo-500"
                        />
                      </div>
                    </div>
                  </div>
                )}

                <div className="pt-3 border-t border-zinc-800 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium text-zinc-300">Zoom Keyframes</span>
                    <button
                      onClick={addZoomAtPlayhead}
                      className="flex items-center gap-1 px-2 py-1 rounded-md bg-indigo-500/20 hover:bg-indigo-500/30 border border-indigo-500/40 text-[11px] text-indigo-200 cursor-pointer"
                    >
                      <Plus className="w-3 h-3" />
                      Add Here
                    </button>
                  </div>

                  {keyframes.length === 0 ? (
                    <p className="text-[11px] text-zinc-500">
                      No zoom keyframes yet. Click &ldquo;Add Here&rdquo; or disable manual-only
                      mode.
                    </p>
                  ) : (
                    <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1">
                      {keyframes.map((kf) => {
                        const isSelected = kf.id === selectedId;
                        return (
                          <div
                            key={kf.id}
                            className={`flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-xs ${
                              isSelected
                                ? "bg-indigo-500/15 border-indigo-400/70"
                                : "bg-zinc-950 border-zinc-800 hover:border-zinc-700"
                            }`}
                          >
                            <button
                              onClick={() => {
                                setSelectedId(kf.id);
                                setInteractionMode("none");
                                seekToMs((kf.startMs + kf.endMs) / 2);
                              }}
                              className="flex items-center gap-2 text-left min-w-0 flex-1 cursor-pointer"
                            >
                              <span
                                className={`w-2 h-2 rounded-full shrink-0 ${
                                  kf.source === "manual" ? "bg-emerald-400" : "bg-indigo-400"
                                }`}
                              />
                              <span className="font-mono text-[11px] text-zinc-200 truncate">
                                {formatTimecode(kf.startMs)} – {formatTimecode(kf.endMs)}
                              </span>
                            </button>
                            <button
                              onClick={() => removeKeyframe(kf.id)}
                              title="Delete zoom keyframe"
                              className="text-zinc-500 hover:text-red-400 cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </>
            ) : (
              <>
                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-zinc-300">
                    Canvas Aspect Ratio
                  </label>
                  <div className="grid grid-cols-4 gap-1.5">
                    {ASPECT_OPTIONS.map((opt) => (
                      <button
                        key={opt.id}
                        onClick={() =>
                          setStyle((prev) => ({ ...prev, aspectRatio: opt.id }))
                        }
                        className={`py-1.5 rounded-lg text-[11px] font-medium border cursor-pointer ${
                          style.aspectRatio === opt.id
                            ? "bg-zinc-100 text-zinc-950 border-zinc-100"
                            : "bg-zinc-950 text-zinc-400 border-zinc-800 hover:border-zinc-700"
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-2 pt-2 border-t border-zinc-800">
                  <label className="block text-xs font-medium text-zinc-300">
                    Canvas Backdrop
                  </label>
                  <div className="grid grid-cols-4 gap-2">
                    {BACKGROUND_PRESETS.map((preset) => {
                      const active = style.backgroundId === preset.id;
                      return (
                        <button
                          key={preset.id}
                          onClick={() =>
                            setStyle((prev) => ({ ...prev, backgroundId: preset.id }))
                          }
                          title={preset.label}
                          className={`group flex flex-col items-center gap-1 p-1 rounded-lg border cursor-pointer ${
                            active
                              ? "border-indigo-400 bg-indigo-500/15"
                              : "border-zinc-800 bg-zinc-950 hover:border-zinc-700"
                          }`}
                        >
                          <div
                            style={{ background: presetPreviewCss(preset) }}
                            className="w-full h-7 rounded-md border border-white/10"
                          />
                          <span className="text-[10px] text-zinc-400 group-hover:text-zinc-200">
                            {preset.label}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="space-y-3 pt-2 border-t border-zinc-800">
                  <div className="space-y-1">
                    <div className="flex justify-between text-xs">
                      <span className="text-zinc-400">Frame Padding</span>
                      <span className="font-mono text-zinc-200">{style.paddingPct}%</span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={35}
                      step={1}
                      value={style.paddingPct}
                      onChange={(e) =>
                        setStyle((prev) => ({ ...prev, paddingPct: Number(e.target.value) }))
                      }
                      className="w-full accent-indigo-500"
                    />
                  </div>

                  <div className="space-y-1">
                    <div className="flex justify-between text-xs">
                      <span className="text-zinc-400">Corner Radius</span>
                      <span className="font-mono text-zinc-200">{style.borderRadiusPx}px</span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={32}
                      step={2}
                      value={style.borderRadiusPx}
                      onChange={(e) =>
                        setStyle((prev) => ({
                          ...prev,
                          borderRadiusPx: Number(e.target.value),
                        }))
                      }
                      className="w-full accent-indigo-500"
                    />
                  </div>

                  <div className="space-y-1">
                    <div className="flex justify-between text-xs">
                      <span className="text-zinc-400">Drop Shadow</span>
                      <span className="font-mono text-zinc-200">
                        {Math.round(style.shadowIntensity * 100)}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={1}
                      step={0.05}
                      value={style.shadowIntensity}
                      onChange={(e) =>
                        setStyle((prev) => ({
                          ...prev,
                          shadowIntensity: Number(e.target.value),
                        }))
                      }
                      className="w-full accent-indigo-500"
                    />
                  </div>
                </div>

                <div className="space-y-2.5 pt-3 border-t border-zinc-800">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium text-zinc-300">
                      Video Window Position
                    </span>
                    <button
                      onClick={() =>
                        setInteractionMode(canvasMode === "moveFrame" ? "none" : "moveFrame")
                      }
                      className={`flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium border cursor-pointer ${
                        canvasMode === "moveFrame"
                          ? "bg-emerald-600 text-white border-emerald-400"
                          : "bg-zinc-900 text-emerald-300 border-zinc-700 hover:border-emerald-400"
                      }`}
                    >
                      <Move className="w-3 h-3" />
                      {canvasMode === "moveFrame" ? "Done Moving" : "Drag on Canvas"}
                    </button>
                  </div>

                  <div className="flex items-center gap-3">
                    <div className="grid grid-cols-3 gap-1 p-1.5 rounded-lg bg-zinc-950 border border-zinc-800 shrink-0">
                      {ALIGN_GRID.map((cell) => {
                        const isMatch =
                          Math.abs(style.frameAlignX - cell.x) < 0.04 &&
                          Math.abs(style.frameAlignY - cell.y) < 0.04;
                        return (
                          <button
                            key={cell.label}
                            title={cell.label}
                            onClick={() =>
                              setStyle((prev) => ({
                                ...prev,
                                frameAlignX: cell.x,
                                frameAlignY: cell.y,
                              }))
                            }
                            className={`w-5 h-5 rounded flex items-center justify-center cursor-pointer ${
                              isMatch
                                ? "bg-emerald-500 text-zinc-950"
                                : "bg-zinc-900 hover:bg-zinc-800"
                            }`}
                          >
                            <span
                              className={`w-1.5 h-1.5 rounded-full ${
                                isMatch ? "bg-zinc-950" : "bg-zinc-500"
                              }`}
                            />
                          </button>
                        );
                      })}
                    </div>

                    <div className="flex-1 space-y-2">
                      <div>
                        <div className="flex justify-between text-[10px] text-zinc-400">
                          <span>Horizontal</span>
                          <span>{Math.round(style.frameAlignX * 100)}%</span>
                        </div>
                        <input
                          type="range"
                          min={0}
                          max={1}
                          step={0.01}
                          value={style.frameAlignX}
                          onChange={(e) =>
                            setStyle((prev) => ({
                              ...prev,
                              frameAlignX: Number(e.target.value),
                            }))
                          }
                          className="w-full accent-emerald-500"
                        />
                      </div>
                      <div>
                        <div className="flex justify-between text-[10px] text-zinc-400">
                          <span>Vertical</span>
                          <span>{Math.round(style.frameAlignY * 100)}%</span>
                        </div>
                        <input
                          type="range"
                          min={0}
                          max={1}
                          step={0.01}
                          value={style.frameAlignY}
                          onChange={(e) =>
                            setStyle((prev) => ({
                              ...prev,
                              frameAlignY: Number(e.target.value),
                            }))
                          }
                          className="w-full accent-emerald-500"
                        />
                      </div>
                    </div>
                  </div>
                </div>

                <div className="space-y-2.5 pt-3 border-t border-zinc-800">
                  <label className="flex items-center gap-2 text-xs text-zinc-200 cursor-pointer">
                    <input
                      type="checkbox"
                      disabled={!telemetry}
                      checked={style.showCustomCursor}
                      onChange={(e) =>
                        setStyle((prev) => ({ ...prev, showCustomCursor: e.target.checked }))
                      }
                      className="accent-indigo-500"
                    />
                    <MousePointer2 className="w-3.5 h-3.5 text-indigo-400" />
                    Smoothed Studio Cursor
                  </label>

                  {style.showCustomCursor && (
                    <div className="space-y-1 pl-1">
                      <div className="flex justify-between text-[11px]">
                        <span className="text-zinc-400">Cursor Size</span>
                        <span className="font-mono text-zinc-200">
                          {style.cursorScale.toFixed(1)}×
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0.8}
                        max={2.0}
                        step={0.1}
                        value={style.cursorScale}
                        onChange={(e) =>
                          setStyle((prev) => ({
                            ...prev,
                            cursorScale: Number(e.target.value),
                          }))
                        }
                        className="w-full accent-indigo-500"
                      />
                    </div>
                  )}
                </div>

                <div className="space-y-2.5 pt-3 border-t border-zinc-800">
                  <label className="flex items-center gap-2 text-xs text-zinc-200 cursor-pointer">
                    <input
                      type="checkbox"
                      disabled={!telemetry}
                      checked={style.showClickRipples}
                      onChange={(e) =>
                        setStyle((prev) => ({ ...prev, showClickRipples: e.target.checked }))
                      }
                      className="accent-indigo-500"
                    />
                    Click-Ripple Rings
                  </label>

                  {style.showClickRipples && (
                    <div className="flex items-center gap-2 pl-1">
                      {RIPPLE_SWATCHES.map((hex) => (
                        <button
                          key={hex}
                          onClick={() => setStyle((prev) => ({ ...prev, rippleColor: hex }))}
                          style={{ backgroundColor: hex }}
                          className={`w-5 h-5 rounded-full cursor-pointer border-2 ${
                            style.rippleColor === hex
                              ? "border-white scale-110"
                              : "border-zinc-800"
                          }`}
                        />
                      ))}
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        </aside>
      </div>

      {/* Bottom Interactive Timeline */}
      <footer className="border-t border-zinc-800 bg-zinc-900/70 px-5 py-3.5 space-y-2.5">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <button
              disabled={isExporting}
              onClick={togglePlay}
              className="w-8 h-8 rounded-lg bg-zinc-100 hover:bg-white disabled:opacity-40 text-zinc-950 flex items-center justify-center cursor-pointer"
            >
              {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 ml-0.5" />}
            </button>
            <span className="font-mono text-xs text-zinc-200">
              {formatTimecode(currentMs)}{" "}
              <span className="text-zinc-500">/ {formatTimecode(effectiveDurationMs)}</span>
            </span>
          </div>

          <div className="flex items-center gap-4 text-[11px] text-zinc-400">
            <span className="hidden sm:inline text-zinc-500">
              Drag block edges to resize • Click block to frame zoom
            </span>
            <span className="flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-sm bg-indigo-500/70 inline-block" />
              Auto-Click
            </span>
            <span className="flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-sm bg-emerald-500/70 inline-block" />
              Manual
            </span>
          </div>
        </div>

        <div
          ref={timelineRef}
          onClick={handleTimelineClick}
          className="relative h-12 rounded-lg bg-zinc-950 border border-zinc-800 cursor-pointer overflow-hidden"
        >
          {keyframes.map((kf) => {
            const leftPct = (kf.startMs / effectiveDurationMs) * 100;
            const widthPct = Math.max(1.5, ((kf.endMs - kf.startMs) / effectiveDurationMs) * 100);
            const isSelected = kf.id === selectedId;
            return (
              <div
                key={kf.id}
                style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                onClick={(e) => {
                  e.stopPropagation();
                  setSelectedId(kf.id);
                  if (canvasMode === "zoomFrame") setInteractionMode("none");
                }}
                onPointerDown={(e) => {
                  e.stopPropagation();
                  setSelectedId(kf.id);
                  setDragState({
                    id: kf.id,
                    edge: "move",
                    originClientX: e.clientX,
                    origStartMs: kf.startMs,
                    origEndMs: kf.endMs,
                  });
                }}
                className={`absolute top-1.5 bottom-1.5 rounded-md border flex items-center justify-between cursor-grab active:cursor-grabbing ${
                  kf.source === "manual"
                    ? isSelected
                      ? "bg-emerald-500/40 border-emerald-300 ring-1 ring-emerald-300/60"
                      : "bg-emerald-500/25 border-emerald-400/60"
                    : isSelected
                    ? "bg-indigo-500/40 border-indigo-300 ring-1 ring-indigo-300/60"
                    : "bg-indigo-500/25 border-indigo-400/60"
                }`}
              >
                <div
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    setSelectedId(kf.id);
                    setDragState({
                      id: kf.id,
                      edge: "left",
                      originClientX: e.clientX,
                      origStartMs: kf.startMs,
                      origEndMs: kf.endMs,
                    });
                  }}
                  className="w-2 h-full cursor-ew-resize hover:bg-white/40 rounded-l-md"
                />

                <div
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    setSelectedId(kf.id);
                    setDragState({
                      id: kf.id,
                      edge: "right",
                      originClientX: e.clientX,
                      origStartMs: kf.startMs,
                      origEndMs: kf.endMs,
                    });
                  }}
                  className="w-2 h-full cursor-ew-resize hover:bg-white/40 rounded-r-md"
                />
              </div>
            );
          })}

          {clickEvents.map((ev, i) => {
            const leftPct = (ev.t / effectiveDurationMs) * 100;
            return (
              <div
                key={`${ev.t}-${i}`}
                style={{ left: `${leftPct}%` }}
                title={`${ev.kind} @ ${formatTimecode(ev.t)}`}
                className={`absolute bottom-1 w-1.5 h-1.5 -ml-0.75 rounded-full pointer-events-none ${
                  ev.kind === "manualZoom" ? "bg-emerald-300" : "bg-amber-300"
                }`}
              />
            );
          })}

          <div
            style={{ left: `${playheadPct}%` }}
            className="absolute top-0 bottom-0 w-0.5 bg-white shadow-[0_0_8px_rgba(255,255,255,0.8)] pointer-events-none"
          />
        </div>
      </footer>

      {/* Phase 8 Export Modal */}
      {exportOpen && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl bg-zinc-900 border border-zinc-800 shadow-2xl p-5 space-y-4">
            <div className="flex items-center justify-between border-b border-zinc-800 pb-3">
              <div className="flex items-center gap-2">
                <Download className="w-4 h-4 text-indigo-400" />
                <h3 className="text-sm font-semibold">Export Studio Video</h3>
              </div>
              {!isExporting && (
                <button
                  onClick={() => setExportOpen(false)}
                  className="p-1 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>

            {/* Format */}
            <div className="space-y-1.5">
              <label className="block text-xs text-zinc-400">Output Format</label>
              <div className="grid grid-cols-2 gap-2">
                <button
                  disabled={isExporting}
                  onClick={() => {
                    setExportFormat("mp4");
                    setExportFps(60);
                  }}
                  className={`py-2 rounded-lg text-xs font-medium border cursor-pointer ${
                    exportFormat === "mp4"
                      ? "bg-zinc-100 text-zinc-950 border-zinc-100"
                      : "bg-zinc-950 text-zinc-400 border-zinc-800"
                  }`}
                >
                  MP4 Video (H.264 + Audio)
                </button>
                <button
                  disabled={isExporting}
                  onClick={() => {
                    setExportFormat("gif");
                    setExportFps(20);
                    setOverwriteOriginal(false);
                  }}
                  className={`py-2 rounded-lg text-xs font-medium border cursor-pointer ${
                    exportFormat === "gif"
                      ? "bg-zinc-100 text-zinc-950 border-zinc-100"
                      : "bg-zinc-950 text-zinc-400 border-zinc-800"
                  }`}
                >
                  GIF Animation (Web / Docs)
                </button>
              </div>
            </div>

            {/* Frame Rate */}
            <div className="space-y-1.5">
              <label className="block text-xs text-zinc-400">Export Frame Rate</label>
              <div className="grid grid-cols-2 gap-2">
                {(exportFormat === "mp4" ? [30, 60] : [15, 20]).map((rate) => (
                  <button
                    key={rate}
                    disabled={isExporting}
                    onClick={() => setExportFps(rate)}
                    className={`py-1.5 rounded-lg text-xs font-medium border cursor-pointer ${
                      exportFps === rate
                        ? "bg-zinc-100 text-zinc-950 border-zinc-100"
                        : "bg-zinc-950 text-zinc-400 border-zinc-800"
                    }`}
                  >
                    {rate} FPS
                  </button>
                ))}
              </div>
            </div>

            {/* MP4 Encoder + Save Strategy */}
            {exportFormat === "mp4" && (
              <>
                <div className="space-y-1.5">
                  <label className="block text-xs text-zinc-400">Video Encoder</label>
                  <div className="grid grid-cols-2 gap-2">
                    {hasHardwareOption && (
                      <button
                        disabled={isExporting}
                        onClick={() => setExportEncoder(recommendedEncoder)}
                        className={`py-1.5 px-2 rounded-lg text-xs font-medium border cursor-pointer ${
                          exportEncoder === recommendedEncoder
                            ? "bg-zinc-100 text-zinc-950 border-zinc-100"
                            : "bg-zinc-950 text-zinc-400 border-zinc-800"
                        }`}
                      >
                        Hardware ({recommendedEncoder})
                      </button>
                    )}
                    <button
                      disabled={isExporting}
                      onClick={() => setExportEncoder("libx264")}
                      className={`py-1.5 px-2 rounded-lg text-xs font-medium border cursor-pointer ${
                        !hasHardwareOption ? "col-span-2" : ""
                      } ${
                        exportEncoder === "libx264"
                          ? "bg-zinc-100 text-zinc-950 border-zinc-100"
                          : "bg-zinc-950 text-zinc-400 border-zinc-800"
                      }`}
                    >
                      x264 Software (Universal)
                    </button>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label className="block text-xs text-zinc-400">Save Destination</label>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      disabled={isExporting}
                      onClick={() => setOverwriteOriginal(false)}
                      className={`py-1.5 px-2 rounded-lg text-xs font-medium border cursor-pointer ${
                        !overwriteOriginal
                          ? "bg-zinc-100 text-zinc-950 border-zinc-100"
                          : "bg-zinc-950 text-zinc-400 border-zinc-800"
                      }`}
                    >
                      Save Separate File
                    </button>
                    <button
                      disabled={isExporting}
                      onClick={() => setOverwriteOriginal(true)}
                      className={`py-1.5 px-2 rounded-lg text-xs font-medium border cursor-pointer ${
                        overwriteOriginal
                          ? "bg-amber-500/20 text-amber-200 border-amber-400"
                          : "bg-zinc-950 text-zinc-400 border-zinc-800"
                      }`}
                    >
                      Overwrite Original
                    </button>
                  </div>
                  <p className="text-[11px] text-zinc-500">
                    {overwriteOriginal
                      ? "Replaces the original MP4 and removes its old telemetry so it won't double-zoom if reopened."
                      : "Creates a new *_studio.mp4 file and preserves your raw capture + telemetry for future edits."}
                  </p>
                </div>
              </>
            )}

            {/* Progress Bar */}
            {isExporting && (
              <div className="space-y-1.5 pt-1">
                <div className="h-2 w-full rounded-full bg-zinc-800 overflow-hidden">
                  <div
                    style={{ width: `${exportProgress}%` }}
                    className="h-full bg-indigo-500 transition-all duration-100"
                  />
                </div>
                <p className="text-xs font-mono text-zinc-300">{exportStatus}</p>
              </div>
            )}

            {exportError && (
              <div className="rounded-lg bg-red-500/10 border border-red-500/30 p-3 text-xs text-red-300">
                {exportError}
              </div>
            )}

            {exportResult && !isExporting && (
              <div className="rounded-xl bg-emerald-500/10 border border-emerald-500/30 p-3 space-y-2 text-xs text-emerald-300">
                <div className="flex items-center gap-2 font-medium">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  Exported ({(exportResult.sizeBytes / (1024 * 1024)).toFixed(2)} MB)
                </div>
                <div className="text-emerald-400/80 break-all">{exportResult.outputPath}</div>
                <button
                  onClick={() =>
                    invoke("reveal_in_explorer", { path: exportResult.outputPath }).catch(
                      () => {}
                    )
                  }
                  className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-medium text-xs cursor-pointer"
                >
                  <FolderOpen className="w-3.5 h-3.5" />
                  Show in File Explorer
                </button>
              </div>
            )}

            {/* Modal Actions */}
            <div className="flex items-center justify-end gap-2 pt-2 border-t border-zinc-800">
              {isExporting ? (
                <button
                  onClick={() => {
                    cancelExportRef.current = true;
                  }}
                  className="px-4 py-2 rounded-lg bg-red-600/20 hover:bg-red-600/30 border border-red-500/40 text-xs font-medium text-red-200 cursor-pointer"
                >
                  Cancel Export
                </button>
              ) : (
                <>
                  <button
                    onClick={() => setExportOpen(false)}
                    className="px-3.5 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs text-zinc-200 cursor-pointer"
                  >
                    Close
                  </button>
                  <button
                    onClick={handleRunExport}
                    className="flex items-center gap-1.5 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-xs font-medium text-white cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Start Export
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}