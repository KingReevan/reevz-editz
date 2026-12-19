// A project as it is saved: its edit, its view and its assistant chat, each as JSON text the
// projects' database keeps (src-tauri/src/projects). Plain functions, quick to test
// (`npm run test:ui`).
//
// - The edit: the files in the media pool (by where they are on the computer: nothing is
//   copied), the clips, the tracks and the In and Out marks. A graphic used by many clips (each
//   cut makes another) is written once.
// - The view: where the playhead, the zoom and the panels were, to come back to the same place.
//   Saving it doesn't make the project the latest one in the grid.
// - The chat: what the assistant panel showed, and Claude's side of the conversation, so it
//   carries on (see session.svelte.ts `saved`).
//
// Each starts with a version number, so a later app can read what an earlier one wrote.
import type { SavedChat } from '$lib/agent/session.svelte';
import type { MediaInfo } from '$lib/core/media';
import type { Graphic } from './graphic.ts';
import type { Format, Tool, Tracks } from './state.svelte.ts';
import type { Clip, Look } from './timeline.ts';

const EDIT_VERSION = 1;
const VIEW_VERSION = 1;
const CHAT_VERSION = 1;

/** A file in the media pool, as saved. */
export interface SavedMedia {
  readonly id: number;
  /** As it was last read; a graphic's is made up (no file). */
  readonly info: MediaInfo;
  readonly graphic?: Graphic;
  readonly place?: Look;
}

/** The edit, as the editor holds it. */
export interface Edit {
  readonly format: Format;
  readonly media: readonly SavedMedia[];
  readonly clips: readonly Clip[];
  readonly tracks: Tracks;
  readonly markIn: number | null;
  readonly markOut: number | null;
  /** The next clip and file numbers to hand out. */
  readonly nextClip: number;
  readonly nextMedia: number;
}

/** Where the editor was. */
export interface View {
  /** Seconds into the timeline. */
  readonly playhead: number;
  /** Pixels per second, unless `fitted`. */
  readonly zoom: number;
  readonly fitted: boolean;
  readonly scroll: number;
  readonly tool: Tool;
  readonly snapping: boolean;
  /** The side panel showing. */
  readonly side: 'edit' | 'assistant';
}

/** The edit as JSON: graphics listed once, with media and clips pointing at them by number. */
export function editText(e: Edit): string {
  const graphics: Graphic[] = [];
  const index = new Map<Graphic, number>();
  const ref = (g: Graphic | undefined) => {
    if (!g) return undefined;
    let n = index.get(g);
    if (n === undefined) {
      n = graphics.push(g) - 1;
      index.set(g, n);
    }
    return n;
  };
  const media = e.media.map((m) => ({ id: m.id, info: m.info, graphic: ref(m.graphic), place: m.place }));
  const clips = e.clips.map((c) => ({ ...c, graphic: ref(c.graphic) }));
  return JSON.stringify({
    version: EDIT_VERSION,
    format: e.format,
    graphics,
    media,
    clips,
    tracks: e.tracks,
    markIn: e.markIn,
    markOut: e.markOut,
    nextClip: e.nextClip,
    nextMedia: e.nextMedia,
  });
}

