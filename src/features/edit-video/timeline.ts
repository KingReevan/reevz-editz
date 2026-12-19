// The edit as data: clips of videos, pictures and songs placed on tracks. Plain functions with no
// Svelte in them, so they are quick to test (`npm run test:ui`).
//
// Tracks are layers, as in any video editor:
// - video tracks V1, V2, V3… hold pictures (videos and still images). Each one is drawn over the
//   ones below it, so a clip on V2 covers V1 wherever it is, and can be made smaller, moved or
//   faded (its `look`) to show what's under it: an overlay. Text clips (see text.ts) sit there
//   too, like still pictures that carry their words instead of coming from a file;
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
// put on the timeline gives two clips, its picture and its sound, and they are independent from
// then on: each is selected, moved, trimmed, split and deleted on its own (or together, when both
// are selected).
//
// A picture clip can fade in at its start and out at its end. The fades belong to its outer
// edges: trimming keeps them, and cutting a clip in two leaves the fade in on the first part and
// the fade out on the second. A clip can also be a graphic, which the edit draws itself (see
// graphic.ts), or a text (text.ts); it keeps its drawing or its words with it. A text's fades are
// part of its style, so both parts of a cut text fade at both ends.
//
// Every function returns a new list, sorted by track (V1, V2…, then A1, A2…) and then by position
// (see `tidy`). Those that change more than the clips they are given take a list of locked tracks,
// whose clips they leave exactly as they are.
import type { Graphic } from './graphic.ts';
import type { TextStyle } from './text.ts';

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
  /** Where a picture sits in the frame: `PLAIN` when not given. */
  readonly look?: Look;
  /** How loud a sound clip is, 0–1: 1 when not given. */
  readonly volume?: number;
  /** Frames a picture takes to fade in at its start, and out at its end: none when not given (a text clip's are in its style). */
  readonly fadeIn?: number;
  readonly fadeOut?: number;
  /** A graphic the edit draws (its source is then the graphic's entry in the media pool). */
  readonly graphic?: Graphic;
  /** A text clip's words and style (see text.ts); its `source` is then `TEXT_SOURCE`, no file. */
  readonly text?: TextStyle;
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

