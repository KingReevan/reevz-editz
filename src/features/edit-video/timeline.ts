// The edit as data: clips of the video placed on two tracks, the picture (video) and the sound
// (audio). Plain functions with no Svelte in them, so they are quick to test (`npm run test:ui`).
//
// Everything is counted in whole frames, so a cut always falls between two frames and nothing
// drifts. There are two clocks:
// - source frames count from the start of the original video file;
// - timeline frames count from the start of the edited video.
//
// A clip shows source frames `start` up to `end`, from timeline frame `at`. Clips on one track
// never overlap, but they can sit in any order, show the same part twice, and have gaps between
// them (black picture, silence). A video clip and its sound are linked: they share `link`, and are
// selected, moved, trimmed and split together until they are unlinked.
//
// Every function returns a new list, sorted video first and then by position (see `tidy`).

export type Track = 'video' | 'audio';
export const TRACKS: readonly Track[] = ['video', 'audio'];

export interface Clip {
  readonly id: number;
  readonly track: Track;
  /** Its first source frame. */
  readonly start: number;
  /** The source frame just after its last one. */
  readonly end: number;
  /** The timeline frame it starts at. */
  readonly at: number;
  /** Clips with the same link belong together (a video clip and its sound). */
  readonly link: number;
}

/** A stretch that plays without a jump: clips that follow on in the timeline and in the video. */
export interface Run {
  /** Source frames, as in `Clip`. */
  readonly start: number;
  readonly end: number;
  /** The timeline frame it starts at. */
  readonly at: number;
}

/** An empty stretch of one track, before a clip. */
export interface Gap {
  readonly track: Track;
  readonly from: number;
  readonly to: number;
}

export type Side = 'start' | 'end';
/** One end of a clip, as grabbed to trim it. */
export interface Edge {
  readonly id: number;
  readonly side: Side;
}

/** Hands out new clip ids and link numbers. */
export interface Ids {
  clip(): number;
  link(): number;
}

export const clipLength = (c: Clip) => c.end - c.start;
/** The timeline frame just after a clip's last one. */
export const clipEnd = (c: Clip) => c.at + clipLength(c);

/** Sorts clips in place: video first, then by where they start. */
export function tidy(clips: Clip[]): Clip[] {
  return clips.sort((a, b) => (a.track === b.track ? a.at - b.at : a.track === 'video' ? -1 : 1));
}

/** Length of the timeline, in frames: up to the end of its last clip. */
export function totalLength(clips: readonly Clip[]): number {
  let total = 0;
  for (const c of clips) total = Math.max(total, clipEnd(c));
  return total;
}

export function onTrack(clips: readonly Clip[], track: Track): Clip[] {
  return clips.filter((c) => c.track === track);
}

/** The clip on `track` showing timeline frame `f`, if any. */
export function clipAt(clips: readonly Clip[], track: Track, f: number): Clip | null {
  return clips.find((c) => c.track === track && c.at <= f && f < clipEnd(c)) ?? null;
}

/** The source frame on `track` at timeline frame `f`; null over a gap. */
export function sourceFrameAt(clips: readonly Clip[], f: number, track: Track = 'video'): number | null {
  const c = clipAt(clips, track, f);
  return c ? c.start + (f - c.at) : null;
}

/** Every timeline frame where a clip starts or ends, in order, and the start of the timeline. */
export function edges(clips: readonly Clip[]): number[] {
  const set = new Set<number>(clips.length ? [0] : []);
  for (const c of clips) set.add(c.at).add(clipEnd(c));
  return [...set].sort((a, b) => a - b);
}

/** `ids` and every clip linked to one of them. */
export function withLinks(clips: readonly Clip[], ids: readonly number[]): number[] {
  const links = new Set(clips.filter((c) => ids.includes(c.id)).map((c) => c.link));
  return clips.filter((c) => links.has(c.link)).map((c) => c.id);
}

/** The clip linked to `c` (its sound, or its picture). */
export function partner(clips: readonly Clip[], c: Clip): Clip | null {
  return clips.find((o) => o.link === c.link && o.id !== c.id) ?? null;
}

/**
 * How many frames `c` is out of step with the clip it's linked to: positive when it plays later
 * than it should. 0 when in step or not linked.
 */
export function syncOffset(clips: readonly Clip[], c: Clip): number {
  const p = partner(clips, c);
  return p ? c.at - c.start - (p.at - p.start) : 0;
}

/**
 * Cuts clips in two at timeline frame `f`: those in `ids`, or every clip there when `ids` is
 * null. A linked pair cut at the same place gives two linked pairs. Null when nothing was cut.
 */
