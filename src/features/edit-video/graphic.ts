// Graphics: pictures the edit draws itself rather than reads from a file. A graphic is an SVG
// drawing (shapes, icons, text, badges) that sits on a video track like a picture. It can carry
// a live part: `{timer}` in its text shows a timer, which counts up or down as the clip plays.
//
// A graphic clip keeps its drawing itself (`Clip.graphic`), so changing one is a change to the
// edit that undo takes back, as moving it is. Its source frames are the timer's clock: frame 0 is
// where the timer starts, so a split clip carries on counting, and trimming a clip's start
// changes the number it starts on, as trimming a video changes its first frame.
//
// Plain functions, no Svelte and no DOM, so they are quick to test (graphic.test.ts). Drawing
// and checking the SVG is in graphicDraw.ts.
import type { Look } from './timeline.ts';

/** Where the timer's text goes in a graphic's SVG. */
export const TIMER_FIELD = '{timer}';

export type TimerMode = 'up' | 'down';

/** How a timer is written: 42 · 0:42 · 00:42 · 0:00:42 · 0:42.5 · 0:42.50. */
export const TIMER_FORMATS = ['s', 'm:ss', 'mm:ss', 'h:mm:ss', 'm:ss.d', 'm:ss.cc'] as const;
export type TimerFormat = (typeof TIMER_FORMATS)[number];

export interface Timer {
  /** Up from `from`, or down from it to 0 (where it stays). */
  readonly mode: TimerMode;
  /** Seconds shown at the timer's start. */
  readonly from: number;
  readonly format: TimerFormat;
}

export interface Graphic {
  readonly name: string;
  /** The drawing: a checked SVG document (see graphicDraw.ts `cleanSvg`), sized by its viewBox. */
  readonly svg: string;
  /** Its shape: the viewBox's width and height. */
  readonly width: number;
  readonly height: number;
  readonly timer?: Timer;
}

/** The longest timer start: 99 hours. */
export const MAX_TIMER = 99 * 3600 + 59 * 60 + 59;

/** Parts of a second each format shows: 1, 10 or 100. */
function steps(format: TimerFormat): number {
  return format === 'm:ss.d' ? 10 : format === 'm:ss.cc' ? 100 : 1;
}

/**
 * The time a timer shows `elapsed` seconds after it starts, in its format's steps: counting up
 * it shows the last step reached, counting down the next one to come, so a countdown from 10
 * shows 10 for its first second and reaches 0 exactly at its end.
 */
export function timerValue(t: Timer, elapsed: number): number {
  const n = steps(t.format);
  const e = Math.max(0, elapsed);
  // A hair of slack, so a frame landing exactly on a step (to rounding) counts as there.
  const eps = 1e-7;
  if (t.mode === 'up') return Math.floor((t.from + e) * n + eps) / n;
  return Math.max(0, Math.ceil((t.from - e) * n - eps) / n);
}

/** A timer's text `elapsed` seconds after it starts. */
export function timerText(t: Timer, elapsed: number): string {
  const n = steps(t.format);
  const total = Math.round(timerValue(t, elapsed) * n);
  const whole = Math.floor(total / n);
  const part = total % n;
  const h = Math.floor(whole / 3600);
  const m = Math.floor(whole / 60);
  const s = whole % 60;
  const two = (x: number) => String(x).padStart(2, '0');
  switch (t.format) {
    case 's':
      return String(whole);
    case 'm:ss':
      return `${m}:${two(s)}`;
    case 'mm:ss':
      return `${two(m)}:${two(s)}`;
    case 'h:mm:ss':
      return `${h}:${two(m % 60)}:${two(s)}`;
    case 'm:ss.d':
      return `${m}:${two(s)}.${part}`;
    case 'm:ss.cc':
      return `${m}:${two(s)}.${two(part)}`;
  }
}

/** What a graphic's live part says at its source frame `frame`; null when it has none. */
export function textAt(g: Graphic, frame: number, fps: number): string | null {
  return g.timer ? timerText(g.timer, frame / fps) : null;
}

/** The SVG with its live part filled in. */
export function filled(svg: string, text: string | null): string {
  return text === null ? svg : svg.split(TIMER_FIELD).join(escapeXml(text));
}

