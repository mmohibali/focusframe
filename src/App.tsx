import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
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
} from "lucide-react";
import "./App.css";

interface EncoderOption {
  id: string;
  label: string;
  isHardware: boolean;
}

interface CaptureOption {
  id: string;
  label: string;
}

interface HardwareProfile {
  recommendedEncoder: string;
  availableEncoders: EncoderOption[];
  recommendedCapture: string;
  availableCaptures: CaptureOption[];
}

interface AudioDeviceInfo {
  id: string;
  name: string;
  isDefault: boolean;
}

interface AudioAppInfo {
  pid: number;
  name: string;
  windowTitle: string;
}

interface AudioSourcesSnapshot {
  microphones: AudioDeviceInfo[];
  apps: AudioAppInfo[];
}

interface RecordingResult {
  outputPath: string;
  durationSecs: number;
  audioTracks: number;
}

function App() {
  const [hw, setHw] = useState<HardwareProfile | null>(null);
  const [probing, setProbing] = useState(true);
  const [selectedEncoder, setSelectedEncoder] = useState("");
  const [selectedCapture, setSelectedCapture] = useState("");

  const [audioSources, setAudioSources] = useState<AudioSourcesSnapshot>({
    microphones: [],
    apps: [],
  });
  const [desktopAudioMode, setDesktopAudioMode] = useState<"none" | "system" | "apps">("system");
  const [selectedAppPids, setSelectedAppPids] = useState<number[]>([]);
  const [appSearch, setAppSearch] = useState("");
  const [micEnabled, setMicEnabled] = useState(false);
  const [selectedMicId, setSelectedMicId] = useState("");

  const [mode, setMode] = useState<"creator" | "gameplay">("creator");
  const [fps, setFps] = useState<30 | 60>(60);
  const [quality, setQuality] = useState<"low" | "balanced" | "high">("balanced");

  const [isRecording, setIsRecording] = useState(false);
  const [isFinalizing, setIsFinalizing] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [lastResult, setLastResult] = useState<RecordingResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refreshAudioSources = () => {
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

    refreshAudioSources();
  }, []);

  useEffect(() => {
    if (!isRecording) return;
    const id = window.setInterval(() => setElapsed((prev) => prev + 1), 1000);
    return () => window.clearInterval(id);
  }, [isRecording]);

  const activeEncoder = hw?.availableEncoders.find((e) => e.id === selectedEncoder);

  const toggleAppPid = (pid: number) => {
    setSelectedAppPids((prev) =>
      prev.includes(pid) ? prev.filter((id) => id !== pid) : [...prev, pid]
    );
  };

  async function handleStart() {
    if (!hw || !selectedEncoder || !selectedCapture) return;
    if (desktopAudioMode === "apps" && selectedAppPids.length === 0) {
      setError("Select at least one running app, or switch Desktop Audio to Full System / Off.");
      return;
    }

    setError(null);
    setLastResult(null);
    try {
      await invoke<string>("start_recording", {
        config: {
          fps,
          quality,
          mode,
          encoder: selectedEncoder,
          captureMethod: selectedCapture,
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
    setIsFinalizing(true);
    try {
      const result = await invoke<RecordingResult>("stop_recording");
      setIsRecording(false);
      setLastResult(result);
    } catch (err) {
      setError(String(err));
      setIsRecording(false);
    } finally {
      setIsFinalizing(false);
    }
  }

  const formatTime = (secs: number) => {
    const m = String(Math.floor(secs / 60)).padStart(2, "0");
    const s = String(secs % 60).padStart(2, "0");
    return `${m}:${s}`;
  };

  return (
    <main className="min-h-screen bg-zinc-950 text-zinc-100 p-6 flex flex-col justify-between select-none">
      <div className="space-y-4">
        <header className="flex items-center justify-between border-b border-zinc-800 pb-4">
          <div>
            <h1 className="text-xl font-semibold tracking-tight">FocusFrame</h1>
            <p className="text-xs text-zinc-400">Lightweight GPU Screen Recorder</p>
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
              Low-overhead 60fps GPU capture straight to MP4
            </p>
          </button>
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
            <button
              disabled={isRecording}
              onClick={refreshAudioSources}
              className="flex items-center gap-1 text-[11px] text-zinc-400 hover:text-zinc-200 cursor-pointer"
            >
              <RefreshCw className="w-3 h-3" />
              Refresh
            </button>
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
              <div className="max-h-36 overflow-y-auto rounded-lg bg-zinc-950 border border-zinc-800 p-1.5 space-y-1">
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
              <p className="text-[11px] text-zinc-500">
                Windows isolates audio per app process (individual tabs inside the same browser share one audio process).
              </p>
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

        {error && (
          <div className="rounded-xl bg-red-500/10 border border-red-500/30 p-3 text-xs text-red-300">
            {error}
          </div>
        )}

        {lastResult && (
          <div className="rounded-xl bg-emerald-500/10 border border-emerald-500/30 p-3 text-xs text-emerald-300 flex items-start gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
            <div>
              <div className="font-medium">
                Saved ({lastResult.durationSecs.toFixed(1)}s • {lastResult.audioTracks} audio{" "}
                {lastResult.audioTracks === 1 ? "track" : "tracks"})
              </div>
              <div className="text-emerald-400/80 break-all mt-0.5">
                {lastResult.outputPath}
              </div>
            </div>
          </div>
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
            Start Recording
          </button>
        ) : (
          <button
            disabled={isFinalizing}
            onClick={handleStop}
            className="w-full py-3 rounded-xl bg-zinc-100 hover:bg-white disabled:opacity-60 text-zinc-950 font-medium text-sm flex items-center justify-center gap-2 transition cursor-pointer"
          >
            <Square className="w-4 h-4 fill-current text-red-600" />
            {isFinalizing ? "Muxing audio & finalizing..." : `Stop Recording (${formatTime(elapsed)})`}
          </button>
        )}
      </footer>
    </main>
  );
}

export default App;