export function splitAt(clips: readonly Clip[], f: number, ids: readonly number[] | null, make: Ids): Clip[] | null {
  const links = new Map<number, number>();
  let cut = false;
  const out: Clip[] = [];
  for (const c of clips) {
    if (c.at < f && f < clipEnd(c) && (!ids || ids.includes(c.id))) {
      const at = c.start + (f - c.at);
      out.push({ ...c, end: at }, { id: make.clip(), track: c.track, start: at, end: c.end, at: f, link: newLink(links, c.link, make) });
      cut = true;
    } else {
      out.push(c);
    }
  }
  return cut ? tidy(out) : null;
}

/** Removes clips `ids`, leaving gaps where they were. */
export function remove(clips: readonly Clip[], ids: readonly number[]): Clip[] {
  return clips.filter((c) => !ids.includes(c.id));
}

/** Removes clips `ids`, and what came after each on its track moves back to close the gap. */
export function rippleRemove(clips: readonly Clip[], ids: readonly number[]): Clip[] {
  const gone = clips.filter((c) => ids.includes(c.id));
  const out = remove(clips, ids).map((c) => {
    let shift = 0;
    for (const g of gone) if (g.track === c.track && clipEnd(g) <= c.at) shift += clipLength(g);
    return shift ? { ...c, at: c.at - shift } : c;
  });
  return tidy(out);
}

/**
 * Removes timeline frames `from` up to (not including) `to` from both tracks. With `ripple`,
 * everything after moves back to close the gap; otherwise the gap stays.
 */
export function removeRange(clips: readonly Clip[], from: number, to: number, ripple: boolean, make: Ids): Clip[] {
  if (to < from) [from, to] = [to, from];
  if (from === to) return clips.slice();
  let out = splitAt(clips, from, null, make) ?? clips.slice();
  out = splitAt(out, to, null, make) ?? out;
  out = out.filter((c) => !(c.at >= from && clipEnd(c) <= to));
  if (ripple) out = out.map((c) => (c.at >= to ? { ...c, at: c.at - (to - from) } : c));
  return tidy(out);
}

/** The gap on `track` at timeline frame `f`: empty, with a clip after it. Null over a clip or past the last. */
export function gapAt(clips: readonly Clip[], track: Track, f: number): Gap | null {
  let from = 0;
  for (const c of onTrack(clips, track)) {
    if (f < c.at) return { track, from, to: c.at };
    if (f < clipEnd(c)) return null;
    from = clipEnd(c);
  }
  return null;
}

/**
 * Closes a gap: what comes after it on its track moves back. The other track moves too when it's
 * empty there as well, so a video and its sound stay in step.
 */
export function closeGap(clips: readonly Clip[], gap: Gap): Clip[] {
  const len = gap.to - gap.from;
  const tracks = TRACKS.filter(
    (t) => t === gap.track || !clips.some((c) => c.track === t && c.at < gap.to && clipEnd(c) > gap.from),
  );
  return tidy(clips.map((c) => (tracks.includes(c.track) && c.at >= gap.to ? { ...c, at: c.at - len } : c)));
}

/**
 * Moves clip edges by `delta` frames, all by the same amount (a clip and its sound are trimmed
 * together), as far as every one of them can go. A clip can't reach before the start or past
 * the end of the video, and keeps at least one frame.
 * - Normal: a clip's edge moves into empty space or leaves a gap; nothing else moves, and it
 *   can't cover its neighbour.
 * - `ripple`: everything after the clip on its track moves with the change, so no gap opens or
 *   closes. Trimming a start this way keeps the clip where it is and changes its first frame.
 * Returns the clips and how far the edges really moved.
 */
export function trim(
  clips: readonly Clip[],
  grabbed: readonly Edge[],
  delta: number,
  ripple: boolean,
  sourceLength: number,
): { clips: Clip[]; delta: number } {
  let lo = -Infinity;
  let hi = Infinity;
  const sides = new Map<number, Side>();
  for (const edge of grabbed) {
    const c = clips.find((x) => x.id === edge.id);
    if (!c) continue;
    sides.set(c.id, edge.side);
    const track = onTrack(clips, c.track);
    const i = track.findIndex((x) => x.id === c.id);
    if (edge.side === 'start') {
      lo = Math.max(lo, -c.start);
      hi = Math.min(hi, clipLength(c) - 1);
      if (!ripple) lo = Math.max(lo, (i > 0 ? clipEnd(track[i - 1]) : 0) - c.at);
    } else {
      lo = Math.max(lo, 1 - clipLength(c));
      hi = Math.min(hi, sourceLength - c.end);
      if (!ripple && i < track.length - 1) hi = Math.min(hi, track[i + 1].at - clipEnd(c));
    }
  }
  const d = sides.size && lo <= hi ? clamp(Math.round(delta), lo, hi) : 0;
  if (d === 0) return { clips: clips.slice(), delta: 0 };

  // With ripple, what follows a trimmed clip on its track moves by its change in length.
  const shifts: { track: Track; after: number; by: number }[] = [];
  let out = clips.map((c) => {
    const side = sides.get(c.id);
    if (!side) return c;
    if (side === 'start') {
      if (!ripple) return { ...c, start: c.start + d, at: c.at + d };
      shifts.push({ track: c.track, after: clipEnd(c), by: -d });
      return { ...c, start: c.start + d };
    }
    if (ripple) shifts.push({ track: c.track, after: clipEnd(c), by: d });
    return { ...c, end: c.end + d };
  });
  if (shifts.length) {
    out = out.map((c) => {
      if (sides.has(c.id)) return c;
      let by = 0;
      for (const s of shifts) if (s.track === c.track && c.at >= s.after) by += s.by;
      return by ? { ...c, at: c.at + by } : c;
    });
  }
  return { clips: tidy(out), delta: d };
}

