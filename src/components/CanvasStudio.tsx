import { useEffect, useMemo, useRef, useState } from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import {
  ArrowLeft,
  Check,
  Crosshair,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Sparkles,
  Trash2,
  ZoomIn,
} from "lucide-react";
import type { SpringConfig, TelemetryTrack, ZoomKeyframe } from "../types/telemetry";
import { buildZoomKeyframes, clampCameraTarget } from "../engine/zoomCluster";
import { bakeCameraTrack, sampleCameraAt, sampleCursorAt } from "../engine/springCamera";
import { renderStudioFrame } from "../engine/canvasRenderer";

interface CanvasStudioProps {
  videoPath: string;
  eventsPath: string | null;
  onBack: () => void;
}

const SPRING_PRESETS: Record<"snappy" | "balanced" | "cinematic", SpringConfig> = {
  snappy: { stiffness: 260, damping: 30, mass: 1 },
  balanced: { stiffness: 180, damping: 26, mass: 1 },
  cinematic: { stiffness: 110, damping: 22, mass: 1.15 },
};

const MIN_KEYFRAME_MS = 300;
const MIN_SEGMENT_SCALE = 1.2;
const MAX_SEGMENT_SCALE = 3.0;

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
  /** Offset from box center when moving */
  offsetX: number;
  offsetY: number;
  /** Opposite corner kept fixed while resizing */
  anchorX: number;
  anchorY: number;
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
  rect: DOMRect
): BoxHandle | null {
  const box = getNormalizedBox(kf);
  const tolX = 14 / Math.max(1, rect.width);
  const tolY = 14 / Math.max(1, rect.height);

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

export function CanvasStudio({ videoPath, eventsPath, onBack }: CanvasStudioProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const timelineRef = useRef<HTMLDivElement | null>(null);

  const [telemetry, setTelemetry] = useState<TelemetryTrack | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [durationMs, setDurationMs] = useState(0);
  const [currentMs, setCurrentMs] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [liveScale, setLiveScale] = useState(1);

  // Global zoom & spring settings
  const [zoomScale, setZoomScale] = useState(1.8);
  const [manualOnly, setManualOnly] = useState(false);
  const [springPreset, setSpringPreset] = useState<"snappy" | "balanced" | "cinematic">("balanced");
  const [keyframes, setKeyframes] = useState<ZoomKeyframe[]>([]);

  // Per-keyframe selection, timeline drag, and canvas viewfinder drag
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [pickingTarget, setPickingTarget] = useState(false);
  const [dragState, setDragState] = useState<TimelineDragState | null>(null);
  const [hoverHandle, setHoverHandle] = useState<BoxHandle | null>(null);
  const boxDragRef = useRef<BoxDragState | null>(null);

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
    setPickingTarget(false);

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

  // Bake deterministic 60 FPS spring camera track
  const bakedTrack = useMemo(
    () => bakeCameraTrack(effectiveDurationMs, keyframes, SPRING_PRESETS[springPreset], 60),
    [effectiveDurationMs, keyframes, springPreset]
  );

  const bakedRef = useRef(bakedTrack);
  bakedRef.current = bakedTrack;

  const pickingRef = useRef(pickingTarget);
  pickingRef.current = pickingTarget;

  const selectedKfRef = useRef(selectedKeyframe);
  selectedKfRef.current = selectedKeyframe;

  const drawAtTime = (tMs: number) => {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas || video.readyState < 2) return;

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    if (canvas.width !== video.videoWidth || canvas.height !== video.videoHeight) {
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
    }

    const isPicking = pickingRef.current && selectedKfRef.current !== null;

    if (isPicking && selectedKfRef.current) {
      // Full 1.0x frame with draggable/resizable viewfinder overlay
      renderStudioFrame(ctx, video, canvas.width, canvas.height, { scale: 1, x: 0.5, y: 0.5 });

      const kf = selectedKfRef.current;
      const box = getNormalizedBox(kf);
      const boxX = box.x * canvas.width;
      const boxY = box.y * canvas.height;
      const boxW = box.w * canvas.width;
      const boxH = box.h * canvas.height;

      // Dim outside the zoom viewport
      ctx.fillStyle = "rgba(0, 0, 0, 0.52)";
      ctx.fillRect(0, 0, canvas.width, boxY);
      ctx.fillRect(0, boxY + boxH, canvas.width, canvas.height - (boxY + boxH));
      ctx.fillRect(0, boxY, boxX, boxH);
      ctx.fillRect(boxX + boxW, boxY, canvas.width - (boxX + boxW), boxH);

      // Viewfinder border
      const lw = Math.max(2, canvas.width * 0.0022);
      ctx.strokeStyle = "#818cf8";
      ctx.lineWidth = lw;
      ctx.strokeRect(boxX, boxY, boxW, boxH);

      // Rule-of-thirds subtle guide inside box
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

      // 4 draggable corner handles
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

      // Live scale label inside top-left of box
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
    renderStudioFrame(ctx, video, canvas.width, canvas.height, cam);
    setLiveScale(cam.scale);
  };

  // 60 FPS playback loop
  useEffect(() => {
    let rafId = 0;

    const tick = () => {
      const video = videoRef.current;
      if (video && !video.paused && !video.ended) {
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

  // Redraw immediately when paused and user edits keyframes, physics, or picker mode
  useEffect(() => {
    if (!isPlaying) {
      drawAtTime(currentMs);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bakedTrack, pickingTarget, selectedKeyframe]);

  // Spacebar play/pause + Esc/Enter to finish framing
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === "Space" && !(e.target instanceof HTMLInputElement)) {
        e.preventDefault();
        togglePlay();
      } else if (e.key === "Escape" || e.key === "Enter") {
        if (pickingRef.current) {
          pickingRef.current = false;
          setPickingTarget(false);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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
    const video = videoRef.current;
    if (!video) return;
    if (video.paused || video.ended) {
      if (video.ended) video.currentTime = 0;
      pickingRef.current = false;
      setPickingTarget(false);
      video.play().then(() => setIsPlaying(true)).catch((err) => setLoadError(String(err)));
    } else {
      video.pause();
      setIsPlaying(false);
    }
  }

  function seekToMs(tMs: number) {
    const clamped = Math.max(0, Math.min(effectiveDurationMs, tMs));
    const video = videoRef.current;
    if (video) {
      video.currentTime = clamped / 1000;
    }
    setCurrentMs(clamped);
    drawAtTime(clamped);
  }

  function handleTimelineClick(e: React.MouseEvent<HTMLDivElement>) {
    if (dragState) return;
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
    setPickingTarget(false);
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
    setSelectedId(null);
    setPickingTarget(false);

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

  // Interactive viewfinder drag & corner resize on the full 1.0x canvas
  function handleCanvasPointerDown(e: React.PointerEvent<HTMLCanvasElement>) {
    if (!pickingTarget || !selectedKeyframe) {
      togglePlay();
      return;
    }

    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const mx = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const my = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));

    const hit = hitTestBox(mx, my, selectedKeyframe, rect);
    const box = getNormalizedBox(selectedKeyframe);

    e.currentTarget.setPointerCapture(e.pointerId);

    if (hit === "move") {
      boxDragRef.current = {
        handle: "move",
        offsetX: mx - selectedKeyframe.x,
        offsetY: my - selectedKeyframe.y,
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
      // Clicked outside the box: snap box center here and allow immediate dragging
      setSelectedTarget(mx, my);
      boxDragRef.current = {
        handle: "move",
        offsetX: 0,
        offsetY: 0,
        anchorX: 0,
        anchorY: 0,
      };
    }
  }

  function handleCanvasPointerMove(e: React.PointerEvent<HTMLCanvasElement>) {
    if (!pickingTarget || !selectedKeyframe) return;

    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const mx = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const my = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));

    const active = boxDragRef.current;
    if (!active) {
      setHoverHandle(hitTestBox(mx, my, selectedKeyframe, rect));
      return;
    }

    if (active.handle === "move") {
      setSelectedTarget(mx - active.offsetX, my - active.offsetY);
      return;
    }

    // Aspect-locked opposite-corner resize
    const minSize = 1 / MAX_SEGMENT_SCALE;
    const maxScaleSize = 1 / MIN_SEGMENT_SCALE;
    const { anchorX: ax, anchorY: ay } = active;

    if (active.handle === "br") {
      const maxSize = Math.max(minSize, Math.min(maxScaleSize, 1 - ax, 1 - ay));
      const size = Math.max(minSize, Math.min(maxSize, Math.max(mx - ax, my - ay)));
      setSelectedTarget(ax + size / 2, ay + size / 2, 1 / size);
    } else if (active.handle === "tl") {
      const maxSize = Math.max(minSize, Math.min(maxScaleSize, ax, ay));
      const size = Math.max(minSize, Math.min(maxSize, Math.max(ax - mx, ay - my)));
      setSelectedTarget(ax - size / 2, ay - size / 2, 1 / size);
    } else if (active.handle === "tr") {
      const maxSize = Math.max(minSize, Math.min(maxScaleSize, 1 - ax, ay));
      const size = Math.max(minSize, Math.min(maxSize, Math.max(mx - ax, ay - my)));
      setSelectedTarget(ax + size / 2, ay - size / 2, 1 / size);
    } else if (active.handle === "bl") {
      const maxSize = Math.max(minSize, Math.min(maxScaleSize, ax, 1 - ay));
      const size = Math.max(minSize, Math.min(maxSize, Math.max(ax - mx, my - ay)));
      setSelectedTarget(ax - size / 2, ay + size / 2, 1 / size);
    }
  }

  function handleCanvasPointerUp(e: React.PointerEvent<HTMLCanvasElement>) {
    if (boxDragRef.current) {
      boxDragRef.current = null;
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
      setPickingTarget(false);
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

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100 flex flex-col select-none">
      {/* Studio Top Bar */}
      <header className="flex items-center justify-between px-5 py-3 border-b border-zinc-800 bg-zinc-900/60">
        <div className="flex items-center gap-3 min-w-0">
          <button
            onClick={() => {
              videoRef.current?.pause();
              onBack();
            }}
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-800 hover:border-zinc-700 text-xs text-zinc-200 cursor-pointer shrink-0"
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
          <span className="flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-indigo-500/15 border border-indigo-500/40 text-xs font-mono text-indigo-300">
            <ZoomIn className="w-3.5 h-3.5" />
            {pickingTarget ? "1.00× (Framing)" : `${liveScale.toFixed(2)}×`}
          </span>
        </div>
      </header>

      {/* Main Stage + Inspector */}
      <div className="flex-1 grid grid-cols-1 lg:grid-cols-[1fr_300px] min-h-0">
        {/* Video Canvas Preview */}
        <div className="flex flex-col items-center justify-center p-5 bg-zinc-950 relative overflow-hidden">
          <video
            ref={videoRef}
            src={videoSrc}
            playsInline
            preload="auto"
            className="hidden"
            onLoadedMetadata={(e) => {
              const v = e.currentTarget;
              setDurationMs(v.duration * 1000);
            }}
            onLoadedData={() => drawAtTime(0)}
            onSeeked={() => drawAtTime((videoRef.current?.currentTime ?? 0) * 1000)}
            onEnded={() => setIsPlaying(false)}
            onError={() =>
              setLoadError("Unable to load MP4 into Studio. Verify assetProtocol is enabled.")
            }
          />

          {pickingTarget && (
            <div className="mb-2 flex items-center gap-2 px-3 py-1 rounded-full bg-indigo-500/20 border border-indigo-400/60 text-xs text-indigo-200">
              <span>Drag the box to pan • Drag corners to resize</span>
              <button
                onClick={() => {
                  pickingRef.current = false;
                  setPickingTarget(false);
                }}
                className="flex items-center gap-1 px-2 py-0.5 rounded-full bg-indigo-500 hover:bg-indigo-400 text-white text-[11px] font-medium cursor-pointer"
              >
                <Check className="w-3 h-3" />
                Done
              </button>
            </div>
          )}

          <div
            className={`w-full max-w-4xl aspect-video bg-black rounded-xl border overflow-hidden flex items-center justify-center shadow-2xl ${
              pickingTarget ? "border-indigo-400 ring-2 ring-indigo-500/40" : "border-zinc-800"
            }`}
          >
            <canvas
              ref={canvasRef}
              onPointerDown={handleCanvasPointerDown}
              onPointerMove={handleCanvasPointerMove}
              onPointerUp={handleCanvasPointerUp}
              className={`max-w-full max-h-full object-contain touch-none ${
                pickingTarget ? cursorForHandle(hoverHandle) : "cursor-pointer"
              }`}
            />
          </div>

          {loadError && (
            <div className="mt-3 rounded-lg bg-red-500/10 border border-red-500/30 px-3 py-2 text-xs text-red-300">
              {loadError}
            </div>
          )}
        </div>

        {/* Right Controls Sidebar */}
        <aside className="border-l border-zinc-800 bg-zinc-900/40 p-4 space-y-4 overflow-y-auto">
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-1.5 text-xs font-semibold text-zinc-200">
              <Sparkles className="w-3.5 h-3.5 text-indigo-400" />
              Auto-Zoom Physics
            </span>
            <button
              onClick={handleResetAll}
              title="Reset zoom strength, spring feel, and keyframes to defaults"
              className="flex items-center gap-1 text-[11px] text-zinc-400 hover:text-zinc-200 cursor-pointer"
            >
              <RotateCcw className="w-3 h-3" />
              Reset All
            </button>
          </div>

          {/* Global Zoom Scale */}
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

          {/* Spring Feel */}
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

          {/* Manual Only Toggle */}
          <label className="flex items-center gap-2 text-xs text-zinc-300 cursor-pointer pt-1">
            <input
              type="checkbox"
              checked={manualOnly}
              onChange={(e) => handleManualOnlyToggle(e.target.checked)}
              className="accent-emerald-500"
            />
            Manual zoom markers only (ignore routine clicks)
          </label>

          {/* Selected Keyframe Editor */}
          {selectedKeyframe && (
            <div className="rounded-xl bg-zinc-950 border border-indigo-500/40 p-3 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-indigo-300">Selected Zoom</span>
                <span className="font-mono text-[11px] text-zinc-400">
                  {((selectedKeyframe.endMs - selectedKeyframe.startMs) / 1000).toFixed(1)}s
                </span>
              </div>

              {/* Per-keyframe magnification */}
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

              {/* Drag / Resize Zoom Frame on Video */}
              <button
                onClick={() => {
                  const next = !pickingTarget;
                  videoRef.current?.pause();
                  setIsPlaying(false);
                  pickingRef.current = next;
                  setPickingTarget(next);
                  seekToMs((selectedKeyframe.startMs + selectedKeyframe.endMs) / 2);
                }}
                className={`w-full py-1.5 px-2.5 rounded-lg text-xs font-medium border flex items-center justify-center gap-1.5 cursor-pointer ${
                  pickingTarget
                    ? "bg-indigo-500 text-white border-indigo-400"
                    : "bg-zinc-900 text-indigo-200 border-zinc-700 hover:border-indigo-400"
                }`}
              >
                {pickingTarget ? (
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

              {/* Fine X/Y focal controls */}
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

              <p className="text-[10px] text-zinc-500">
                Tip: Drag the timeline block edges to resize duration; drag the canvas box or its corners to frame the exact region.
              </p>
            </div>
          )}

          {/* Keyframe List */}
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
                No zoom keyframes yet. Click &ldquo;Add Here&rdquo; or disable manual-only mode.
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
                          pickingRef.current = false;
                          setPickingTarget(false);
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
        </aside>
      </div>

      {/* Bottom Interactive Timeline */}
      <footer className="border-t border-zinc-800 bg-zinc-900/70 px-5 py-3.5 space-y-2.5">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <button
              onClick={togglePlay}
              className="w-8 h-8 rounded-lg bg-zinc-100 hover:bg-white text-zinc-950 flex items-center justify-center cursor-pointer"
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

        {/* Scrubbable Track with Draggable Zoom Blocks */}
        <div
          ref={timelineRef}
          onClick={handleTimelineClick}
          className="relative h-12 rounded-lg bg-zinc-950 border border-zinc-800 cursor-pointer overflow-hidden"
        >
          {/* Zoom Keyframe Blocks */}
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
                  pickingRef.current = false;
                  setPickingTarget(false);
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
                {/* Left Resize Handle */}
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

                {/* Right Resize Handle */}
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

          {/* Individual Click / Marker Dots */}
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

          {/* Playhead */}
          <div
            style={{ left: `${playheadPct}%` }}
            className="absolute top-0 bottom-0 w-0.5 bg-white shadow-[0_0_8px_rgba(255,255,255,0.8)] pointer-events-none"
          />
        </div>
      </footer>
    </div>
  );
}