/** Hands out new clip ids. */
export interface Ids {
  clip(): number;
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
/**
 * A picture clip's fades in and out, in frames (perhaps part of one), as they show: a text clip's
 * come from its style, where they are seconds, any other's are its own. Fades longer than the clip
 * share it, so it still shows fully in its middle, as in the export (plan.rs).
 */
export function fadesOf(c: Clip, fps: number): [number, number] {
  let fadeIn = Math.max(0, c.text ? c.text.fadeIn * fps : (c.fadeIn ?? 0));
  let fadeOut = Math.max(0, c.text ? c.text.fadeOut * fps : (c.fadeOut ?? 0));
  const length = clipLength(c);
  if (fadeIn + fadeOut > length && fadeIn + fadeOut > 0) {
    const k = length / (fadeIn + fadeOut);
    [fadeIn, fadeOut] = [fadeIn * k, fadeOut * k];
  }
  return [fadeIn, fadeOut];
}

/** How much of picture clip `c` shows at timeline frame `f`, 0–1, as it fades in and out. */
export function fadeOf(c: Clip, f: number, fps: number): number {
  const [fadeIn, fadeOut] = fadesOf(c, fps);
  const k = f - c.at;
  let v = 1;
  if (fadeIn > 0) v = Math.min(v, k / fadeIn);
  if (fadeOut > 0) v = Math.min(v, (clipLength(c) - k) / fadeOut);
  return Math.min(1, Math.max(0, v));
}

/** The first part of `c` when it is cut at source frame `end`: no fade out at the cut. */
function firstPart(c: Clip, end: number): Clip {
  const { fadeOut: _, ...rest } = c;
  return { ...rest, end };
}

/** The second part of `c` when it is cut: from source frame `start`, at timeline frame `at`, with no fade in at the cut. */
function secondPart(c: Clip, id: number, start: number, at: number): Clip {
  const { fadeIn: _, ...rest } = c;
  return { ...rest, id, start, at };
}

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

/**
 * The lowest track of `kind` (up to `count`) that is empty from timeline frame `from` up to `to`
 * and not `locked`; `count + 1` (a new track) when none is.
 */
export function freeTrack(
  clips: readonly Clip[],
  kind: Kind,
  from: number,
  to: number,
  count: number,
  locked: readonly Track[] = [],
): number {
  for (let n = 1; n <= count; n++) {
    const track = trackName(kind, n);
    if (locked.includes(track)) continue;
    if (!clips.some((c) => c.track === track && c.at < to && clipEnd(c) > from)) return n;
  }
  return count + 1;
}

/** Cuts clips in two at timeline frame `f`: those in `ids`, or every clip there when `ids` is null. Null when nothing was cut. */
export function splitAt(clips: readonly Clip[], f: number, ids: readonly number[] | null, make: Ids): Clip[] | null {
  let cut = false;
  const out: Clip[] = [];
  for (const c of clips) {
    if (c.at < f && f < clipEnd(c) && (!ids || ids.includes(c.id))) {
      const at = c.start + (f - c.at);
      out.push(firstPart(c, at), secondPart(c, make.clip(), at, f));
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
 * Removes timeline frames `from` up to (not including) `to` from every track but the `locked`
 * ones. With `ripple`, everything after moves back to close the gap; otherwise the gap stays.
 */
export function removeRange(
  clips: readonly Clip[],
  from: number,
  to: number,
  ripple: boolean,
  make: Ids,
  locked: readonly Track[] = [],
): Clip[] {
  if (to < from) [from, to] = [to, from];
  if (from === to) return clips.slice();
  const open = (c: Clip) => !locked.includes(c.track);
  const ids = (list: readonly Clip[]) => list.filter(open).map((c) => c.id);
  let out = splitAt(clips, from, ids(clips), make) ?? clips.slice();
  out = splitAt(out, to, ids(out), make) ?? out;
  out = out.filter((c) => !open(c) || !(c.at >= from && clipEnd(c) <= to));
  if (ripple) out = out.map((c) => (open(c) && c.at >= to ? { ...c, at: c.at - (to - from) } : c));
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
 * there as well moves too, so pictures, overlays and sound stay in step; `locked` tracks don't
 * (and a gap on one doesn't close).
 */
export function closeGap(clips: readonly Clip[], gap: Gap, locked: readonly Track[] = []): Clip[] {
  if (locked.includes(gap.track)) return clips.slice();
  const len = gap.to - gap.from;
  const busy = new Set(clips.filter((c) => c.at < gap.to && clipEnd(c) > gap.from).map((c) => c.track));
  const moves = (track: Track) => !locked.includes(track) && (track === gap.track || !busy.has(track));
  return tidy(clips.map((c) => (moves(c.track) && c.at >= gap.to ? { ...c, at: c.at - len } : c)));
}

/**
 * Moves clip edges by `delta` frames, all by the same amount (selected clips that line up are
 * trimmed together), as far as every one of them can go. A clip can't reach past its file's `bounds`,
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
 * The edges a trim takes hold of: `edge`, and when its clip is one of `ids` (the selection), the
 * same edge of every other clip of `ids` that lines up with it, such as a picture's sound.
 */
export function edgesWith(clips: readonly Clip[], edge: Edge, ids: readonly number[]): Edge[] {
  const c = clips.find((x) => x.id === edge.id);
  if (!c || !ids.includes(c.id)) return [edge];
  const place = (x: Clip) => (edge.side === 'start' ? x.at : clipEnd(x));
  const out = [edge];
  for (const o of clips) {
    if (o.id !== c.id && ids.includes(o.id) && place(o) === place(c)) out.push({ id: o.id, side: edge.side });
  }
  return out;
}

/** The clips that reach into timeline frames `from` up to `to` on any of `tracks`. */
export function clipsIn(clips: readonly Clip[], tracks: readonly Track[], from: number, to: number): Clip[] {
  return clips.filter((c) => tracks.includes(c.track) && c.at < to && clipEnd(c) > from);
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
  for (const p of adding) rest = cutOut(rest, p.track, p.at, clipEnd(p), make);
  return tidy([...rest, ...adding]);
}

/** Empties timeline frames `from` up to `to` of one track, cutting clips that reach into it. */
function cutOut(clips: readonly Clip[], track: Track, from: number, to: number, make: Ids): Clip[] {
  const out: Clip[] = [];
  for (const c of clips) {
    if (c.track !== track || clipEnd(c) <= from || c.at >= to) {
      out.push(c);
      continue;
    }
    const keepsLeft = c.at < from;
    if (keepsLeft) out.push(firstPart(c, c.start + (from - c.at)));
    if (clipEnd(c) > to) out.push(secondPart(c, keepsLeft ? make.clip() : c.id, c.start + (to - c.at), to));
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

/**
 * A change to clips: where pictures sit, how loud sound is, pictures' fades (frames), a graphic's
 * drawing, a text's words and style.
 */
export interface Style {
  look?: Partial<Look>;
  volume?: number;
  fadeIn?: number;
  fadeOut?: number;
  graphic?: Graphic;
  /** Words or style of text clips (others are left alone). */
  text?: Partial<TextStyle>;
}

/** Changes clips `ids`: each takes the parts of `change` that apply to it. */
export function restyle(clips: readonly Clip[], ids: readonly number[], change: Style): Clip[] {
  return clips.map((c) => {
    if (!ids.includes(c.id)) return c;
    let out: Clip = c;
    if (kindOf(c.track) === 'video') {
      if (change.look) {
        const look = { ...lookOf(c), ...change.look };
        out = isPlain(look) ? without(out, 'look') : { ...out, look };
      }
      if (c.text) {
        // A text's fades are part of its style (in seconds there): see `fadesOf`.
        if (change.text) out = { ...out, text: { ...c.text, ...change.text } };
      } else {
        for (const key of ['fadeIn', 'fadeOut'] as const) {
          const v = change[key];
          if (v === undefined) continue;
          const frames = Math.max(0, Math.round(v));
          out = frames ? { ...out, [key]: frames } : without(out, key);
        }
      }
      if (change.graphic && c.graphic) out = { ...out, graphic: change.graphic };
    } else if (change.volume !== undefined) {
      out = { ...out, volume: change.volume };
    }
    return out;
  });
}

function without(c: Clip, key: 'look' | 'fadeIn' | 'fadeOut'): Clip {
  const { [key]: _, ...rest } = c;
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

function clamp(v: number, lo: number, hi: number) {
  return Math.min(hi, Math.max(lo, v));
}