/**
 * Moves clips `ids` along their tracks by `delta` frames (not before the start). Where they land
 * they cover what was there, which is cut away, as in DaVinci Resolve; where they were is left
 * empty. Returns the clips and how far they really moved.
 */
export function moveOver(clips: readonly Clip[], ids: readonly number[], delta: number, make: Ids): { clips: Clip[]; delta: number } {
  const moving = clips.filter((c) => ids.includes(c.id));
  if (!moving.length) return { clips: clips.slice(), delta: 0 };
  const d = Math.max(Math.round(delta), -Math.min(...moving.map((c) => c.at)));
  if (d === 0) return { clips: clips.slice(), delta: 0 };
  const placed = moving.map((c) => ({ ...c, at: c.at + d }));
  let rest = remove(clips, ids);
  const links = new Map<number, number>();
  for (const p of placed) rest = cutOut(rest, p.track, p.at, clipEnd(p), links, make);
  return { clips: tidy([...rest, ...placed]), delta: d };
}

/** Empties timeline frames `from` up to `to` of one track, cutting clips that reach into it. */
function cutOut(clips: readonly Clip[], track: Track, from: number, to: number, links: Map<number, number>, make: Ids): Clip[] {
  const out: Clip[] = [];
  for (const c of clips) {
    if (c.track !== track || clipEnd(c) <= from || c.at >= to) {
      out.push(c);
      continue;
    }
    const keepsLeft = c.at < from;
    if (keepsLeft) out.push({ ...c, end: c.start + (from - c.at) });
    if (clipEnd(c) > to) {
      out.push({
        id: keepsLeft ? make.clip() : c.id,
        track,
        start: c.start + (to - c.at),
        end: c.end,
        at: to,
        link: keepsLeft ? newLink(links, c.link, make) : c.link,
      });
    }
  }
  return out;
}

/**
 * Puts `moving` clips (taken out of `rest` already, as by `rippleRemove`) in at timeline frame
 * `x`, keeping their spacing. What is at or after `x` on their tracks moves later to make room.
 */
export function insertAt(rest: readonly Clip[], moving: readonly Clip[], x: number, make: Ids): Clip[] {
  if (!moving.length) return rest.slice();
  const first = Math.min(...moving.map((c) => c.at));
  const length = Math.max(...moving.map(clipEnd)) - first;
  const tracks = new Set(moving.map((c) => c.track));
  const onTracks = rest.filter((c) => tracks.has(c.track)).map((c) => c.id);
  const opened = (splitAt(rest, x, onTracks, make) ?? rest.slice()).map((c) =>
    tracks.has(c.track) && c.at >= x ? { ...c, at: c.at + length } : c,
  );
  return tidy([...opened, ...moving.map((c) => ({ ...c, at: x + (c.at - first) }))]);
}

/** Where clips can be put in on `tracks` without cutting anything there: 0, and every clip's start and end. */
export function insertPoints(clips: readonly Clip[], tracks: readonly Track[]): number[] {
  return edges(clips.filter((c) => tracks.includes(c.track))).concat(0).filter((v, i, a) => a.indexOf(v) === i);
}

/**
 * Swaps clips `ids` with the clip before (-1) or after (1) them on the picture track (the sound
 * track if they have no picture): they change places, as in Resolve's swap. Null when there is
 * nothing on that side.
 */
