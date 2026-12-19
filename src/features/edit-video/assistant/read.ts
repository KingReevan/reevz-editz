// How the assistant reads the edit: the timeline written out as text, which pictures show at a
// moment, and where a moment of a file is on the timeline. Plain functions on plain data, so
// they are quick to test (read.test.ts).
//
// Claude works in seconds; the edit counts whole frames. Seconds are written with up to three
// decimals, and the seconds Claude gives back are rounded to the nearest frame (`frameAt`).
import { textAt, type Graphic } from '../graphic.ts';
import { firstLine } from '../text.ts';
import * as tl from '../timeline.ts';
import type { Clip, Look, Track } from '../timeline.ts';

export interface FileInfo {
  id: number;
  name: string;
  kind: 'video' | 'image' | 'audio';
  /** Seconds; 0 for a picture. */
  duration: number;
  width: number;
  height: number;
  fps: number | null;
  hasAudio: boolean;
  /** A graphic the edit draws, not a file. */
  graphic?: Graphic;
  /** Not found where the project last had it: its clips are black and silent. */
  missing?: boolean;
}

export interface TrackSwitches {
  readonly off: boolean;
  readonly locked: boolean;
}

/** Everything about the edit the assistant reads. */
export interface EditView {
  format: { width: number; height: number; fps: number };
  clips: readonly Clip[];
  tracks: { video: readonly TrackSwitches[]; audio: readonly TrackSwitches[] };
  files: readonly FileInfo[];
  /** Seconds. */
  playhead: number;
  selected: readonly number[];
  /** Timeline frames. */
  markIn: number | null;
  markOut: number | null;
}

/** Seconds as Claude reads them: "12", "12.5", "12.033". */
export function num(seconds: number): string {
  const r = Math.round(seconds * 1000) / 1000;
  return String(Object.is(r, -0) ? 0 : r);
}

/** Timeline or source frame `f` in seconds, as text. */
export const secs = (f: number, fps: number) => num(f / fps);

/** The frame nearest second `t`. */
export const frameAt = (t: number, fps: number) => Math.round(t * fps);

/** The most clips written out; longer edits are summed up after that. */
const MAX_LISTED = 400;

/** The edit as text: format, tracks and their clips, files, playhead, selection and marks. */
export function describe(v: EditView): string {
  const { fps, width, height } = v.format;
  const total = tl.totalLength(v.clips);
  const lines: string[] = [];
  lines.push(`Format: ${width}×${height} at ${num(fps)} fps (one frame is ${num(1 / fps)} s). Length: ${secs(total, fps)} s.`);
  const marks = v.markIn !== null && v.markOut !== null ? `${secs(Math.min(v.markIn, v.markOut), fps)}–${secs(Math.max(v.markIn, v.markOut) + 1, fps)} s` : 'none';
  lines.push(`Playhead: ${num(v.playhead)} s. Selected clips: ${v.selected.length ? v.selected.join(', ') : 'none'}. In/Out marks: ${marks}.`);
  lines.push('');
  lines.push('Tracks (times are timeline seconds; "from" is the part of the file shown). V1 is the bottom picture and higher V tracks are drawn over it; every A track is heard:');

  let listed = 0;
  const trackLines = (kind: 'video' | 'audio', switches: readonly TrackSwitches[]) => {
    switches.forEach((sw, i) => {
      const track = tl.trackName(kind, i + 1);
      const flags = [sw.off ? (kind === 'video' ? 'hidden' : 'muted') : '', sw.locked ? 'locked, so you cannot change it' : ''].filter(Boolean);
      const clips = tl.onTrack(v.clips, track);
      lines.push(`${track}${flags.length ? ` (${flags.join(', ')})` : ''}:${clips.length ? '' : ' empty'}`);
      let end = 0;
      for (const c of clips) {
        if (listed >= MAX_LISTED) {
          lines.push(`  … ${clips.length} clips on this track in all`);
          break;
        }
        if (c.at > end) lines.push(`  gap ${secs(end, fps)}–${secs(c.at, fps)}`);
        lines.push(`  ${clipLine(c, v)}`);
        end = tl.clipEnd(c);
        listed++;
      }
    });
  };
  trackLines('video', v.tracks.video);
  trackLines('audio', v.tracks.audio);

  lines.push('');
  lines.push(`Files (media) you can put on the timeline:${v.files.length ? '' : ' none yet'}`);
  for (const f of v.files) lines.push(`  ${fileLine(f)}`);
  return lines.join('\n');
}

function clipLine(c: Clip, v: EditView): string {
  const { fps } = v.format;
  const file = v.files.find((f) => f.id === c.source);
  const where = `${secs(c.at, fps)}–${secs(tl.clipEnd(c), fps)}`;
  const g = c.graphic;
  const t = c.text;
  const name = t ? `text "${firstLine(t)}"` : g ? `graphic "${g.name}" (media ${c.source})` : file ? `"${file.name}" (media ${file.id})` : `media ${c.source}`;
  const from = t
    ? '(a text clip the user made with the Text card, no file: its words and style are changed in the Inspector; scale 1 is its own size)'
    : g
      ? graphicText(g, c, fps)
      : file?.kind === 'image'
        ? 'still picture'
        : `from ${secs(c.start, fps)}–${secs(c.end, fps)}`;
  const extra: string[] = [];
  if (tl.kindOf(c.track) === 'video') {
    const look = tl.lookOf(c);
    if (!tl.isPlain(look)) extra.push(lookText(look));
    const [fadeIn, fadeOut] = tl.fadesOf(c, fps);
    if (fadeIn || fadeOut) extra.push(`fades ${[fadeIn ? `in over ${secs(fadeIn, fps)} s` : '', fadeOut ? `out over ${secs(fadeOut, fps)} s` : ''].filter(Boolean).join(', ')}`);
  } else if (tl.volumeOf(c) !== 1) {
    extra.push(`volume ${num(tl.volumeOf(c))}`);
  }
  return `clip ${c.id}: ${where} ← ${name} ${from}${extra.length ? `; ${extra.join('; ')}` : ''}`;
}