/** The edit saved as `text`; null for a project with nothing saved yet. Throws when it can't be read. */
export function readEdit(text: string): Edit | null {
  if (!text.trim()) return null;
  const d = JSON.parse(text);
  if (!d || typeof d !== 'object' || typeof d.version !== 'number') throw new Error('This project is damaged.');
  if (d.version > EDIT_VERSION) throw new Error('This project was saved by a newer Reevz Editz. Update the app to open it.');
  const f = d.format;
  if (!f || !(f.width >= 2 && f.height >= 2 && f.fps > 0)) throw new Error('This project is damaged.');
  const graphics: Graphic[] = list(d.graphics);
  const graphic = (n: unknown) => (typeof n === 'number' ? graphics[n] : undefined);
  const media: SavedMedia[] = list(d.media)
    .filter((m) => m && Number.isInteger(m.id) && m.info && typeof m.info.path === 'string')
    .map((m) => tidy({ id: m.id, info: m.info, graphic: graphic(m.graphic), place: m.place }));
  const known = new Set(media.map((m) => m.id));
  const clips: Clip[] = list(d.clips)
    .filter((c) => c && Number.isInteger(c.id) && typeof c.track === 'string' && (known.has(c.source) || isText(c.text)))
    .map((c) => tidy({ ...c, graphic: graphic(c.graphic) }));
  const tracks: Tracks = {
    video: list(d.tracks?.video).length ? list(d.tracks.video) : [{ off: false, locked: false }],
    audio: list(d.tracks?.audio).length ? list(d.tracks.audio) : [{ off: false, locked: false }],
  };
  const most = (ids: number[]) => ids.reduce((a, b) => Math.max(a, b), 0) + 1;
  return {
    format: d.format,
    media,
    clips,
    tracks,
    markIn: frameOrNull(d.markIn),
    markOut: frameOrNull(d.markOut),
    // Never below what is in use, whatever was written.
    nextClip: Math.max(Number(d.nextClip) || 1, most(clips.map((c) => c.id))),
    nextMedia: Math.max(Number(d.nextMedia) || 1, most(media.map((m) => m.id))),
  };
}

export function viewText(v: View): string {
  return JSON.stringify({ version: VIEW_VERSION, ...v });
}

/** The view saved as `text`, or null when there is none (or it can't be read: the default view is fine). */
export function readView(text: string): View | null {
  try {
    const d = JSON.parse(text);
    if (!d || typeof d !== 'object') return null;
    const num = (x: unknown, or: number) => (typeof x === 'number' && Number.isFinite(x) ? x : or);
    return {
      playhead: Math.max(0, num(d.playhead, 0)),
      zoom: Math.max(0, num(d.zoom, 0)),
      fitted: d.fitted !== false,
      scroll: Math.max(0, num(d.scroll, 0)),
      tool: d.tool === 'trim' || d.tool === 'blade' ? d.tool : 'select',
      snapping: d.snapping !== false,
      side: d.side === 'assistant' ? 'assistant' : 'edit',
    };
  } catch {
    return null;
  }
}

export function chatText(c: SavedChat): string {
  return JSON.stringify({ version: CHAT_VERSION, ...c });
}

/** The chat saved as `text`, or null when there is none (or it can't be read: it starts empty). */
export function readChat(text: string): SavedChat | null {
  try {
    const d = JSON.parse(text);
    if (!d || typeof d !== 'object' || !Array.isArray(d.items) || d.version > CHAT_VERSION) return null;
    if (d.engine !== 'claudeCode' && d.engine !== 'console') return null;
    return {
      engine: d.engine,
      items: d.items,
      session: typeof d.session === 'string' ? d.session : null,
      messages: Array.isArray(d.messages) ? d.messages : undefined,
    };
  } catch {
    return null;
  }
}

/** The numbers the projects grid shows for an edit. */
export function statsOf(e: { format: Format; clips: readonly Clip[] }, duration: number) {
  return { duration, width: e.format.width, height: e.format.height, clips: e.clips.length };
}

function list(x: unknown): any[] {
  return Array.isArray(x) ? x : [];
}

function frameOrNull(x: unknown): number | null {
  return typeof x === 'number' && Number.isInteger(x) && x >= 0 ? x : null;
}

/** A text clip's words and style, as saved: a text clip has no file. */
const isText = (t: unknown) => !!t && typeof (t as { content?: unknown }).content === 'string';

/** Without the keys that are undefined, as the editor makes them. */
function tidy<T extends object>(o: T): T {
  for (const k of Object.keys(o) as (keyof T)[]) if (o[k] === undefined) delete o[k];
  return o;
}
