import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Cpu, Film, Gamepad2, Monitor, Square, Circle, CheckCircle2 } from "lucide-react";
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

interface RecordingResult {
  outputPath: string;
  durationSecs: number;
}

function App() {
  const [hw, setHw] = useState<HardwareProfile | null>(null);
  const [probing, setProbing] = useState(true);
  const [selectedEncoder, setSelectedEncoder] = useState("");
  const [selectedCapture, setSelectedCapture] = useState("");

  const [mode, setMode] = useState<"creator" | "gameplay">("creator");
  const [fps, setFps] = useState<30 | 60>(60);
  const [quality, setQuality] = useState<"low" | "balanced" | "high">("balanced");

  const [isRecording, setIsRecording] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [lastResult, setLastResult] = useState<RecordingResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    invoke<HardwareProfile>("probe_hardware")
      .then((profile) => {
        setHw(profile);
        setSelectedEncoder(profile.recommendedEncoder);
        setSelectedCapture(profile.recommendedCapture);
      })
      .catch((err) => setError(String(err)))
      .finally(() => setProbing(false));
  }, []);

  useEffect(() => {
    if (!isRecording) return;
    const id = window.setInterval(() => setElapsed((prev) => prev + 1), 1000);
    return () => window.clearInterval(id);
  }, [isRecording]);

  const activeEncoder = hw?.availableEncoders.find((e) => e.id === selectedEncoder);

  async function handleStart() {
    if (!hw || !selectedEncoder || !selectedCapture) return;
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
        },
      });
      setElapsed(0);
      setIsRecording(true);
    } catch (err) {
      setError(String(err));
    }
  }

  async function handleStop() {
    try {
      const result = await invoke<RecordingResult>("stop_recording");
      setIsRecording(false);
      setLastResult(result);
    } catch (err) {
      setError(String(err));
      setIsRecording(false);
    }
  }

  const formatTime = (secs: number) => {
    const m = String(Math.floor(secs / 60)).padStart(2, "0");
    const s = String(secs % 60).padStart(2, "0");
    return `${m}:${s}`;
  };

  return (
    <main className="min-h-screen bg-zinc-950 text-zinc-100 p-6 flex flex-col justify-between select-none">
      <div className="space-y-5">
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
            className={`p-3.5 rounded-xl border text-left transition ${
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
            className={`p-3.5 rounded-xl border text-left transition ${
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

        {/* Capture Settings */}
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
                Saved ({lastResult.durationSecs.toFixed(1)}s)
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
            onClick={handleStop}
            className="w-full py-3 rounded-xl bg-zinc-100 hover:bg-white text-zinc-950 font-medium text-sm flex items-center justify-center gap-2 transition cursor-pointer"
          >
            <Square className="w-4 h-4 fill-current text-red-600" />
            Stop Recording ({formatTime(elapsed)})
          </button>
        )}
      </footer>
    </main>
  );
}

export default App;