/** What a graphic clip shows: its shape, and for a timer what it shows at the clip's start and end. */
function graphicText(g: Graphic, c: Clip, fps: number): string {
  const shape = `${num(g.width)}×${num(g.height)}`;
  if (!g.timer) return `(${shape})`;
  const t = g.timer;
  const first = textAt(g, c.start, fps);
  const last = textAt(g, Math.max(c.start, c.end - 1), fps);
  return `(${shape}, a timer counting ${t.mode} from ${num(t.from)} s as ${t.format}; this clip shows ${first} to ${last})`;
}

export function lookText(look: Look): string {
  return `placed x ${num(look.x)}, y ${num(look.y)}, scale ${num(look.scale)}, opacity ${num(look.opacity)}`;
}

export function fileLine(f: FileInfo): string {
  const line = fileKind(f);
  return f.missing ? `${line} (MISSING: not found on the computer; its clips show black and are silent until the user finds it, with Find in Media)` : line;
}

function fileKind(f: FileInfo): string {
  if (f.graphic) {
    const t = f.graphic.timer;
    return `media ${f.id}: graphic "${f.name}" (drawn by you, ${num(f.width)}×${num(f.height)})${t ? `, a timer counting ${t.mode} from ${num(t.from)} s` : ''}`;
  }
  if (f.kind === 'image') return `media ${f.id}: "${f.name}", picture ${f.width}×${f.height}`;
  if (f.kind === 'audio') return `media ${f.id}: "${f.name}", sound only, ${num(f.duration)} s`;
  return `media ${f.id}: "${f.name}", video ${f.width}×${f.height}${f.fps ? ` ${num(f.fps)} fps` : ''}, ${num(f.duration)} s, ${f.hasAudio ? 'with sound' : 'no sound'}`;
}

/** A picture showing at a moment of the edit. */
export interface Layer {
  clip: Clip;
  /** Its file (or graphic); none for a text clip. */
  file?: FileInfo;
  /** Seconds into the file (0 for a still picture; for a graphic, into its clip's graphic, which a timer counts). */
  seconds: number;
  look: Look;
  /** How far faded in, 0–1. */
  fade: number;
}

/** What shows at timeline frame `f`, bottom layer first: one clip from each picture track that isn't hidden. */
export function layersAt(v: EditView, f: number): Layer[] {
  const out: Layer[] = [];
  v.tracks.video.forEach((sw, i) => {
    if (sw.off) return;
    const clip = tl.clipAt(v.clips, tl.trackName('video', i + 1), f);
    const file = clip ? v.files.find((x) => x.id === clip.source) : undefined;
    if (!clip || (!file && !clip.text)) return;
    const seconds = !file || (file.kind === 'image' && !clip.graphic) ? 0 : (clip.start + (f - clip.at)) / v.format.fps;
    out.push({ clip, file, seconds, look: tl.lookOf(clip), fade: tl.fadeOf(clip, f, v.format.fps) });
  });
  return out;
}

/** Where part of a file shows on the timeline. */
export interface Placement {
  clip: number;
  track: Track;
  /** Timeline seconds. */
  from: number;
  to: number;
}

/**
 * Where seconds `from`–`to` of file `file` are on the timeline: once for each clip that shows (or
 * plays) any of them. `kind` keeps to picture or sound clips.
 */
export function onTimeline(v: EditView, file: number, from: number, to: number, kind?: 'video' | 'audio'): Placement[] {
  const fps = v.format.fps;
  const a = from * fps;
  const b = Math.max(to, from) * fps;
  const out: Placement[] = [];
  for (const c of v.clips) {
    if (c.source !== file || (kind && tl.kindOf(c.track) !== kind)) continue;
    const lo = Math.max(a, c.start);
    const hi = Math.min(b, c.end);
    if (hi < lo || (hi === lo && !(a === b && a >= c.start && a < c.end))) continue;
    out.push({ clip: c.id, track: c.track, from: (c.at + lo - c.start) / fps, to: (c.at + hi - c.start) / fps });
  }
  return out.sort((x, y) => x.from - y.from);
}

/** `p` as text: "timeline 12–14.5 s (clip 3, A1)" (or "timeline 12 s" for a moment), or that it isn't on the timeline. */
export function placementText(p: readonly Placement[]): string {
  if (!p.length) return 'not on the timeline';
  return p
    .map((x) => `timeline ${num(x.from) === num(x.to) ? num(x.from) : `${num(x.from)}–${num(x.to)}`} s (clip ${x.clip}, ${x.track})`)
    .join('; ');
}

export interface Word {
  start: number;
  end: number;
  text: string;
}

export interface Phrase extends Word {
  words: Word[];
}

/** Words grouped into phrases: a phrase ends at . ? !, at a pause of `gap` seconds, or after `most` words. */
export function phrases(words: readonly Word[], gap = 0.7, most = 18): Phrase[] {
  const out: Phrase[] = [];
  let current: Phrase | null = null;
  for (const w of words) {
    if (current && (w.start - current.end > gap || current.words.length >= most)) {
      out.push(current);
      current = null;
    }
    if (!current) {
      current = { ...w, words: [w] };
    } else {
      current = { start: current.start, end: Math.max(current.end, w.end), text: `${current.text} ${w.text}`, words: [...current.words, w] };
    }
    if (/[.?!…]["')\]]*$/.test(w.text)) {
      out.push(current);
      current = null;
    }
  }
  if (current) out.push(current);
  return out;
}
