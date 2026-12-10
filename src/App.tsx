import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { register, unregisterAll } from "@tauri-apps/plugin-global-shortcut";
import { listen } from "@tauri-apps/api/event";
import {
  Cpu,
  Film,
  Gamepad2,
  Monitor,
  Square,
  Circle,
  CheckCircle2,
  Volume2,
  Mic,
  RefreshCw,
  AppWindow,
  Keyboard,
  MousePointerClick,
  RotateCcw,
  FolderOpen,
  FolderInput,
  Play,
} from "lucide-react";
import type {
  AudioSourcesSnapshot,
  CaptureTargetsSnapshot,
  HardwareProfile,
  RecordingEntry,
  RecordingResult,
} from "./types/recording";
import { CanvasStudio } from "./components/CanvasStudio";
import { FocusFrameLogo } from "./components/FocusFrameLogo";
import "./App.css";

const STORAGE_KEYS = {
  recordHotkey: "focusframe.hotkey.record",
  zoomHotkey: "focusframe.hotkey.zoom",
  saveDir: "focusframe.saveDir",
};

const DEFAULT_HOTKEYS = {
  record: "CommandOrControl+Shift+R",
  zoom: "CommandOrControl+Shift+Z",
};

function formatKeyEventToShortcut(e: KeyboardEvent): string | null {
  const ignored = new Set(["Control", "Shift", "Alt", "Meta"]);
  if (ignored.has(e.key)) return null;

  const parts: string[] = [];
  if (e.ctrlKey) parts.push("CommandOrControl");
  if (e.shiftKey) parts.push("Shift");
  if (e.altKey) parts.push("Alt");

  let key = e.key;
  if (key.length === 1) {
    key = key.toUpperCase();
  } else if (key === " ") {
    key = "Space";
  }

  const isFnKey = /^F([1-9]|1[0-2])$/.test(key);
  if (parts.length === 0 && !isFnKey) return null;

  parts.push(key);
  return parts.join("+");
}

function prettyShortcut(shortcut: string): string {
  return shortcut.replace("CommandOrControl", "Ctrl");
}

