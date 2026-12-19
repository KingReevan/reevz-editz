// What the timeline shows as it zooms, from a whole long video down to single frames: the
// ruler's ticks, the sound's loudness at every level of detail, and which exact frames
// ("close-ups") the pictures on a video clip need. Plain functions, quick to test
// (`npm run test:ui`).
//
// The filmstrip read when a video is imported has a picture every few seconds at most (every
// 5 s for 20 minutes of video), and the waveform of a whole file only so many values, so
// zoomed in they would just stretch. Close up, the timeline asks instead for the exact frames
// in view, a strip of `PER_STRIP` at a time, and draws the sound from its loudness every 2 ms.

/** Pictures in one strip of close-ups. */
export const PER_STRIP = 16;
/** Height of a close-up picture, in pixels: a video track's height on a sharp screen. */
export const CLOSEUP_HEIGHT = 72;
/** Most pixels decoded for one strip: what sixteen frames apart take in a 1080p video. */
const DECODE_BUDGET = PER_STRIP * 16 * 1920 * 1080;
/** Closest small ticks on the ruler, in pixels. */
const MIN_TICK = 12;

/**
 * The ruler's labelled ticks, far enough apart to read (single frames up to hours), and the small
 * ticks between them (none closer than a frame), in seconds, at `pixelsPerSecond`.
 */
export function rulerSteps(pixelsPerSecond: number, fps: number): { major: number; minor: number | null } {
  const steps = [1, 2, 5, 10].map((n) => n / fps).concat([0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600]);
  const major = steps.find((st) => st * pixelsPerSecond >= 84) ?? 7200;
  const frames = major * fps;
  if (major < 1 && Math.abs(frames - Math.round(frames)) < 1e-6) {
    // Whole frames: small ticks on frames that divide it evenly.
    const n = Math.round(frames);
    const framePx = pixelsPerSecond / fps;
    for (let m = 1; m < n; m++) if (n % m === 0 && m * framePx >= MIN_TICK) return { major, minor: m / fps };
    return { major, minor: null };
  }
  return { major, minor: major * pixelsPerSecond >= 50 ? major / 5 : major / 2 };
}

/** A file's loudness at every level of detail, for drawing its waveform at any zoom. */
export interface Sound {
  /** Seconds. */
  readonly duration: number;
  /** Values per second in `levels[0]`. */
  readonly perSecond: number;
  /** `levels[0]` is the finest, 0–255; each next level has half as many values, the louder of each pair. */
  readonly levels: readonly Uint8Array[];
}

/** Builds the levels of detail of a file's loudness, as read from it (`audioLoudness`). */
export function soundOf(loudness: { duration: number; perSecond: number; values: Uint8Array }): Sound {
  const levels = [loudness.values];
  for (let a = loudness.values; a.length > 64; ) {
    const b = new Uint8Array(Math.ceil(a.length / 2));
    for (let i = 0; i < b.length; i++) b[i] = Math.max(a[2 * i], a[2 * i + 1] ?? 0);
    levels.push(b);
    a = b;
  }
  return { duration: loudness.duration, perSecond: loudness.perSecond, levels };
}

/**
 * How loud the sound is from second `t0` to `t1`, 0–1: the loudest there, from the level with two
 * to four values in that stretch (so a loud moment reaches at most half a stretch past its own).
 * A stretch shorter than one value (zoomed in very close) takes its middle, between the two
 * nearest values, so the waveform stays smooth.
 */
export function loudnessIn(sound: Sound, t0: number, t1: number): number {
  const span = (t1 - t0) * sound.perSecond;
  if (span < 1) {
    const v = sound.levels[0];
    const p = ((t0 + t1) / 2) * sound.perSecond - 0.5;
    const i = Math.floor(p);
    const at = (k: number) => (k >= 0 && k < v.length ? v[k] : 0);
    return (at(i) + (at(i + 1) - at(i)) * (p - i)) / 255;
  }
  const level = Math.min(sound.levels.length - 1, Math.max(0, Math.floor(Math.log2(span)) - 1));
  const v = sound.levels[level];
  const rate = sound.perSecond / 2 ** level;
  const i0 = Math.floor(t0 * rate);
  const i1 = Math.max(i0 + 1, Math.ceil(t1 * rate));
  let peak = 0;
  for (let i = Math.max(0, i0); i < Math.min(v.length, i1); i++) peak = Math.max(peak, v[i]);
  return peak / 255;
}

/**
 * Frames between close-ups for pictures drawn `tileFrames` frames apart: the most, as a power of
 * two, that still gives each picture a frame of its own. Null when close-ups aren't worth it: the
 * filmstrip (a picture every `filmstripFrames`) is nearly as close, or the video (`width` ×
 * `height`) is so big that a strip that far apart would take too long to decode.
 */
export function closeupStep(tileFrames: number, filmstripFrames: number, width: number, height: number): number | null {
  const step = 2 ** Math.max(0, Math.floor(Math.log2(Math.max(1, tileFrames)) + 1e-9));
  if (step * 2 > filmstripFrames) return null;
  if (PER_STRIP * step * Math.max(1, width * height) > DECODE_BUDGET) return null;
  return step;
}

/** The strip of close-ups (`step` frames apart) holding source frame `frame`: which strip, its first frame, and which picture. */
export function closeupSpot(frame: number, step: number): { strip: number; first: number; cell: number } {
  const index = Math.floor(frame / step);
  const strip = Math.floor(index / PER_STRIP);
  return { strip, first: strip * PER_STRIP * step, cell: index - strip * PER_STRIP };
}

/** Widest a browser can scroll; a timeline wider than this gets a scrollbar for a scaled-down width. */
export const SCROLL_LIMIT = 8_000_000;

/**
 * The width a scrollbar `barWidth` wide scrolls over, and how many pixels of timeline each of its
 * pixels moves, for a view that scrolls `maxScroll` pixels: at its end is the timeline's end.
 */
export function scrollbarScale(maxScroll: number, barWidth: number): { width: number; ratio: number } {
  if (maxScroll + barWidth <= SCROLL_LIMIT) return { width: maxScroll + barWidth, ratio: 1 };
  return { width: SCROLL_LIMIT, ratio: maxScroll / Math.max(1, SCROLL_LIMIT - barWidth) };
}
