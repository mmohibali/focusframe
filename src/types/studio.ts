export type CanvasAspectRatio = "auto" | "16:9" | "9:16" | "1:1";

export interface BackgroundPreset {
  id: string;
  label: string;
  kind: "none" | "solid" | "gradient";
  colors: string[];
  angleDeg?: number;
}

export interface StudioStyleConfig {
  /** Output canvas aspect ratio ("auto" matches raw recording dimensions) */
  aspectRatio: CanvasAspectRatio;
  backgroundId: string;
  /** Padding around the video frame as a percentage of canvas size (0..35) */
  paddingPct: number;
  /** Horizontal placement inside free canvas space: 0 = left, 0.5 = center, 1 = right */
  frameAlignX: number;
  /** Vertical placement inside free canvas space: 0 = top, 0.5 = center, 1 = bottom */
  frameAlignY: number;
  /** Rounded corner radius in pixels (0..32) */
  borderRadiusPx: number;
  /** Drop shadow intensity (0..1) */
  shadowIntensity: number;
  /** Render a spring-smoothed vector cursor from events.json */
  showCustomCursor: boolean;
  /** Cursor scale multiplier (0.8..2.0) */
  cursorScale: number;
  /** Render expanding click-ripple rings on clickDown events */
  showClickRipples: boolean;
  /** Hex accent color for click ripples */
  rippleColor: string;
}

export const BACKGROUND_PRESETS: BackgroundPreset[] = [
  { id: "none", label: "Dark", kind: "none", colors: ["#09090b"] },
  {
    id: "indigo",
    label: "Midnight",
    kind: "gradient",
    colors: ["#1e1b4b", "#312e81", "#4f46e5"],
    angleDeg: 135,
  },
  {
    id: "sunset",
    label: "Sunset",
    kind: "gradient",
    colors: ["#7c2d12", "#be185d", "#f97316"],
    angleDeg: 135,
  },
  {
    id: "emerald",
    label: "Emerald",
    kind: "gradient",
    colors: ["#022c22", "#065f46", "#10b981"],
    angleDeg: 135,
  },
  {
    id: "ocean",
    label: "Ocean",
    kind: "gradient",
    colors: ["#0f172a", "#1e3a8a", "#06b6d4"],
    angleDeg: 135,
  },
  {
    id: "rose",
    label: "Rose",
    kind: "gradient",
    colors: ["#4c0519", "#9d174d", "#f43f5e"],
    angleDeg: 135,
  },
  { id: "obsidian", label: "Obsidian", kind: "solid", colors: ["#18181b"] },
  { id: "light", label: "Snow", kind: "solid", colors: ["#f4f4f5"] },
];

export const RIPPLE_SWATCHES = [
  "#818cf8", // Indigo
  "#34d399", // Emerald
  "#fb7185", // Rose
  "#fbbf24", // Amber
  "#38bdf8", // Sky
  "#ffffff", // White
];

export const DEFAULT_STUDIO_STYLE: StudioStyleConfig = {
  aspectRatio: "auto",
  backgroundId: "indigo",
  paddingPct: 7,
  frameAlignX: 0.5,
  frameAlignY: 0.5,
  borderRadiusPx: 14,
  shadowIntensity: 0.65,
  showCustomCursor: false,
  cursorScale: 1.0,
  showClickRipples: true,
  rippleColor: "#818cf8",
};