function App() {
  const [hw, setHw] = useState<HardwareProfile | null>(null);
  const [probing, setProbing] = useState(true);
  const [selectedEncoder, setSelectedEncoder] = useState("");
  const [selectedCapture, setSelectedCapture] = useState("");

  // Capture target (Monitor vs Specific Window)
  const [targets, setTargets] = useState<CaptureTargetsSnapshot>({ monitors: [], windows: [] });
  const [targetKind, setTargetKind] = useState<"monitor" | "window">("monitor");
  const [selectedMonitorIdx, setSelectedMonitorIdx] = useState(0);
  const [selectedWindowHwnd, setSelectedWindowHwnd] = useState<number | null>(null);
  const [hideCursor, setHideCursor] = useState(false);

  // Save location (defaults to C:\Users\<You>\Videos\FocusFrame when customSaveDir is empty)
  const [defaultSaveDir, setDefaultSaveDir] = useState("");
  const [customSaveDir, setCustomSaveDir] = useState(
    () => localStorage.getItem(STORAGE_KEYS.saveDir) || ""
  );

  // Audio routing
  const [audioSources, setAudioSources] = useState<AudioSourcesSnapshot>({
    microphones: [],
    apps: [],
  });
  const [desktopAudioMode, setDesktopAudioMode] = useState<"none" | "system" | "apps">("system");
  const [selectedAppPids, setSelectedAppPids] = useState<number[]>([]);
  const [appSearch, setAppSearch] = useState("");
  const [micEnabled, setMicEnabled] = useState(false);
  const [selectedMicId, setSelectedMicId] = useState("");

  // Keybinds
  const [recordHotkey, setRecordHotkey] = useState(
    () => localStorage.getItem(STORAGE_KEYS.recordHotkey) || "CommandOrControl+Shift+R"
  );
  const [zoomHotkey, setZoomHotkey] = useState(
    () => localStorage.getItem(STORAGE_KEYS.zoomHotkey) || "CommandOrControl+Shift+Z"
  );
  const [bindingField, setBindingField] = useState<"record" | "zoom" | null>(null);
  const [hotkeyStatus, setHotkeyStatus] = useState<string | null>(null);

  // Core capture settings
  const [mode, setMode] = useState<"creator" | "gameplay">("creator");
  const [fps, setFps] = useState<30 | 60>(60);
  const [quality, setQuality] = useState<"low" | "balanced" | "high">("balanced");

  const [isRecording, setIsRecording] = useState(false);
  const [isFinalizing, setIsFinalizing] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [zoomMarkers, setZoomMarkers] = useState(0);
  const [lastResult, setLastResult] = useState<RecordingResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [studioSession, setStudioSession] = useState<{
    videoPath: string;
    eventsPath: string | null;
  } | null>(null);
  const [recentRecordings, setRecentRecordings] = useState<RecordingEntry[]>([]);

  const refreshRecordings = (dirOverride?: string) => {
    const dir = dirOverride !== undefined ? dirOverride : customSaveDir;
    invoke<RecordingEntry[]>("list_recordings", {
      saveDir: dir.trim() || null,
    })
      .then((list) => setRecentRecordings(list))
      .catch(() => {});
  };

  const refreshSources = () => {
    invoke<AudioSourcesSnapshot>("list_audio_sources")
      .then((snapshot) => {
        setAudioSources(snapshot);
        setSelectedMicId((prev) => {
          if (prev && snapshot.microphones.some((m) => m.id === prev)) return prev;
          const def = snapshot.microphones.find((m) => m.isDefault) ?? snapshot.microphones[0];
          return def ? def.id : "";
        });
      })
      .catch((err) => setError(String(err)));

    invoke<CaptureTargetsSnapshot>("list_capture_targets")
      .then((snap) => {
        setTargets(snap);
        setSelectedWindowHwnd((prev) => {
          if (prev && snap.windows.some((w) => w.hwnd === prev)) return prev;
          return snap.windows[0]?.hwnd ?? null;
        });
      })
      .catch((err) => setError(String(err)));
  };

  useEffect(() => {
    invoke<HardwareProfile>("probe_hardware")
      .then((profile) => {
        setHw(profile);
        setSelectedEncoder(profile.recommendedEncoder);
        setSelectedCapture(profile.recommendedCapture);
      })
      .catch((err) => setError(String(err)))
      .finally(() => setProbing(false));

    invoke<string>("get_default_recordings_dir")
      .then((dir) => setDefaultSaveDir(dir))
      .catch(() => {});

    refreshSources();
    refreshRecordings();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!isRecording) return;
    const id = window.setInterval(() => setElapsed((prev) => prev + 1), 1000);
    return () => window.clearInterval(id);
  }, [isRecording]);

  useEffect(() => {
    if (!bindingField) return;

    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") {
        setBindingField(null);
        return;
      }
      const combo = formatKeyEventToShortcut(e);
      if (!combo) return;

      if (bindingField === "record") {
        setRecordHotkey(combo);
        localStorage.setItem(STORAGE_KEYS.recordHotkey, combo);
      } else {
        setZoomHotkey(combo);
        localStorage.setItem(STORAGE_KEYS.zoomHotkey, combo);
      }
      setBindingField(null);
    };

    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [bindingField]);

  const activeEncoder = hw?.availableEncoders.find((e) => e.id === selectedEncoder);
  const activeSaveDir = customSaveDir.trim() || defaultSaveDir || "Videos\\FocusFrame";

  const toggleAppPid = (pid: number) => {
    setSelectedAppPids((prev) =>
      prev.includes(pid) ? prev.filter((id) => id !== pid) : [...prev, pid]
    );
  };

  async function handleChooseSaveDir() {
    if (isRecording) return;
    try {
      const chosen = await invoke<string | null>("pick_recordings_folder", {
        initialDir: customSaveDir.trim() || defaultSaveDir || null,
      });
      if (chosen) {
        setCustomSaveDir(chosen);
        localStorage.setItem(STORAGE_KEYS.saveDir, chosen);
        refreshRecordings(chosen);
      }
    } catch (err) {
      setError(String(err));
    }
  }

  function handleResetSaveDir() {
    if (isRecording) return;
    setCustomSaveDir("");
    localStorage.removeItem(STORAGE_KEYS.saveDir);
    refreshRecordings("");
  }

  async function handleStart() {
    if (!hw || !selectedEncoder || !selectedCapture || isRecording || isFinalizing) return;
    if (desktopAudioMode === "apps" && selectedAppPids.length === 0) {
      setError("Select at least one running app, or switch Desktop Audio to Full System / Off.");
      return;
    }
    if (targetKind === "window" && !selectedWindowHwnd) {
      setError("Select an open window to record, or switch back to Full Display.");
      return;
    }

    setError(null);
    setLastResult(null);
    setZoomMarkers(0);
    try {
      await invoke<string>("start_recording", {
        config: {
          fps,
          quality,
          mode,
          encoder: selectedEncoder,
          captureMethod: selectedCapture,
          hideCursor,
          saveDir: customSaveDir.trim() || null,
          target: {
            kind: targetKind,
            monitorIndex: selectedMonitorIdx,
            windowHwnd: targetKind === "window" ? selectedWindowHwnd : null,
          },
          audio: {
            desktopMode: desktopAudioMode,
            appPids: desktopAudioMode === "apps" ? selectedAppPids : [],
            micDeviceId: micEnabled && selectedMicId ? selectedMicId : null,
          },
        },
      });
      setElapsed(0);
      setIsRecording(true);
    } catch (err) {
      setError(String(err));
    }
  }

  async function handleStop() {
    if (!isRecording || isFinalizing) return;
    setIsFinalizing(true);
    try {
      const result = await invoke<RecordingResult>("stop_recording");
      setIsRecording(false);
      setLastResult(result);
      refreshRecordings();
    } catch (err) {
      setError(String(err));
      setIsRecording(false);
    } finally {
      setIsFinalizing(false);
    }
  }

  async function handleManualZoom() {
    if (!isRecording) return;
    try {
      await invoke<number>("trigger_manual_zoom");
      setZoomMarkers((prev) => prev + 1);
    } catch {
      // Ignore if recording already ended
    }
  }

  const handlersRef = useRef({ handleStart, handleStop, handleManualZoom, isRecording });
  handlersRef.current = { handleStart, handleStop, handleManualZoom, isRecording };

  useEffect(() => {
    if (bindingField) return;

    let cancelled = false;
    (async () => {
      try {
        await unregisterAll();
        if (cancelled) return;

        await register(recordHotkey, (event) => {
          if (event.state === "Pressed") {
            if (handlersRef.current.isRecording) {
              handlersRef.current.handleStop();
            } else {
              handlersRef.current.handleStart();
            }
          }
        });

        if (zoomHotkey !== recordHotkey) {
          await register(zoomHotkey, (event) => {
            if (event.state === "Pressed") {
              handlersRef.current.handleManualZoom();
            }
          });
        }
        setHotkeyStatus(null);
      } catch (err) {
        setHotkeyStatus(`Shortcut conflict: ${String(err)}`);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [recordHotkey, zoomHotkey, bindingField]);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    listen<string>("recording-interrupted", (event) => {
      setError(event.payload);
      if (handlersRef.current.isRecording) {
        handlersRef.current.handleStop();
      }
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      if (unlisten) unlisten();
    };
  }, []);

  const formatTime = (secs: number) => {
    const m = String(Math.floor(secs / 60)).padStart(2, "0");
    const s = String(secs % 60).padStart(2, "0");
    return `${m}:${s}`;
  };

  if (studioSession) {
    return (
      <CanvasStudio
        videoPath={studioSession.videoPath}
        eventsPath={studioSession.eventsPath}
        recommendedEncoder={hw?.recommendedEncoder ?? "libx264"}
        onOverwroteOriginal={() => {
          setStudioSession((prev) => (prev ? { ...prev, eventsPath: null } : null));
          refreshRecordings();
        }}
        onBack={() => {
          setStudioSession(null);
          refreshRecordings();
        }}
      />
    );
  }

  return (
    <main className="min-h-screen bg-zinc-950 text-zinc-100 p-6 flex flex-col justify-between select-none">
      <div className="space-y-4">
        <header className="flex items-center justify-between border-b border-zinc-800 pb-4">
          <div className="flex items-center gap-3">
            <FocusFrameLogo className="w-10 h-10" />
            <div>
              <h1 className="text-xl font-bold tracking-tight bg-gradient-to-r from-indigo-300 via-indigo-200 to-cyan-300 bg-clip-text text-transparent">
                FocusFrame
              </h1>
              <p className="text-xs text-zinc-400">Lightweight GPU Screen Recorder</p>
            </div>
          </div>

          <div className="flex items-center gap-2 rounded-full bg-zinc-900 border border-zinc-800 px-3 py-1.5 text-xs">
            <Cpu className="w-3.5 h-3.5 text-emerald-400" />
            {probing ? (
              <span className="text-zinc-400">Probing hardware...</span>
            ) : activeEncoder ? (
              <span className={activeEncoder.isHardware ? "text-emerald-400" : "text-amber-400"}>
                {activeEncoder.label}
              </span>
            ) : (
              <span className="text-red-400">Probe failed</span>
            )}
          </div>
        </header>

        {/* Mode Switcher */}
        <section className="grid grid-cols-2 gap-3">
          <button
            disabled={isRecording}
            onClick={() => setMode("creator")}
            className={`p-3 rounded-xl border text-left transition ${
              mode === "creator"
                ? "bg-indigo-500/15 border-indigo-500 text-white"
                : "bg-zinc-900 border-zinc-800 text-zinc-400 hover:border-zinc-700"
            }`}
          >
            <div className="flex items-center gap-2 font-medium text-sm">
              <Film className="w-4 h-4 text-indigo-400" />
              Creator Mode
            </div>
            <p className="text-xs text-zinc-400 mt-1">
              Auto-zoom cursor tracking &amp; Canvas Studio export
            </p>
          </button>

          <button
            disabled={isRecording}
            onClick={() => setMode("gameplay")}
            className={`p-3 rounded-xl border text-left transition ${
              mode === "gameplay"
                ? "bg-emerald-500/15 border-emerald-500 text-white"
                : "bg-zinc-900 border-zinc-800 text-zinc-400 hover:border-zinc-700"
            }`}
          >
            <div className="flex items-center gap-2 font-medium text-sm">
              <Gamepad2 className="w-4 h-4 text-emerald-400" />
              Gameplay Mode
            </div>
            <p className="text-xs text-zinc-400 mt-1">
              Low-overhead 60fps GPU capture + manual zoom keybind
            </p>
          </button>
        </section>

        {/* Capture Target (Display or Specific Window) */}
        <section className="bg-zinc-900/70 border border-zinc-800 rounded-xl p-4 space-y-3">
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-1.5 text-xs font-medium text-zinc-200">
              <AppWindow className="w-3.5 h-3.5 text-indigo-400" />
              Capture Source
            </span>
            <button
              disabled={isRecording}
              onClick={refreshSources}
              className="flex items-center gap-1 text-[11px] text-zinc-400 hover:text-zinc-200 cursor-pointer"
            >
              <RefreshCw className="w-3 h-3" />
              Refresh Windows &amp; Audio
            </button>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <button
              disabled={isRecording}
              onClick={() => setTargetKind("monitor")}
              className={`py-1.5 px-3 rounded-lg text-xs font-medium border flex items-center justify-center gap-1.5 ${
                targetKind === "monitor"
                  ? "bg-zinc-100 text-zinc-950 border-zinc-100"
                  : "bg-zinc-950 text-zinc-400 border-zinc-800"
              }`}
            >
              <Monitor className="w-3.5 h-3.5" />
              Full Display
            </button>
            <button
              disabled={isRecording}
              onClick={() => setTargetKind("window")}
              className={`py-1.5 px-3 rounded-lg text-xs font-medium border flex items-center justify-center gap-1.5 ${
                targetKind === "window"
                  ? "bg-zinc-100 text-zinc-950 border-zinc-100"
                  : "bg-zinc-950 text-zinc-400 border-zinc-800"
              }`}
            >
              <AppWindow className="w-3.5 h-3.5" />
              Specific Window
            </button>
          </div>

          {targetKind === "monitor" ? (
            <select
              disabled={isRecording}
              value={selectedMonitorIdx}
              onChange={(e) => setSelectedMonitorIdx(Number(e.target.value))}
              className="w-full rounded-lg bg-zinc-950 border border-zinc-800 px-2.5 py-1.5 text-xs text-zinc-100 focus:outline-none focus:border-zinc-600"
            >
              {targets.monitors.map((mon) => (
                <option key={mon.index} value={mon.index}>
                  {mon.name}
                </option>
              ))}
            </select>
          ) : (
            <div className="space-y-1">
              <select
                disabled={isRecording}
                value={selectedWindowHwnd ?? ""}
                onChange={(e) => setSelectedWindowHwnd(Number(e.target.value))}
                className="w-full rounded-lg bg-zinc-950 border border-zinc-800 px-2.5 py-1.5 text-xs text-zinc-100 focus:outline-none focus:border-zinc-600"
              >
                {targets.windows.length === 0 ? (
                  <option value="">No visible windows detected</option>
                ) : (
                  targets.windows.map((w) => (
                    <option key={w.hwnd} value={w.hwnd}>
                      [{w.processName}] {w.title} ({w.width}×{w.height})
                    </option>
                  ))
                )}
              </select>
              <p className="text-[11px] text-zinc-500">
                Uses GPU region cropping (keep the target window visible on screen while recording).
              </p>
            </div>
          )}

          <label className="flex items-center gap-2 pt-1 text-xs text-zinc-300 cursor-pointer">
            <input
              type="checkbox"
              disabled={isRecording}
              checked={hideCursor}
              onChange={(e) => setHideCursor(e.target.checked)}
              className="accent-indigo-500"
            />
            <MousePointerClick className="w-3.5 h-3.5 text-indigo-400" />
            Hide OS cursor in raw video (use smooth Studio cursor + click ripples later)
          </label>
        </section>

        {/* Video Settings */}
        <section className="grid grid-cols-2 gap-3 bg-zinc-900/70 border border-zinc-800 rounded-xl p-4">
          <div>
            <label className="block text-xs text-zinc-400 mb-1.5">Frame Rate</label>
            <div className="flex gap-2">
              {([30, 60] as const).map((rate) => (
                <button
                  key={rate}
                  disabled={isRecording}
                  onClick={() => setFps(rate)}
                  className={`flex-1 py-1.5 rounded-lg text-xs font-medium border ${
                    fps === rate
                      ? "bg-zinc-100 text-zinc-950 border-zinc-100"
                      : "bg-zinc-950 text-zinc-400 border-zinc-800"
                  }`}
                >
                  {rate} FPS
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="block text-xs text-zinc-400 mb-1.5">Quality Preset</label>
            <div className="flex gap-1.5">
              {(["low", "balanced", "high"] as const).map((q) => (
                <button
                  key={q}
                  disabled={isRecording}
                  onClick={() => setQuality(q)}
                  className={`flex-1 py-1.5 rounded-lg text-xs font-medium capitalize border ${
                    quality === q
                      ? "bg-zinc-100 text-zinc-950 border-zinc-100"
                      : "bg-zinc-950 text-zinc-400 border-zinc-800"
                  }`}
                >
                  {q}
                </button>
              ))}
            </div>
          </div>

          {hw && (
            <>
              <div className="pt-2 border-t border-zinc-800">
                <label className="flex items-center gap-1.5 text-xs text-zinc-400 mb-1.5">
                  <Cpu className="w-3.5 h-3.5 text-zinc-500" />
                  Video Encoder
                </label>
                <select
                  disabled={isRecording}
                  value={selectedEncoder}
                  onChange={(e) => setSelectedEncoder(e.target.value)}
                  className="w-full rounded-lg bg-zinc-950 border border-zinc-800 px-2.5 py-1.5 text-xs text-zinc-100 focus:outline-none focus:border-zinc-600"
                >
                  {hw.availableEncoders.map((enc) => (
                    <option key={enc.id} value={enc.id}>
                      {enc.label}
                      {enc.id === hw.recommendedEncoder ? " (Auto)" : ""}
                    </option>
                  ))}
                </select>
              </div>

              <div className="pt-2 border-t border-zinc-800">
                <label className="flex items-center gap-1.5 text-xs text-zinc-400 mb-1.5">
                  <Monitor className="w-3.5 h-3.5 text-zinc-500" />
                  Capture Pipeline
                </label>
                <select
                  disabled={isRecording}
                  value={selectedCapture}
                  onChange={(e) => setSelectedCapture(e.target.value)}
                  className="w-full rounded-lg bg-zinc-950 border border-zinc-800 px-2.5 py-1.5 text-xs text-zinc-100 focus:outline-none focus:border-zinc-600"
                >
                  {hw.availableCaptures.map((cap) => (
                    <option key={cap.id} value={cap.id}>
                      {cap.label}
                      {cap.id === hw.recommendedCapture ? " (Auto)" : ""}
                    </option>
                  ))}
                </select>
              </div>
            </>
          )}
        </section>

        {/* Audio Routing */}
        <section className="bg-zinc-900/70 border border-zinc-800 rounded-xl p-4 space-y-3">
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-1.5 text-xs font-medium text-zinc-200">
              <Volume2 className="w-3.5 h-3.5 text-indigo-400" />
              Audio Routing (WASAPI)
            </span>
          </div>

          <div className="grid grid-cols-3 gap-2">
            {(
              [
                { id: "none", label: "No Desktop Audio" },
                { id: "system", label: "Full System Audio" },
                { id: "apps", label: "Specific Apps" },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                disabled={isRecording}
                onClick={() => setDesktopAudioMode(opt.id)}
                className={`py-1.5 px-2 rounded-lg text-xs font-medium border transition ${
                  desktopAudioMode === opt.id
                    ? "bg-zinc-100 text-zinc-950 border-zinc-100"
                    : "bg-zinc-950 text-zinc-400 border-zinc-800 hover:border-zinc-700"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {desktopAudioMode === "apps" && (
            <div className="space-y-2">
              <input
                type="text"
                disabled={isRecording}
                value={appSearch}
                onChange={(e) => setAppSearch(e.target.value)}
                placeholder="Filter open apps (e.g. Edge, Discord, game)..."
                className="w-full rounded-lg bg-zinc-950 border border-zinc-800 px-2.5 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-zinc-600"
              />
              <div className="max-h-32 overflow-y-auto rounded-lg bg-zinc-950 border border-zinc-800 p-1.5 space-y-1">
                {audioSources.apps
                  .filter((app) => {
                    const q = appSearch.trim().toLowerCase();
                    if (!q) return true;
                    return (
                      app.name.toLowerCase().includes(q) ||
                      app.windowTitle.toLowerCase().includes(q)
                    );
                  })
                  .map((app) => {
                    const checked = selectedAppPids.includes(app.pid);
                    return (
                      <label
                        key={app.pid}
                        className={`flex items-center gap-2 px-2 py-1.5 rounded text-xs cursor-pointer ${
                          checked
                            ? "bg-indigo-500/20 text-indigo-200"
                            : "text-zinc-300 hover:bg-zinc-900"
                        }`}
                      >
                        <input
                          type="checkbox"
                          disabled={isRecording}
                          checked={checked}
                          onChange={() => toggleAppPid(app.pid)}
                          className="accent-indigo-500 shrink-0"
                        />
                        <span className="font-medium shrink-0">{app.name}</span>
                        <span className="text-zinc-500 truncate">— {app.windowTitle}</span>
                      </label>
                    );
                  })}
              </div>
            </div>
          )}

          {/* Optional Microphone */}
          <div className="pt-2 border-t border-zinc-800 flex items-center gap-3">
            <label className="flex items-center gap-2 text-xs text-zinc-300 cursor-pointer shrink-0">
              <input
                type="checkbox"
                disabled={isRecording || audioSources.microphones.length === 0}
                checked={micEnabled}
                onChange={(e) => setMicEnabled(e.target.checked)}
                className="accent-emerald-500"
              />
              <Mic className="w-3.5 h-3.5 text-emerald-400" />
              Microphone
            </label>
            <select
              disabled={isRecording || !micEnabled}
              value={selectedMicId}
              onChange={(e) => setSelectedMicId(e.target.value)}
              className="flex-1 rounded-lg bg-zinc-950 border border-zinc-800 px-2.5 py-1.5 text-xs text-zinc-100 disabled:opacity-40 focus:outline-none focus:border-zinc-600"
            >
              {audioSources.microphones.length === 0 ? (
                <option value="">No microphone detected</option>
              ) : (
                audioSources.microphones.map((mic) => (
                  <option key={mic.id} value={mic.id}>
                    {mic.name}
                    {mic.isDefault ? " (Default)" : ""}
                  </option>
                ))
              )}
            </select>
          </div>
        </section>

        {/* Global Keybinds */}
        <section className="bg-zinc-900/70 border border-zinc-800 rounded-xl p-4 space-y-2.5">
          <div className="flex items-center gap-1.5 text-xs font-medium text-zinc-200">
            <Keyboard className="w-3.5 h-3.5 text-emerald-400" />
            Global Keybinds (works inside games &amp; minimized)
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="flex items-center justify-between bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-2 gap-2">
              <span className="text-xs text-zinc-400">Start / Stop</span>
              <div className="flex items-center gap-1.5">
                <button
                  disabled={isRecording}
                  onClick={() => setBindingField(bindingField === "record" ? null : "record")}
                  className={`px-2 py-0.5 rounded text-[11px] font-mono border cursor-pointer ${
                    bindingField === "record"
                      ? "bg-indigo-500/20 border-indigo-400 text-indigo-200 animate-pulse"
                      : "bg-zinc-900 border-zinc-700 text-zinc-200 hover:border-zinc-500"
                  }`}
                >
                  {bindingField === "record" ? "Press keys..." : prettyShortcut(recordHotkey)}
                </button>
                {recordHotkey !== DEFAULT_HOTKEYS.record && (
                  <button
                    type="button"
                    disabled={isRecording}
                    title={`Reset to ${prettyShortcut(DEFAULT_HOTKEYS.record)}`}
                    onClick={() => {
                      setRecordHotkey(DEFAULT_HOTKEYS.record);
                      localStorage.removeItem(STORAGE_KEYS.recordHotkey);
                    }}
                    className="p-1 rounded text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" />
                  </button>
                )}
              </div>
            </div>

            <div className="flex items-center justify-between bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-2 gap-2">
              <span className="text-xs text-zinc-400">Zoom Marker</span>
              <div className="flex items-center gap-1.5">
                <button
                  disabled={isRecording}
                  onClick={() => setBindingField(bindingField === "zoom" ? null : "zoom")}
                  className={`px-2 py-0.5 rounded text-[11px] font-mono border cursor-pointer ${
                    bindingField === "zoom"
                      ? "bg-indigo-500/20 border-indigo-400 text-indigo-200 animate-pulse"
                      : "bg-zinc-900 border-zinc-700 text-zinc-200 hover:border-zinc-500"
                  }`}
                >
                  {bindingField === "zoom" ? "Press keys..." : prettyShortcut(zoomHotkey)}
                </button>
                {zoomHotkey !== DEFAULT_HOTKEYS.zoom && (
                  <button
                    type="button"
                    disabled={isRecording}
                    title={`Reset to ${prettyShortcut(DEFAULT_HOTKEYS.zoom)}`}
                    onClick={() => {
                      setZoomHotkey(DEFAULT_HOTKEYS.zoom);
                      localStorage.removeItem(STORAGE_KEYS.zoomHotkey);
                    }}
                    className="p-1 rounded text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" />
                  </button>
                )}
              </div>
            </div>
          </div>

          {hotkeyStatus && <p className="text-[11px] text-amber-400">{hotkeyStatus}</p>}
        </section>

        {error && (
          <div className="rounded-xl bg-red-500/10 border border-red-500/30 p-3 text-xs text-red-300">
            {error}
          </div>
        )}

        {lastResult && (
          <div className="rounded-xl bg-emerald-500/10 border border-emerald-500/30 p-3 text-xs text-emerald-300 flex items-center justify-between gap-3">
            <div className="flex items-start gap-2 min-w-0">
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
              <div className="min-w-0">
                <div className="font-medium">
                  Saved ({lastResult.durationSecs.toFixed(1)}s • {lastResult.audioTracks} audio{" "}
                  {lastResult.audioTracks === 1 ? "track" : "tracks"} • {lastResult.eventCount}{" "}
                  events)
                </div>
                <div className="text-emerald-400/80 truncate mt-0.5">{lastResult.outputPath}</div>
              </div>
            </div>
            <button
              onClick={() =>
                setStudioSession({
                  videoPath: lastResult.outputPath,
                  eventsPath: lastResult.eventsPath,
                })
              }
              className="shrink-0 flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-medium text-xs cursor-pointer"
            >
              <Play className="w-3.5 h-3.5 fill-current" />
              Open in Studio
            </button>
          </div>
        )}

        {!isRecording && (
          <section className="bg-zinc-900/70 border border-zinc-800 rounded-xl p-4 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-xs font-medium text-zinc-200 shrink-0">
                <FolderOpen className="w-3.5 h-3.5 text-indigo-400" />
                Save Folder &amp; Recordings
              </span>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  onClick={handleChooseSaveDir}
                  className="flex items-center gap-1 px-2 py-0.5 rounded bg-zinc-950 hover:bg-zinc-900 border border-zinc-700 text-[11px] text-zinc-200 cursor-pointer"
                >
                  <FolderInput className="w-3 h-3 text-indigo-400" />
                  Change Folder
                </button>
                {customSaveDir.trim() !== "" && (
                  <button
                    onClick={handleResetSaveDir}
                    title={`Reset to default (${defaultSaveDir || "Videos\\FocusFrame"})`}
                    className="flex items-center gap-1 px-2 py-0.5 rounded bg-zinc-950 hover:bg-zinc-900 border border-zinc-700 text-[11px] text-amber-300 cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" />
                    Reset
                  </button>
                )}
                <button
                  onClick={() =>
                    invoke("open_recordings_folder", {
                      saveDir: customSaveDir.trim() || null,
                    }).catch(() => {})
                  }
                  className="text-[11px] text-indigo-400 hover:text-indigo-300 cursor-pointer"
                >
                  Open Folder
                </button>
              </div>
            </div>

            <div
              title={activeSaveDir}
              className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800/80 text-[11px]"
            >
              <span className="font-mono text-zinc-300 truncate">{activeSaveDir}</span>
              <span
                className={`px-1.5 py-0.5 rounded text-[10px] shrink-0 ${
                  customSaveDir.trim()
                    ? "bg-amber-500/15 text-amber-300"
                    : "bg-zinc-800 text-zinc-400"
                }`}
              >
                {customSaveDir.trim() ? "Custom" : "Default"}
              </span>
            </div>

            {recentRecordings.length === 0 ? (
              <p className="text-xs text-zinc-500">
                No recordings in this folder yet. Hit Start Recording to create your first clip.
              </p>
            ) : (
              <div className="max-h-32 overflow-y-auto space-y-1.5">
                {recentRecordings.slice(0, 8).map((rec) => (
                  <button
                    key={rec.videoPath}
                    onClick={() => {
                      if (rec.format === "gif") {
                        invoke("reveal_in_explorer", { path: rec.videoPath }).catch(() => {});
                      } else {
                        setStudioSession({
                          videoPath: rec.videoPath,
                          eventsPath: rec.eventsPath,
                        });
                      }
                    }}
                    className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-zinc-950 hover:bg-zinc-900 border border-zinc-800 text-xs text-left cursor-pointer"
                  >
                    <span className="truncate text-zinc-200">{rec.name}</span>
                    <span className="flex items-center gap-2 shrink-0 text-[11px]">
                      {rec.isExported ? (
                        <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300">
                          {rec.format === "gif" ? "GIF" : "Exported"}
                        </span>
                      ) : rec.eventsPath ? (
                        <span className="px-1.5 py-0.5 rounded bg-indigo-500/20 text-indigo-300">
                          Telemetry
                        </span>
                      ) : null}
                      <span className="text-zinc-500">
                        {(rec.sizeBytes / (1024 * 1024)).toFixed(1)} MB
                      </span>
                    </span>
                  </button>
                ))}
              </div>
            )}
          </section>
        )}
      </div>

      {/* Record Control Footer */}
      <footer className="pt-4">
        {!isRecording ? (
          <button
            disabled={probing || !hw}
            onClick={handleStart}
            className="w-full py-3 rounded-xl bg-red-600 hover:bg-red-500 disabled:opacity-40 text-white font-medium text-sm flex items-center justify-center gap-2 transition cursor-pointer"
          >
            <Circle className="w-4 h-4 fill-current" />
            Start Recording ({prettyShortcut(recordHotkey)})
          </button>
        ) : (
          <button
            disabled={isFinalizing}
            onClick={handleStop}
            className="w-full py-3 rounded-xl bg-zinc-100 hover:bg-white disabled:opacity-60 text-zinc-950 font-medium text-sm flex items-center justify-center gap-2 transition cursor-pointer"
          >
            <Square className="w-4 h-4 fill-current text-red-600" />
            {isFinalizing
              ? "Muxing audio & saving telemetry..."
              : `Stop Recording (${formatTime(elapsed)})${zoomMarkers > 0 ? ` • ${zoomMarkers} zoom markers` : ""}`}
          </button>
        )}
      </footer>
    </main>
  );
}

export default App;