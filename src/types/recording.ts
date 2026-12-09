export interface EncoderOption {
  id: string;
  label: string;
  isHardware: boolean;
}

export interface CaptureOption {
  id: string;
  label: string;
}

export interface HardwareProfile {
  recommendedEncoder: string;
  availableEncoders: EncoderOption[];
  recommendedCapture: string;
  availableCaptures: CaptureOption[];
}

export interface AudioDeviceInfo {
  id: string;
  name: string;
  isDefault: boolean;
}

export interface AudioAppInfo {
  pid: number;
  name: string;
  windowTitle: string;
}

export interface AudioSourcesSnapshot {
  microphones: AudioDeviceInfo[];
  apps: AudioAppInfo[];
}

export interface MonitorInfo {
  index: number;
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  isPrimary: boolean;
}

export interface WindowTargetInfo {
  hwnd: number;
  title: string;
  processName: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CaptureTargetsSnapshot {
  monitors: MonitorInfo[];
  windows: WindowTargetInfo[];
}

export interface RecordingResult {
  outputPath: string;
  eventsPath: string | null;
  eventCount: number;
  durationSecs: number;
  audioTracks: number;
}

export interface RecordingEntry {
  name: string;
  videoPath: string;
  eventsPath: string | null;
  sizeBytes: number;
  modifiedMs: number;
  isExported: boolean;
  format: "mp4" | "gif" | string;
}

export interface ExportResult {
  outputPath: string;
  sizeBytes: number;
  overwroteOriginal: boolean;
}