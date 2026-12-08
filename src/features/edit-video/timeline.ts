// The edit as data: which stretches of the video are kept, in order. Plain functions with no
// Svelte in them, so they are quick to test (`npm run test:ui`).
//
// Everything is counted in whole frames, so a cut always falls between two frames and nothing
// drifts. There are two clocks:
// - source frames count from the start of the original video file;
// - timeline frames count from the start of the edited video, once cut-out parts are gone.
//
// The timeline is magnetic: clips always follow each other with no gaps, so removing a clip or
// a range closes the gap. Clips stay in the order of the video and never overlap, so dragging a
// clip's edge can only bring back what was cut out beside it.

export interface Clip {
  readonly id: number;
  /** Its first source frame. */
  readonly start: number;
  /** The source frame just after its last one. */
  readonly end: number;
}

/** A stretch of the video that plays without a jump: clips that follow on with nothing cut between them. */
export interface Run {
  /** Source frames, as in `Clip`. */
  readonly start: number;
  readonly end: number;
  /** Timeline frame where it starts. */
  readonly at: number;
}

export const clipLength = (c: Clip) => c.end - c.start;

/** Length of the timeline, in frames. */
export function totalLength(clips: readonly Clip[]): number {
  let total = 0;
  for (const c of clips) total += clipLength(c);
  return total;
}

/** The timeline frame where each clip starts, then where the last one ends (`clips.length + 1` numbers). */
export function edges(clips: readonly Clip[]): number[] {
  const out = [0];
  for (const c of clips) out.push(out[out.length - 1] + clipLength(c));
  return out;
}

/** Index of the clip showing timeline frame `f`. Frames at or past the end belong to the last clip; -1 when there are no clips. */
export function clipIndexAt(clips: readonly Clip[], f: number): number {
  let at = 0;
  for (let i = 0; i < clips.length; i++) {
    at += clipLength(clips[i]);
    if (f < at) return i;
  }
  return clips.length - 1;
}

/** The source frame shown at timeline frame `f`: the last frame for `f` at or past the end, null with no clips. */
export function sourceFrameAt(clips: readonly Clip[], f: number): number | null {
  const i = clipIndexAt(clips, Math.max(0, f));
  if (i < 0) return null;
  const c = clips[i];
  const offset = Math.max(0, f) - edges(clips)[i];
  return Math.min(c.start + offset, c.end - 1);
}

/** Splits the clip under timeline frame `f` in two there. Null when `f` is already a cut, or not inside a clip. */
export function splitAt(clips: readonly Clip[], f: number, newId: () => number): Clip[] | null {
  const e = edges(clips);
  if (f <= 0 || f >= e[e.length - 1]) return null;
  const i = clipIndexAt(clips, f);
  if (e[i] === f) return null;
  const c = clips[i];
  const cut = c.start + (f - e[i]);
  const out = clips.slice();
  out.splice(i, 1, { id: c.id, start: c.start, end: cut }, { id: newId(), start: cut, end: c.end });
  return out;
}

/** Removes timeline frames `from` up to (not including) `to`, closing the gap. */
export function removeRange(clips: readonly Clip[], from: number, to: number, newId: () => number): Clip[] {
  if (to < from) [from, to] = [to, from];
  if (from === to) return clips.slice();
  const out: Clip[] = [];
  let at = 0;
  for (const c of clips) {
    const a = at;
    const b = at + clipLength(c);
    at = b;
    if (b <= from || a >= to) {
      out.push(c);
      continue;
    }
    const keepLeft = a < from;
    if (keepLeft) out.push({ id: c.id, start: c.start, end: c.start + (from - a) });
    if (b > to) out.push({ id: keepLeft ? newId() : c.id, start: c.start + (to - a), end: c.end });
  }
  return out;
}

export function removeClips(clips: readonly Clip[], ids: readonly number[]): Clip[] {
  return clips.filter((c) => !ids.includes(c.id));
}

/**
 * Moves the start of clip `index` to source frame `start`. It can't go back past the end of the
 * clip before it (or the start of the video), and leaves the clip at least one frame long.
 */
export function trimStart(clips: readonly Clip[], index: number, start: number): Clip[] {
  const c = clips[index];
  if (!c) return clips.slice();
  const lo = index > 0 ? clips[index - 1].end : 0;
  const out = clips.slice();
  out[index] = { ...c, start: clamp(Math.round(start), lo, c.end - 1) };
  return out;
}

/**
 * Moves the end of clip `index` to source frame `end`. It can't go past the start of the next
 * clip (or the end of the video, `sourceLength` frames), and leaves the clip at least one frame long.
 */
export function trimEnd(clips: readonly Clip[], index: number, end: number, sourceLength: number): Clip[] {
  const c = clips[index];
  if (!c) return clips.slice();
  const hi = index < clips.length - 1 ? clips[index + 1].start : sourceLength;
  const out = clips.slice();
  out[index] = { ...c, end: clamp(Math.round(end), c.start + 1, hi) };
  return out;
}

/** Clips joined into the stretches that play without a jump. */
export function runs(clips: readonly Clip[]): Run[] {
  const out: Run[] = [];
  let at = 0;
  for (const c of clips) {
    const prev = out[out.length - 1];
    if (prev && prev.end === c.start) out[out.length - 1] = { ...prev, end: c.end };
    else out.push({ start: c.start, end: c.end, at });
    at += clipLength(c);
  }
  return out;
}

/** The run playing at timeline frame `f` (the last one at or past the end); -1 with no runs. */
export function runIndexAt(list: readonly Run[], f: number): number {
  for (let i = list.length - 1; i >= 0; i--) if (f >= list[i].at) return i;
  return list.length ? 0 : -1;
}

/** The target nearest to `value` if it is within `reach`, otherwise null. */
export function nearest(value: number, targets: readonly number[], reach: number): number | null {
  let best: number | null = null;
  for (const t of targets) {
    const d = Math.abs(t - value);
    if (d <= reach && (best === null || d < Math.abs(best - value))) best = t;
  }
  return best;
}

function clamp(v: number, lo: number, hi: number) {
  return Math.min(hi, Math.max(lo, v));
}