export function swap(clips: readonly Clip[], ids: readonly number[], direction: -1 | 1, make: Ids): Clip[] | null {
  const moving = clips.filter((c) => ids.includes(c.id));
  if (!moving.length) return null;
  const main: Track = moving.some((c) => c.track === 'video') ? 'video' : 'audio';
  const block = moving.filter((c) => c.track === main);
  const first = Math.min(...block.map((c) => c.at));
  const last = Math.max(...block.map(clipEnd));
  const others = onTrack(clips, main).filter((c) => !ids.includes(c.id));
  const rest = rippleRemove(clips, ids);
  if (direction > 0) {
    const next = others.find((c) => c.at >= last);
    if (!next) return null;
    // With the block taken out, the next clip has moved back.
    const moved = rest.find((c) => c.id === next.id)!;
    return insertAt(rest, moving, clipEnd(moved), make);
  }
  const prev = others.findLast((c) => clipEnd(c) <= first);
  return prev ? insertAt(rest, moving, prev.at, make) : null;
}

/** Unlinks clips `ids`: each can then be selected, moved and trimmed on its own. */
export function unlink(clips: readonly Clip[], ids: readonly number[], make: Ids): Clip[] {
  return clips.map((c) => (ids.includes(c.id) && partner(clips, c) ? { ...c, link: make.link() } : c));
}

/** Links one video clip and one sound clip (from `ids`) so they go together again. Null for any other choice. */
export function link(clips: readonly Clip[], ids: readonly number[], make: Ids): Clip[] | null {
  const chosen = clips.filter((c) => ids.includes(c.id));
  if (chosen.length !== 2 || chosen[0].track === chosen[1].track) return null;
  const shared = make.link();
  return clips.map((c) => (ids.includes(c.id) ? { ...c, link: shared } : c));
}

/** A track's clips joined into the stretches that play without a jump. */
export function runs(clips: readonly Clip[], track: Track): Run[] {
  const out: Run[] = [];
  for (const c of onTrack(clips, track)) {
    const prev = out[out.length - 1];
    if (prev && prev.end === c.start && prev.at + (prev.end - prev.start) === c.at) {
      out[out.length - 1] = { ...prev, end: c.end };
    } else {
      out.push({ start: c.start, end: c.end, at: c.at });
    }
  }
  return out;
}

/** Index of the run playing at timeline frame `f`; -1 over a gap. */
export function runIndexAt(list: readonly Run[], f: number): number {
  return list.findIndex((r) => r.at <= f && f < r.at + (r.end - r.start));
}

/**
 * Timeline stretches `[from, to)` where the sound is the video's own sound at that moment: in step
 * with the picture, so it can play from the same place.
 */
export function inStep(clips: readonly Clip[]): [number, number][] {
  const video = onTrack(clips, 'video');
  const spans: [number, number][] = [];
  for (const a of onTrack(clips, 'audio')) {
    for (const v of video) {
      if (a.at - a.start !== v.at - v.start) continue;
      const from = Math.max(a.at, v.at);
      const to = Math.min(clipEnd(a), clipEnd(v));
      if (to > from) spans.push([from, to]);
    }
  }
  spans.sort((x, y) => x[0] - y[0]);
  const out: [number, number][] = [];
  for (const s of spans) {
    const prev = out[out.length - 1];
    if (prev && s[0] <= prev[1]) prev[1] = Math.max(prev[1], s[1]);
    else out.push([s[0], s[1]]);
  }
  return out;
}

/** The sound that is not in step with the picture (see `inStep`), as runs: it has to play on its own. */
export function looseSound(clips: readonly Clip[]): Run[] {
  const steps = inStep(clips);
  const out: Run[] = [];
  for (const a of onTrack(clips, 'audio')) {
    let from = a.at;
    const end = clipEnd(a);
    for (const [s0, s1] of steps) {
      if (s1 <= from || s0 >= end) continue;
      if (s0 > from) out.push(piece(a, from, s0));
      from = Math.max(from, s1);
    }
    if (from < end) out.push(piece(a, from, end));
  }
  return runs(
    out.map((r, i) => ({ id: i, track: 'audio' as const, start: r.start, end: r.end, at: r.at, link: 0 })),
    'audio',
  );
}

function piece(c: Clip, from: number, to: number): Run {
  return { start: c.start + (from - c.at), end: c.start + (to - c.at), at: from };
}

/** How many source frames appear somewhere in the edit, on either track. */
export function framesUsed(clips: readonly Clip[]): number {
  const spans = clips.map((c) => [c.start, c.end]).sort((a, b) => a[0] - b[0]);
  let used = 0;
  let reach = -Infinity;
  for (const [a, b] of spans) {
    if (b <= reach) continue;
    used += b - Math.max(a, reach);
    reach = b;
  }
  return used;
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

/** The same new link for every clip that had `old`, so pieces of a linked pair stay paired. */
function newLink(links: Map<number, number>, old: number, make: Ids): number {
  let next = links.get(old);
  if (next === undefined) {
    next = make.link();
    links.set(old, next);
  }
  return next;
}

function clamp(v: number, lo: number, hi: number) {
  return Math.min(hi, Math.max(lo, v));
}
