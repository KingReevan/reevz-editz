// The edit as data: clips of videos, pictures and songs placed on tracks. Plain functions with no
// Svelte in them, so they are quick to test (`npm run test:ui`).
//
// Tracks are layers, as in any video editor:
// - video tracks V1, V2, V3… hold pictures (videos and still images). Each one is drawn over the
//   ones below it, so a clip on V2 covers V1 wherever it is, and can be made smaller, moved or
//   faded (its `look`) to show what's under it: an overlay;
// - sound tracks A1, A2… are all heard together.
//
// Everything is counted in whole frames at the edit's frame rate, so a cut always falls between
// two frames and nothing drifts. There are two clocks:
// - source frames count from the start of a clip's file (a picture has no time of its own, so
//   its frames just measure how long it shows);
// - timeline frames count from the start of the edited video.
//
// A clip shows source frames `start` up to `end`, from timeline frame `at`. Clips on one track
// never overlap, but they can sit in any order, show the same part twice, and have gaps between
// them (nothing on that layer: what's below shows, or black and silence at the bottom). A video
// clip and its sound are linked: they share `link`, and are selected, moved, trimmed and split
// together until they are unlinked.
//
// Every function returns a new list, sorted by track (V1, V2…, then A1, A2…) and then by position
// (see `tidy`).

export type Kind = 'video' | 'audio';
/** A track's name: V1, V2… for pictures, A1, A2… for sound. */
export type Track = string;

export const kindOf = (track: Track): Kind => (track[0] === 'A' ? 'audio' : 'video');
export const trackNumber = (track: Track) => Number(track.slice(1)) || 1;
export const trackName = (kind: Kind, n: number): Track => `${kind === 'video' ? 'V' : 'A'}${n}`;
/** Video tracks first, from the bottom (V1) up, then sound tracks (A1, A2…). */
const trackRank = (track: Track) => (kindOf(track) === 'video' ? 0 : 100_000) + trackNumber(track);

/** Where a picture sits in the frame. */
export interface Look {
  /** Its centre, moved from the frame's centre by fractions of the frame's width and height. */
  readonly x: number;
  readonly y: number;
  /** 1 fits the whole picture inside the frame. */
  readonly scale: number;
  /** 0 (invisible) to 1. */
  readonly opacity: number;
}

/** Fitted in the middle of the frame, fully showing. */
export const PLAIN: Look = { x: 0, y: 0, scale: 1, opacity: 1 };

export interface Clip {
  readonly id: number;
  readonly track: Track;
  /** The file it comes from: its number in the media pool. */
  readonly source: number;
  /** Its first source frame. */
  readonly start: number;
  /** The source frame just after its last one. */
  readonly end: number;
  /** The timeline frame it starts at. */
  readonly at: number;
  /** Clips with the same link belong together (a video clip and its sound). */
  readonly link: number;
  /** Where a picture sits in the frame: `PLAIN` when not given. */
  readonly look?: Look;
  /** How loud a sound clip is, 0–1: 1 when not given. */
  readonly volume?: number;
}