export function escapeXml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]!);
}

/** A stretch of source frames that shows one text. */
export interface Showing {
  text: string | null;
  /** Source frames. */
  from: number;
  to: number;
}

/** What a graphic shows over source frames `from` up to `to`: one stretch for each change. */
export function showings(g: Graphic, from: number, to: number, fps: number): Showing[] {
  const out: Showing[] = [];
  for (let f = from; f < to; f++) {
    const text = textAt(g, f, fps);
    const last = out[out.length - 1];
    if (last && last.text === text) last.to = f + 1;
    else out.push({ text, from: f, to: f + 1 });
    // Without a timer, nothing changes.
    if (!g.timer) {
      out[0].to = to;
      break;
    }
  }
  return out;
}

/** A timer's start as "1:30" or "45", for showing and typing. */
export function clockText(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const two = (x: number) => String(x).padStart(2, '0');
  return h ? `${h}:${two(m)}:${two(s % 60)}` : `${m}:${two(s % 60)}`;
}

/** Seconds from "1:30", "01:02:03" or "90"; null when it isn't a time. */
export function parseClock(text: string): number | null {
  const parts = text.trim().split(':');
  if (!parts.length || parts.length > 3 || parts.some((p) => !/^\d+(\.\d+)?$/.test(p.trim()))) return null;
  const value = parts.reduce((acc, p) => acc * 60 + Number(p), 0);
  return Number.isFinite(value) && value <= MAX_TIMER ? value : null;
}

// Fades

/**
 * How much of a clip shows at frame `k` of it (0 is its first), from its fades: in over its
 * first `fadeIn` frames and out over its last `fadeOut`, as FFmpeg's fade filter does (see
 * src-tauri/src/features/edit_video/plan.rs), so the preview matches the export.
 */
export function fadeFactor(length: number, fadeIn: number, fadeOut: number, k: number): number {
  let v = 1;
  if (fadeIn > 0) v *= Math.min(1, Math.max(0, k / fadeIn));
  if (fadeOut > 0) v *= Math.min(1, Math.max(0, (length - k) / fadeOut));
  return v;
}

// Placing

export type Spot = 'top-left' | 'top' | 'top-right' | 'left' | 'center' | 'right' | 'bottom-left' | 'bottom' | 'bottom-right';
export const SPOTS: readonly Spot[] = ['top-left', 'top', 'top-right', 'left', 'center', 'right', 'bottom-left', 'bottom', 'bottom-right'];

export interface Placing {
  spot: Spot;
  /** Its width as a share of the frame's width, and/or its height as a share of the frame's height. */
  width?: number;
  height?: number;
  /** Space from the frame's edges, as a share of the frame's height (the same in pixels on every side). */
  margin?: number;
}

/**
 * Where a picture of `w`×`h` sits in a `W`×`H` frame for `p`, as a look: fitted in the frame
 * (as every picture is), scaled to the size asked for, and moved into its spot.
 */
export function placeAt(W: number, H: number, w: number, h: number, p: Placing): Pick<Look, 'x' | 'y' | 'scale'> {
  const fit = Math.min(W / w, H / h);
  let size = Infinity;
  if (p.width) size = Math.min(size, (p.width * W) / w);
  if (p.height) size = Math.min(size, (p.height * H) / h);
  if (!Number.isFinite(size)) size = fit;
  const scale = size / fit;
  // Its size on screen, and the margin, as shares of the frame.
  const [sw, sh] = [(w * size) / W, (h * size) / H];
  const margin = (p.margin ?? 0.04) * H;
  const [mx, my] = [margin / W, margin / H];
  const col = p.spot.endsWith('left') ? -1 : p.spot.endsWith('right') ? 1 : 0;
  const row = p.spot.startsWith('top') ? -1 : p.spot.startsWith('bottom') ? 1 : 0;
  const round = (v: number) => Math.round(v * 10000) / 10000;
  return {
    x: round(col * ((1 - sw) / 2 - mx)),
    y: round(row * ((1 - sh) / 2 - my)),
    scale: round(scale),
  };
}
