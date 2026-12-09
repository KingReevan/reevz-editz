// The rules of a counter: marks, what number shows when, and where the counter sits. Pure (no
// Svelte, no DOM), so it's easy to test. Drawing is in badge.ts.
//
// Times are seconds into the video. A mark is the time of the frame the count goes up on; Rust
// shows each number from half a frame before its mark (see src-tauri/src/features/
// counter_overlay/plan.rs), so `countAt` uses the same half-frame rule and the preview matches
// the export frame for frame.

export type BadgeStyle = 'dark' | 'light' | 'plain';

export interface CounterLook {
  /** Words after the number, such as "juggles". Empty shows the number alone. */
  label: string;
  /** The number shown before the first mark. */
  startAt: number;
  /** How tall the number is, as a percentage of the video's shorter side. */
  size: number;
  style: BadgeStyle;
  /** Where the counter sits across and down: 0 is against the left (top) edge, 1 the right (bottom). */
  x: number;
  y: number;
}

export const DEFAULT_LOOK: CounterLook = { label: '', startAt: 0, size: 7, style: 'dark', x: 0.96, y: 0.04 };

export const MIN_SIZE = 2;
export const MAX_SIZE = 30;
export const MAX_START = 99_999;
export const MAX_LABEL = 40;

/** A look read from storage or typed in, with anything missing or out of range fixed. */
export function cleanLook(v: Partial<CounterLook> | null | undefined): CounterLook {
  const num = (x: unknown, fallback: number, lo: number, hi: number) =>
    typeof x === 'number' && Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : fallback;
  const d = DEFAULT_LOOK;
  return {
    label: typeof v?.label === 'string' ? v.label.slice(0, MAX_LABEL) : d.label,
    startAt: Math.round(num(v?.startAt, d.startAt, 0, MAX_START)),
    size: num(v?.size, d.size, MIN_SIZE, MAX_SIZE),
    style: v?.style === 'light' || v?.style === 'plain' ? v.style : 'dark',
    x: num(v?.x, d.x, 0, 1),
    y: num(v?.y, d.y, 0, 1),
  };
}

// Marks

/** How many marks have shown by the frame at `t`. `frame` is one frame's length in seconds. */
export function countAt(marks: readonly number[], t: number, frame: number): number {
  // The first mark more than half a frame after t; every mark before it counts.
  const limit = t + frame / 2;
  let lo = 0;
  let hi = marks.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (marks[mid] <= limit) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** The marks with one more at `t`, in order; null if one is already on that frame. */
export function addMark(marks: readonly number[], t: number, frame: number): number[] | null {
  if (!Number.isFinite(t) || t < 0) return null;
  if (marks.some((m) => Math.abs(m - t) < frame / 2)) return null;
  const i = countAt(marks, t, 0);
  return [...marks.slice(0, i), t, ...marks.slice(i)];
}

/** The index of the last mark on or before the frame at `t`, or -1. */
export function lastMarkBy(marks: readonly number[], t: number, frame: number): number {
  return countAt(marks, t, frame) - 1;
}

/** The first mark after the frame at `t` (`dir` 1) or the last before it (-1), if any. */
export function markBeside(marks: readonly number[], t: number, frame: number, dir: 1 | -1): number | null {
  if (dir > 0) return marks.find((m) => m > t + frame / 2) ?? null;
  return marks.findLast((m) => m < t - frame / 2) ?? null;
}

/** The time of the frame showing at `t`, on a steady `fps`. */
export function frameStart(t: number, fps: number): number {
  return Math.floor(t * fps + 1e-6) / fps;
}

/**
 * Marks kept from an earlier session, with anything that isn't a time in the video dropped, in
 * order and at most one a frame.
 */
export function cleanMarks(v: unknown, duration: number, frame: number): number[] {
  if (!Array.isArray(v)) return [];
  let marks: number[] = [];
  const times = v.filter((t): t is number => typeof t === 'number' && Number.isFinite(t) && t >= 0 && t <= duration);
  for (const t of times.sort((a, b) => a - b)) marks = addMark(marks, t, frame) ?? marks;
  return marks;
}

// Where it goes

/** How big each part of a counter is, from the sizes of its text measured at `font` pixels. */
export interface BadgeParts {
  /** Height of the number, in video pixels. */
  font: number;
  /** Width of the number's digits. */
  numberWidth: number;
  /** Width of the label, 0 for none. */
  labelWidth: number;
}

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** The number's height in pixels, for a video `width` × `height`. */
export function fontSize(look: Pick<CounterLook, 'size'>, width: number, height: number): number {
  return Math.max(6, (look.size / 100) * Math.min(width, height));
}

/** The label's height, as a share of the number's. */
export const LABEL_SCALE = 0.48;

/** The counter's size, padding and space between number and label, in video pixels. */
export function badgeSize(style: BadgeStyle, parts: BadgeParts) {
  const { font, numberWidth, labelWidth } = parts;
  const pill = style !== 'plain';
  const padX = pill ? font * 0.42 : 0;
  const gap = labelWidth > 0 ? font * 0.26 : 0;
  return {
    width: padX * 2 + numberWidth + gap + labelWidth,
    height: font * (pill ? 1.32 : 1.12),
    padX,
    gap,
  };
}

/** How far a counter's shadow reaches past its box, in video pixels. */
export function bleed(style: BadgeStyle, font: number): number {
  return Math.ceil(font * (style === 'plain' ? 0.16 : 0.02)) + 1;
}

/**
 * Where a counter `width` × `height` sits in a video `videoW` × `videoH`. x and y place it in the
 * space left around it, so it never leaves the picture and grows away from the edge it's near.
 */
export function place(look: Pick<CounterLook, 'x' | 'y'>, width: number, height: number, videoW: number, videoH: number): Box {
  return { left: look.x * (videoW - width), top: look.y * (videoH - height), width, height };
}

/** The x and y that put a counter's top left at `left`, `top`: the reverse of `place`. */
export function positionFor(left: number, top: number, width: number, height: number, videoW: number, videoH: number) {
  const spare = (room: number, at: number) => (room > 0 ? Math.min(1, Math.max(0, at / room)) : 0.5);
  return { x: spare(videoW - width, left), y: spare(videoH - height, top) };
}

/** Space kept between a counter in a corner and the edges, in video pixels. */
export function edgeMargin(videoW: number, videoH: number): number {
  return Math.round(0.045 * Math.min(videoW, videoH));
}

export type Spot = 'start' | 'middle' | 'end';

/** x (or y) for a counter against one edge, in the middle, or against the other edge. */
export function spot(where: Spot, size: number, videoSize: number, margin: number): number {
  const room = videoSize - size;
  if (where === 'middle' || room <= 0) return 0.5;
  const m = Math.min(1, margin / room);
  return where === 'start' ? m : 1 - m;
}

/**
 * The area every number's picture covers, so all of them can be drawn at one size, at one
 * place: whole pixels, with room for the shadow.
 */
export function unionBox(boxes: readonly Box[], pad: number): Box {
  const left = Math.floor(Math.min(...boxes.map((b) => b.left)) - pad);
  const top = Math.floor(Math.min(...boxes.map((b) => b.top)) - pad);
  const right = Math.ceil(Math.max(...boxes.map((b) => b.left + b.width)) + pad);
  const bottom = Math.ceil(Math.max(...boxes.map((b) => b.top + b.height)) + pad);
  return { left, top, width: right - left, height: bottom - top };
}