/** A stretch that plays without a jump: clips of one file that follow on in the timeline and in the file. */
export interface Run {
  readonly source: number;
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

/** The first and last source frames a clip may reach: all of a video, any amount of a picture. */
export type Bounds = (clip: Clip) => readonly [number, number];

/** Where the sound on a sound track is the picture's own on a video track: the same moment of the same file. */
export interface Carry {
  readonly video: Track;
  readonly audio: Track;
  readonly from: number;
  readonly to: number;
}

type Span = [number, number];

export const clipLength = (c: Clip) => c.end - c.start;
/** The timeline frame just after a clip's last one. */
export const clipEnd = (c: Clip) => c.at + clipLength(c);
export const lookOf = (c: Clip): Look => c.look ?? PLAIN;
export const volumeOf = (c: Clip) => c.volume ?? 1;

export function isPlain(look: Look) {
  return look.x === 0 && look.y === 0 && look.scale === 1 && look.opacity === 1;
}

/** Sorts clips in place: by track (V1, V2…, A1, A2…), then by where they start. */
export function tidy(clips: Clip[]): Clip[] {
  return clips.sort((a, b) => (a.track === b.track ? a.at - b.at : trackRank(a.track) - trackRank(b.track)));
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

/** The clip on `track` at timeline frame `f`, if any. */
export function clipAt(clips: readonly Clip[], track: Track, f: number): Clip | null {
  return clips.find((c) => c.track === track && c.at <= f && f < clipEnd(c)) ?? null;
}

/** The source frame on `track` at timeline frame `f`; null over a gap. */
export function sourceFrameAt(clips: readonly Clip[], f: number, track: Track = 'V1'): number | null {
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
 * than it should. 0 when in step, not linked, or linked to another file.
 */
export function syncOffset(clips: readonly Clip[], c: Clip): number {
  const p = partner(clips, c);
  return p && p.source === c.source ? c.at - c.start - (p.at - p.start) : 0;
}

/** The lowest track of `kind` (up to `count`) that is empty from timeline frame `from` up to `to`; `count + 1` when none is. */
export function freeTrack(clips: readonly Clip[], kind: Kind, from: number, to: number, count: number): number {
  for (let n = 1; n <= count; n++) {
    const track = trackName(kind, n);
    if (!clips.some((c) => c.track === track && c.at < to && clipEnd(c) > from)) return n;
  }
  return count + 1;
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
      out.push({ ...c, end: at }, { ...c, id: make.clip(), start: at, at: f, link: newLink(links, c.link, make) });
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
 * Removes timeline frames `from` up to (not including) `to` from every track. With `ripple`,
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
 * Closes a gap: what comes after it on its track moves back. Every other track that is empty
 * there as well moves too, so pictures, overlays and sound stay in step.
 */
export function closeGap(clips: readonly Clip[], gap: Gap): Clip[] {
  const len = gap.to - gap.from;
  const busy = new Set(clips.filter((c) => c.at < gap.to && clipEnd(c) > gap.from).map((c) => c.track));
  const moves = (track: Track) => track === gap.track || !busy.has(track);
  return tidy(clips.map((c) => (moves(c.track) && c.at >= gap.to ? { ...c, at: c.at - len } : c)));
}

/**
 * Moves clip edges by `delta` frames, all by the same amount (a clip and its sound are trimmed
 * together), as far as every one of them can go. A clip can't reach past its file's `bounds`,
 * and keeps at least one frame.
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
  bounds: Bounds,
): { clips: Clip[]; delta: number } {
  let lo = -Infinity;
  let hi = Infinity;
  const sides = new Map<number, Side>();
  for (const edge of grabbed) {
    const c = clips.find((x) => x.id === edge.id);
    if (!c) continue;
    sides.set(c.id, edge.side);
    const [first, last] = bounds(c);
    const track = onTrack(clips, c.track);
    const i = track.findIndex((x) => x.id === c.id);
    if (edge.side === 'start') {
      lo = Math.max(lo, first - c.start);
      hi = Math.min(hi, clipLength(c) - 1);
      // A start can't move before the start of the timeline either.
      lo = Math.max(lo, ripple ? -Infinity : (i > 0 ? clipEnd(track[i - 1]) : 0) - c.at);
    } else {
      lo = Math.max(lo, 1 - clipLength(c));
      hi = Math.min(hi, last - c.end);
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
 * Moves clips `ids` along by `delta` frames (not before the start), and onto other tracks when
 * `to` says so. Where they land they cover what was there, which is cut away, as in DaVinci
 * Resolve; where they were is left empty. Returns the clips and how far they really moved.
 */
export function moveOver(
  clips: readonly Clip[],
  ids: readonly number[],
  delta: number,
  make: Ids,
  to: (c: Clip) => Track = (c) => c.track,
): { clips: Clip[]; delta: number } {
  const moving = clips.filter((c) => ids.includes(c.id));
  if (!moving.length) return { clips: clips.slice(), delta: 0 };
  const d = Math.max(Math.round(delta), -Math.min(...moving.map((c) => c.at)));
  const placed = moving.map((c) => ({ ...c, at: c.at + d, track: to(c) }));
  if (d === 0 && placed.every((c, i) => c.track === moving[i].track)) return { clips: clips.slice(), delta: 0 };
  return { clips: place(remove(clips, ids), placed, make), delta: d };
}

/** Puts new clips on the timeline where they say, covering (cutting away) whatever is there. */
export function place(clips: readonly Clip[], adding: readonly Clip[], make: Ids): Clip[] {
  let rest = clips.slice();
  const links = new Map<number, number>();
  for (const p of adding) rest = cutOut(rest, p.track, p.at, clipEnd(p), links, make);
  return tidy([...rest, ...adding]);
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
        ...c,
        id: keepsLeft ? make.clip() : c.id,
        start: c.start + (to - c.at),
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
 * Swaps clips `ids` with the clip before (-1) or after (1) them on their picture track (their
 * sound track if they have no picture): they change places, as in Resolve's swap. Null when
 * there is nothing on that side.
 */
export function swap(clips: readonly Clip[], ids: readonly number[], direction: -1 | 1, make: Ids): Clip[] | null {
  const moving = clips.filter((c) => ids.includes(c.id));
  if (!moving.length) return null;
  const main = (moving.find((c) => kindOf(c.track) === 'video') ?? moving[0]).track;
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

/** Links one picture clip and one sound clip (from `ids`) so they go together again. Null for any other choice. */
export function link(clips: readonly Clip[], ids: readonly number[], make: Ids): Clip[] | null {
  const chosen = clips.filter((c) => ids.includes(c.id));
  if (chosen.length !== 2 || kindOf(chosen[0].track) === kindOf(chosen[1].track)) return null;
  const shared = make.link();
  return clips.map((c) => (ids.includes(c.id) ? { ...c, link: shared } : c));
}

/**
 * Takes a track away: its clips go, and the tracks of its kind above it move down one (V3
 * becomes V2), so there's never an empty number.
 */
export function dropTrack(clips: readonly Clip[], track: Track): Clip[] {
  const kind = kindOf(track);
  const n = trackNumber(track);
  return tidy(
    clips
      .filter((c) => c.track !== track)
      .map((c) => (kindOf(c.track) === kind && trackNumber(c.track) > n ? { ...c, track: trackName(kind, trackNumber(c.track) - 1) } : c)),
  );
}

/** Changes the look or loudness of clips `ids`. */
export function restyle(clips: readonly Clip[], ids: readonly number[], change: { look?: Partial<Look>; volume?: number }): Clip[] {
  return clips.map((c) => {
    if (!ids.includes(c.id)) return c;
    if (change.look && kindOf(c.track) === 'video') {
      const look = { ...lookOf(c), ...change.look };
      return isPlain(look) ? withoutLook(c) : { ...c, look };
    }
    if (change.volume !== undefined && kindOf(c.track) === 'audio') return { ...c, volume: change.volume };
    return c;
  });
}

function withoutLook(c: Clip): Clip {
  const { look: _, ...rest } = c;
  return rest;
}

/** A track's clips (those `keep` lets through) joined into the stretches that play without a jump. */
export function runs(clips: readonly Clip[], track: Track, keep: (c: Clip) => boolean = () => true): Run[] {
  const out: Run[] = [];
  for (const c of onTrack(clips, track)) {
    if (!keep(c)) continue;
    const prev = out[out.length - 1];
    if (prev && prev.source === c.source && prev.end === c.start && prev.at + (prev.end - prev.start) === c.at) {
      out[out.length - 1] = { ...prev, end: c.end };
    } else {
      out.push({ source: c.source, start: c.start, end: c.end, at: c.at });
    }
  }
  return out;
}

/** Index of the run playing at timeline frame `f`; -1 over a gap. */
export function runIndexAt(list: readonly Run[], f: number): number {
  return list.findIndex((r) => r.at <= f && f < r.at + (r.end - r.start));
}

/**
 * Where a picture on one of `videoTracks` can play the sound on one of `audioTracks` itself: the
 * same file, at the same moment. Each picture plays one sound at a time, and each stretch of
 * sound is played once; lower tracks come first.
 */
export function carries(clips: readonly Clip[], videoTracks: readonly Track[], audioTracks: readonly Track[]): Carry[] {
  const out: Carry[] = [];
  const claimed = new Map<Track, Span[]>();
  for (const a of clips) {
    if (!audioTracks.includes(a.track)) continue;
    let left: Span[] = [[a.at, clipEnd(a)]];
    for (const v of clips) {
      if (!left.length) break;
      if (!videoTracks.includes(v.track) || v.source !== a.source || v.at - v.start !== a.at - a.start) continue;
      const taken = claimed.get(v.track) ?? [];
      const shared = left.flatMap(([p0, p1]): Span[] => {
        const from = Math.max(p0, v.at);
        const to = Math.min(p1, clipEnd(v));
        return to > from ? [[from, to]] : [];
      });
      const free = subtract(shared, taken);
      for (const [from, to] of free) out.push({ video: v.track, audio: a.track, from, to });
      claimed.set(v.track, [...taken, ...free]);
      left = subtract(left, free);
    }
  }
  out.sort((p, q) => (p.video === q.video ? (p.audio === q.audio ? p.from - q.from : trackRank(p.audio) - trackRank(q.audio)) : trackRank(p.video) - trackRank(q.video)));
  const merged: Carry[] = [];
  for (const c of out) {
    const prev = merged[merged.length - 1];
    if (prev && prev.video === c.video && prev.audio === c.audio && prev.to === c.from) merged[merged.length - 1] = { ...prev, to: c.to };
    else merged.push(c);
  }
  return merged;
}

/** The sound on `track` that no picture plays (see `carries`), as runs: it has to play on its own. */
export function looseSound(clips: readonly Clip[], track: Track, carried: readonly Carry[]): Run[] {
  const mine = carried.filter((c) => c.audio === track).map((c): Span => [c.from, c.to]);
  const pieces: Clip[] = [];
  for (const a of onTrack(clips, track)) {
    for (const [from, to] of subtract([[a.at, clipEnd(a)]], mine)) {
      pieces.push({ ...a, start: a.start + (from - a.at), end: a.start + (to - a.at), at: from });
    }
  }
  return runs(pieces, track);
}

/** The parts of `spans` that none of `cuts` cover. */
function subtract(spans: readonly Span[], cuts: readonly Span[]): Span[] {
  let out = spans.slice();
  for (const [c0, c1] of cuts) {
    out = out.flatMap(([s0, s1]): Span[] => {
      if (c1 <= s0 || c0 >= s1) return [[s0, s1]];
      const parts: Span[] = [];
      if (c0 > s0) parts.push([s0, c0]);
      if (c1 < s1) parts.push([c1, s1]);
      return parts;
    });
  }
  return out;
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
