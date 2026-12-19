// Everything the Edit video screen knows, and the rules for changing it. Components read and
// write this; the edit itself is plain data changed by the functions in timeline.ts, and every
// change to it can be undone.
//
// Files are imported into the media pool, then put on the timeline's tracks: pictures (videos
// and still images) on video tracks, where higher tracks cover lower ones, and sound on sound
// tracks, which are all heard together. The first video sets the size and frame rate of the edit.
//
// A video gives two clips, its picture and its sound, and each is its own clip: clicking one
// selects just that one. What is selected is what gets deleted, moved, swapped, trimmed (where
// edges line up) or restyled, so selecting a picture and its sound works on both.
//
// Graphics (titles, icons, timers the edit draws itself: see graphic.ts) are in the media pool
// too, and go on video tracks like pictures. Each graphic clip keeps its own drawing, so it can
// be changed, and the change undone, like anything else about a clip.
// Text clips (titles, lower thirds, captions, callouts) come from the Text card rather than the
// media pool. They sit on video tracks like still pictures, carrying their words and style
// (see text.ts), and are edited like any other clip.
//
// Each track can be hidden (pictures) or muted (sound), and locked. A locked track's clips can't
// be selected, so nothing that works on the selection touches them, and the edits that reach
// across tracks (splitting every track, deleting In to Out, closing a gap, putting files on the
// timeline) pass them by: they stay exactly where they are until the track is unlocked.
//
// The edit belongs to a project, which saves it as it changes (see project.ts). Files stay where
// they are on the computer: a reopened project looks for each one again, and marks those it can't
// find as missing until the person shows where they went (`relink`).
import { errorMessage } from '$lib/core/errors';
import { baseName, dirName, joinPath } from '$lib/core/files';
import { clamp } from '$lib/core/format';
import { audioLoudness, mediaUrl, probeMedia, videoFilmstrip, type Filmstrip, type MediaInfo } from '$lib/core/media';
import type { ExportRequest, Piece } from './api';
import { textAt, type Graphic } from './graphic';
import { drawGraphic, graphicUrl } from './graphicDraw';
import { drawGraphics } from './graphicExport';
import { Closeups } from './closeups.svelte';
import type { Edit, SavedMedia, View } from './project';
import { presetOf, sameText, TEXT_SOURCE, withStyle, type PresetName, type TextStyle } from './text';
import { base64Of, fitOf, loadTextFonts, textPicture } from './textArt';
import * as tl from './timeline';
import type { Clip, Gap, Ids, Kind, Look, Track } from './timeline';
import { soundOf, type Sound } from './zoom';

/** Frame rate and size of an edit that has no video to take them from (as in Rust's plan.rs). */
const DEFAULT_FORMAT: Format = { width: 1920, height: 1080, fps: 30 };
/** How long a still picture shows when it's put on the timeline. */
const STILL_SECONDS = 5;
/** Space before the timeline's start and after its end, in pixels. */
export const PAD_START = 14;
export const PAD_END = 48;
/** Most zoomed in: pixels per frame (a handful of frames across the timeline). */
const MAX_FRAME_WIDTH = 160;
/** How much zooming in or out once changes the scale. */
const ZOOM_STEP = 2;
const HISTORY_LIMIT = 300;

/** Selection: click clips, drag them, trim their edges. Trim: edges ripple. Blade: click to cut. */
export type Tool = 'select' | 'trim' | 'blade';

export interface Notice {
  text: string;
  tone: 'error' | 'info';
}

/** A file in the media pool. */
export interface Media {
  readonly id: number;
  readonly info: MediaInfo;
  readonly url: string;
  /** Pictures along a video, for its clips on the timeline. */
  readonly filmstrip: Filmstrip | null;
  /** How loud its sound is, at every level of detail. */
  readonly wave: Sound | null;
  /** A still picture, small, for its clips on the timeline. */
  readonly still: ImageBitmap | null;
  /** A graphic the edit draws (its `info` is made up: a picture of its shape, with no file). */
  readonly graphic?: Graphic;
  /** Where a graphic goes in the frame when it's put on the timeline. */
  readonly place?: Look;
  /** Not where the project last found it (see `relink`). Its clips show black and are silent. */
  readonly missing?: boolean;
}

/** The finished video's frame. */
export interface Format {
  readonly width: number;
  readonly height: number;
  readonly fps: number;
}

/** A track's switches. */
export interface TrackState {
  /** Hidden (pictures) or muted (sound): left out of playback and of the export. */
  readonly off: boolean;
  /** Its clips can't be selected or changed. */
  readonly locked: boolean;
}

/** A new track: showing (or heard), and unlocked. */
const OPEN: TrackState = { off: false, locked: false };

/** One entry per track, V1 or A1 first. */
export interface Tracks {
  readonly video: readonly TrackState[];
  readonly audio: readonly TrackState[];
}

/** What undo brings back. */
export interface Snapshot {
  clips: Clip[];
  markIn: number | null;
  markOut: number | null;
  tracks: Tracks;
}

/** A source frame of clip `clip` shown in place of the playhead's while its edge is dragged. */
export interface Peek {
  readonly clip: number;
  readonly frame: number;
}

/** Where a file dragged from the media pool would go on the timeline. */
export interface DropSpot {
  readonly track: Track;
  readonly frame: number;
}

export class EditVideoState {
  // The files
  media = $state.raw<Media[]>([]);
  /** Name of a file being read, while importing. */
  loading = $state<string | null>(null);
  /** True while an export runs (set by the export panel). */
  exporting = $state(false);
  format = $state.raw<Format>(DEFAULT_FORMAT);
  notice = $state<Notice | null>(null);

  // The edit
  clips = $state.raw<Clip[]>([]);
  /** Timeline frames of the In and Out marks. Delete removes from In up to and including Out. */
  markIn = $state<number | null>(null);
  markOut = $state<number | null>(null);
  tracks = $state.raw<Tracks>({ video: [OPEN], audio: [OPEN] });
  /** Ids of the selected clips. */
  selected = $state.raw<number[]>([]);
  /** A selected gap, which Delete closes. Never at the same time as selected clips. */
  gap = $state.raw<Gap | null>(null);
  tool = $state<Tool>('select');
  snapping = $state(true);
  undoCount = $state(0);
  redoCount = $state(0);

  // Playback
  /** Seconds into the timeline. On a frame while stopped. */
  playhead = $state(0);
  playing = $state(false);
  peek = $state.raw<Peek | null>(null);

  // Dragging a file from the media pool
  /** The file being dragged, once it has moved. */
  dragging = $state<number | null>(null);
  /** A ready style being dragged from the Text card, once it has moved. */
  draggingText = $state<PresetName | null>(null);
  /** Where it would land on the timeline (set by the timeline while the pointer is over it). */
  dropSpot = $state.raw<DropSpot | null>(null);
  /** Goes up once the text fonts have loaded, so text drawn before then is drawn again. */
  fontsReady = $state(0);

  // View
  /** Width of the visible part of the timeline, in pixels. */
  viewWidth = $state(0);
  /** Pixels scrolled past the timeline's start. */
  scroll = $state(0);
  /** True while the whole timeline is kept in view as its length changes. */
  fitted = $state(true);
  #zoom = $state(0);
  /** True while a drag holds the scale still (see `holdZoom`). */
  #held = $state(false);

  #undo: Snapshot[] = [];
  #redo: Snapshot[] = [];
  #nextId = 1;
  #nextMedia = 1;
  /** The state before a change that's still going on (a slider being dragged). */
  #adjusting: Snapshot | null = null;
  /** The state before the assistant started on a request: all it changes is one undo step. */
  #batch: Snapshot | null = null;
  /** New clip ids, for the functions in timeline.ts. */
  readonly ids: Ids = { clip: () => this.#nextId++ };
  #noticeTimer: ReturnType<typeof setTimeout> | undefined;
  /** Small pictures of graphics, for the timeline; counts up as each arrives, to draw it. */
  #graphicStills = new WeakMap<Graphic, ImageBitmap | null>();
  graphicStillCount = $state(0);
  /** Exact frames for video clips when the timeline is zoomed in close. */
  readonly closeups = new Closeups();

  // Facts

  get fps() {
    return this.format.fps;
  }

  get hasMedia() {
    return this.media.length > 0;
  }

  /** Frames on the timeline. */
  get frames() {
    return tl.totalLength(this.clips);
  }

  /** Seconds on the timeline: the length of the finished video. */
  get duration() {
    return this.frames / this.fps;
  }

  /** The timeline frame under the playhead (the one on screen while playing). */
  get playheadFrame() {
    return clamp(Math.floor(this.playhead * this.fps + 0.001), 0, this.frames);
  }

  get videoTracks(): Track[] {
    return this.tracks.video.map((_, i) => tl.trackName('video', i + 1));
  }

  get audioTracks(): Track[] {
    return this.tracks.audio.map((_, i) => tl.trackName('audio', i + 1));
  }

  /** Video tracks that show, bottom first. */
  get shownTracks(): Track[] {
    return this.videoTracks.filter((t) => !this.isOff(t));
  }

  /** Sound tracks that are heard. */
  get heardTracks(): Track[] {
    return this.audioTracks.filter((t) => !this.isOff(t));
  }

  /** True when `track` is hidden (pictures) or muted (sound). */
  isOff(track: Track) {
    return this.#trackState(track).off;
  }

  /** True when `track`'s clips can't be changed. */
  isLocked(track: Track) {
    return this.#trackState(track).locked;
  }

  /** Every locked track. */
  get lockedTracks(): Track[] {
    return [...this.videoTracks, ...this.audioTracks].filter((t) => this.isLocked(t));
  }

  /** True when clip `id` is on a locked track (or gone). */
  #lockedClip(id: number) {
    const c = this.clips.find((x) => x.id === id);
    return !c || this.isLocked(c.track);
  }

  #trackState(track: Track): TrackState {
    const list = tl.kindOf(track) === 'video' ? this.tracks.video : this.tracks.audio;
    return list[tl.trackNumber(track) - 1] ?? OPEN;
  }

  mediaOf(id: number): Media | undefined {
    return this.media.find((m) => m.id === id);
  }

  /** True when clip `c` shows a still picture. */
  isStill(c: Clip) {
    return this.mediaOf(c.source)?.info.kind === 'image';
  }

  /** The shape of what clip `c` shows: its graphic's drawing, its text's picture, or its file's picture. */
  sizeOf(c: Clip): [number, number] {
    if (c.graphic) return [c.graphic.width, c.graphic.height];
    const { width, height } = this.format;
    if (c.text) {
      const drawn = textPicture(c.text, width, height);
      return [drawn.width, drawn.height];
    }
    const m = this.mediaOf(c.source);
    return [m?.info.width || width, m?.info.height || height];
  }

  /**
   * How big clip `c` shows at scale 1, in the frame's pixels: a picture fitted in the frame, a
   * text at its own size.
   */
  shownSize(c: Clip): [number, number] {
    const [w, h] = this.sizeOf(c);
    const fit = c.text ? 1 : Math.min(this.format.width / w, this.format.height / h);
    return [w * fit, h * fit];
  }

  /** How long a text clip is when first put on the timeline, in frames: as long as a still picture. */
  get textLength() {
    return Math.round(STILL_SECONDS * this.fps);
  }

  /** Frames in a file at the edit's rate; endless for a still picture. */
  lengthOf(m: Media) {
    if (m.info.kind === 'image') return Infinity;
    return Math.max(1, Math.round(m.info.duration * this.fps));
  }

  /** How far each clip's edges can go: all of its file, or any length of a picture or text. */
  readonly bounds: tl.Bounds = (c) => {
    const m = this.mediaOf(c.source);
    return !m || m.info.kind === 'image' ? [-Infinity, Infinity] : [0, this.lengthOf(m)];
  };

  /** Clips on the timeline: a video's picture and its sound are two. */
  get clipCount() {
    return this.clips.length;
  }

  /** Timeline frames from In up to (not including) the frame after Out, when both are set. */
  get markedRange(): [number, number] | null {
    if (this.markIn === null || this.markOut === null) return null;
    const from = Math.min(this.markIn, this.markOut);
    const to = Math.min(this.frames, Math.max(this.markIn, this.markOut) + 1);
    return to > from ? [from, to] : null;
  }

  get canDelete() {
    return this.selected.length > 0 || this.gap !== null || this.markedRange !== null;
  }

  get canExport() {
    return this.clips.length > 0;
  }

  /** The selected clips on video tracks: what the inspector places. */
  get selectedPictures(): Clip[] {
    return this.clips.filter((c) => this.selected.includes(c.id) && tl.kindOf(c.track) === 'video');
  }

  /** The selected text clips. */
  get selectedTexts(): Clip[] {
    return this.clips.filter((c) => this.selected.includes(c.id) && !!c.text);
  }

  /** The selected clips on sound tracks. */
  get selectedSounds(): Clip[] {
    return this.clips.filter((c) => this.selected.includes(c.id) && tl.kindOf(c.track) === 'audio');
  }

  /**
   * The export as the Rust side reads it: every track that shows or is heard, in seconds. Text
   * clips and graphics go as pictures drawn at the finished video's size (`texts`, `graphics`),
   * which count as sources after the files, in that order. `onProgress` hears how far drawing
   * the graphics has got, 0–1.
   */
  async exportRequest(outputPath: string, onProgress?: (done: number) => void): Promise<ExportRequest> {
    const video = this.shownTracks.map((t) => tl.onTrack(this.clips, t));
    const audio = this.heardTracks.map((t) => tl.onTrack(this.clips, t));
    const used = [...new Set([...video, ...audio].flat().filter((c) => !c.graphic && !c.text).map((c) => c.source))];
    const missing = used.map((id) => this.mediaOf(id)!).filter((m) => m.missing);
    if (missing.length) {
      const names = missing.map((m) => m.info.name).join(', ');
      throw new Error(`Find the missing ${missing.length === 1 ? 'file' : 'files'} first (${names}): press Find next to ${missing.length === 1 ? 'it' : 'each'} in Media.`);
    }
    const { width, height } = this.format;
    const styles = video.flat().flatMap((c) => (c.text ? [c.text] : []));
    await loadTextFonts(styles);
    // One picture for each different look of text: the halves of a split clip share theirs.
    const texts: string[] = [];
    const pictures = new Map<string, { index: number; w: number; h: number }>();
    const textOf = (t: TextStyle) => {
      const picture = textPicture(t, width, height);
      let entry = pictures.get(picture.url);
      if (!entry) {
        entry = { index: used.length + texts.length, w: picture.width, h: picture.height };
        texts.push(base64Of(picture));
        pictures.set(picture.url, entry);
      }
      return entry;
    };
    // Every text first: the graphics are numbered after them.
    for (const t of styles) textOf(t);
    const fps = this.fps;
    const drawn = await drawGraphics(video.flat(), this.format.width, this.format.height, fps, onProgress);
    const piece = (c: Clip): Piece => {
      const look = tl.lookOf(c);
      const [fadeIn, fadeOut] = tl.fadesOf(c, fps);
      const base = { at: c.at / fps, ...look, volume: tl.volumeOf(c), fadeIn: fadeIn / fps, fadeOut: fadeOut / fps };
      if (c.text) {
        // A text shows at its own size, and the export fits a picture in the frame first: so
        // scaled to come out the same.
        const pic = textOf(c.text);
        return { ...base, source: pic.index, start: c.start / fps, end: c.end / fps, scale: fitOf(look.scale, pic.w, pic.h, width, height) };
      }
      const g = drawn.of.get(c.id);
      // A timer is its own video, from its first frame.
      const [start, end] = g?.fromStart ? [0, c.end - c.start] : [c.start, c.end];
      return { ...base, source: g ? used.length + texts.length + g.index : used.indexOf(c.source), start: start / fps, end: end / fps };
    };
    return {
      outputPath,
      sources: used.map((id) => this.mediaOf(id)!.info.path),
      texts,
      ...this.format,
      duration: this.duration,
      video: video.map((list) => list.map(piece)),
      audio: audio.map((list) => list.map(piece)),
      graphics: drawn.graphics,
    };
  }

  // The media pool

  /**
   * Reads files into the media pool. On an empty timeline they go on it too: pictures and videos
   * one after another, songs under them from the start. With `spot`, they go there instead.
   */
  async import(paths: string[], spot: DropSpot | null = null): Promise<Media[]> {
    const added: Media[] = [];
    const failed: string[] = [];
    for (const path of paths) {
      this.loading = baseName(path);
      try {
        const info = await probeMedia(path);
        const m: Media = { id: this.#nextMedia++, info, url: mediaUrl(info.path), filmstrip: null, wave: null, still: null };
        this.media = [...this.media, m];
        added.push(m);
        this.#loadPictures(m);
      } catch (e) {
        failed.push(errorMessage(e));
      }
    }
    this.loading = null;
    if (failed.length) this.#tell(failed.join(' '), 'error');
    if (!added.length) return added;

    const empty = !this.clips.length;
    const video = added.find((m) => m.info.kind === 'video');
    if (empty && video) this.format = formatOf(video.info);
    if (spot) {
      this.#placeAll(added, spot.track, spot.frame);
    } else if (empty) {
      this.#placeAll(added, 'V1', 0);
      this.playhead = 0;
      this.fitted = true;
      this.scroll = 0;
    } else if (!failed.length) {
      const [names, it] = added.length === 1 ? [added[0].info.name, 'it'] : [`${added.length} files`, 'them'];
      this.#tell(`${names} added to Media. Drag ${it} onto the timeline, or press + to put ${it} at the playhead.`, 'info');
    }
    return added;
  }

  /** Takes file `id` out of the media pool, if no clip uses it. */
  removeMedia(id: number) {
    if (this.clips.some((c) => c.source === id)) {
      return this.#tell("It's on the timeline. Delete its clips first.", 'info');
    }
    const m = this.mediaOf(id);
    m?.filmstrip?.image.close();
    m?.still?.close();
    this.closeups.forget(id);
    this.media = this.media.filter((x) => x.id !== id);
  }

  /** Adds a graphic to the media pool, to be put on the timeline as a picture. `place`: where it goes in the frame. */
  addGraphic(graphic: Graphic, place?: Look): Media {
    const info: MediaInfo = {
      path: '',
      name: graphic.name,
      kind: 'image',
      duration: 0,
      width: graphic.width,
      height: graphic.height,
      rotation: 0,
      fps: null,
      videoCodec: null,
      hasAudio: false,
      sizeBytes: 0,
    };
    const url = graphicUrl(graphic, textAt(graphic, 0, this.fps));
    const m: Media = { id: this.#nextMedia++, info, url, filmstrip: null, wave: null, still: null, graphic, place };
    this.media = [...this.media, m];
    return m;
  }

  /** A small picture of graphic `g` for the timeline, once drawn (asking for it starts the drawing). */
  graphicStill(g: Graphic): ImageBitmap | null {
    if (this.#graphicStills.has(g)) return this.#graphicStills.get(g)!;
    this.#graphicStills.set(g, null);
    const h = 120;
    const w = Math.max(8, Math.round((h * g.width) / g.height));
    drawGraphic(g, textAt(g, 0, this.fps), Math.min(w, 1200), h)
      .then((canvas) => createImageBitmap(canvas))
      .then((bitmap) => {
        this.#graphicStills.set(g, bitmap);
        this.graphicStillCount++;
      })
      .catch(() => {});
    return null;
  }

  /** Puts file `id` at the playhead, on the lowest tracks that are free there. */
  addAtPlayhead(id: number) {
    const m = this.mediaOf(id);
    if (!m) return;
    const f = this.playheadFrame;
    const to = f + this.placedLength(m);
    const kind: Kind = m.info.kind === 'audio' ? 'audio' : 'video';
    const locked = this.lockedTracks;
    const n = tl.freeTrack(this.clips, kind, f, to, this.tracks[kind].length, locked);
    const sound = m.info.kind === 'video' && m.info.hasAudio ? tl.freeTrack(this.clips, 'audio', f, to, this.tracks.audio.length, locked) : n;
    const adding = this.#clipsFor(m, f, n, sound);
    this.#change({ clips: tl.place(this.clips, adding, this.ids) });
    this.selected = adding.map((c) => c.id);
  }

  /** Puts file `id` on the timeline at `spot`, covering what is there (a drop from the media pool). */
  placeMedia(id: number, spot: DropSpot) {
    const m = this.mediaOf(id);
    if (!m) return;
    const adding = this.#placeAll([m], spot.track, spot.frame);
    this.selected = adding.map((c) => c.id);
  }

  /**
   * Puts a text clip in ready style `name` on the timeline: at `spot` (a drop from the Text
   * card), or at the playhead on the lowest video track free there, as + does for a picture.
   */
  addText(name: PresetName, spot: DropSpot | null = null) {
    const preset = presetOf(name);
    const at = spot ? spot.frame : this.playheadFrame;
    const length = this.textLength;
    let track: Track;
    if (spot) {
      if (this.isLocked(spot.track)) return this.#tell(`${spot.track} is locked. Unlock it with the padlock on the left to put clips on it.`, 'info');
      track = spot.track;
    } else {
      track = tl.trackName('video', tl.freeTrack(this.clips, 'video', at, at + length, this.tracks.video.length, this.lockedTracks));
    }
    const clip: Clip = { id: this.#nextId++, track, source: TEXT_SOURCE, start: 0, end: length, at, look: preset.look, text: preset.style };
    this.#change({ clips: tl.place(this.clips, [clip], this.ids) });
    this.selected = [clip.id];
    if (this.playheadFrame < at || this.playheadFrame >= at + length) this.#playheadTo(at);
  }

  /** The track a text clip dropped at `spot` lands on, or the locked one that stops it. */
  textTarget(spot: DropSpot): { tracks: Track[]; blocked: Track | null } {
    return this.isLocked(spot.track) ? { tracks: [], blocked: spot.track } : { tracks: [spot.track], blocked: null };
  }

  /** The tracks file `id` would land on if dropped at `spot`, and a locked one that stops it. */
  dropTarget(id: number, spot: DropSpot): { tracks: Track[]; blocked: Track | null } {
    const m = this.mediaOf(id);
    if (!m) return { tracks: [], blocked: null };
    const land = this.#landing(m, tl.trackNumber(spot.track), spot.frame, this.clips);
    const tracks: Track[] = [];
    if (m.info.kind !== 'audio') tracks.push(tl.trackName('video', land.video));
    if (m.info.hasAudio) tracks.push(tl.trackName('audio', land.sound));
    return { tracks, blocked: land.blocked };
  }

  /**
   * Where file `m` goes when put on track number `n` from frame `at`: its picture on V`n` and its
   * sound on A`n`. When the track it is put on is locked it can't go there (`blocked`); when only
   * a video's sound track is locked, the sound goes on the lowest sound track free there.
   */
  #landing(m: Media, n: number, at: number, clips: readonly Clip[]) {
    const main = tl.trackName(m.info.kind === 'audio' ? 'audio' : 'video', n);
    if (this.isLocked(main)) return { video: n, sound: n, blocked: main };
    let sound = n;
    if (m.info.kind === 'video' && m.info.hasAudio && this.isLocked(tl.trackName('audio', n))) {
      sound = tl.freeTrack(clips, 'audio', at, at + this.placedLength(m), this.tracks.audio.length, this.lockedTracks);
    }
    return { video: n, sound, blocked: null };
  }

  /** Puts files one after another from `frame`, on track `track` (or the matching one of the other kind). */
  #placeAll(list: Media[], track: Track, frame: number): Clip[] {
    const n = tl.trackNumber(track);
    let clips = this.clips;
    let at = frame;
    const adding: Clip[] = [];
    let blocked: Track | null = null;
    for (const m of list) {
      // Songs dropped on an empty timeline go under the pictures, from the start.
      const songFirst = m.info.kind === 'audio' && !this.clips.length && track === 'V1';
      const start = songFirst ? 0 : at;
      const land = songFirst
        ? { video: n, sound: tl.freeTrack(clips, 'audio', 0, this.placedLength(m), 99, this.lockedTracks), blocked: null }
        : this.#landing(m, n, start, clips);
      if (land.blocked) {
        blocked = land.blocked;
        continue;
      }
      const made = this.#clipsFor(m, start, land.video, land.sound);
      clips = tl.place(clips, made, this.ids);
      adding.push(...made);
      if (!songFirst) at += this.placedLength(m);
    }
    if (blocked) this.#tell(`${blocked} is locked. Unlock it with the padlock on the left to put clips on it.`, 'info');
    if (adding.length) this.#change({ clips });
    return adding;
  }

  /** New clips for file `m` from timeline frame `at`: its picture on V`video`, its sound on A`sound`. */
  #clipsFor(m: Media, at: number, video: number, sound: number): Clip[] {
    const length = this.placedLength(m);
    const base = { source: m.id, start: 0, end: length, at };
    const out: Clip[] = [];
    // A graphic brings its drawing, and goes where it was made to go.
    const drawn = m.graphic ? { graphic: m.graphic, ...(m.place && !tl.isPlain(m.place) ? { look: m.place } : {}) } : {};
    if (m.info.kind !== 'audio') out.push({ id: this.#nextId++, track: tl.trackName('video', video), ...base, ...drawn });
    if (m.info.hasAudio) out.push({ id: this.#nextId++, track: tl.trackName('audio', sound), ...base });
    return out;
  }

  /** How long a file is when first put on the timeline, in frames. */
  placedLength(m: Media) {
    return m.info.kind === 'image' ? Math.round(STILL_SECONDS * this.fps) : this.lengthOf(m);
  }

  /** Pictures and sound for the timeline arrive in the background; editing works without them. */
  #loadPictures(m: Media) {
    if (m.graphic) return;
    const update = (patch: Partial<Media>) => {
      if (!this.mediaOf(m.id)) return false;
      this.media = this.media.map((x) => (x.id === m.id ? { ...x, ...patch } : x));
      return true;
    };
    if (m.info.kind === 'video') {
      videoFilmstrip(m.info.path, m.info.duration)
        .then((filmstrip) => update({ filmstrip }) || filmstrip.image.close())
        .catch(() => {});
    }
    if (m.info.kind === 'image') {
      stillOf(m.url)
        .then((still) => update({ still }) || still.close())
        .catch(() => {});
    }
    if (m.info.hasAudio) {
      audioLoudness(m.info.path)
        .then((loudness) => update({ wave: soundOf(loudness) }))
        .catch(() => {});
    }
  }

  // The project

  /** The edit as its project saves it. Reading it in an effect follows every change to the edit. */
  saved(): Edit {
    return {
      format: this.format,
      media: this.media.map((m) => ({ id: m.id, info: m.info, graphic: m.graphic, place: m.place })),
      clips: this.clips,
      tracks: this.tracks,
      markIn: this.markIn,
      markOut: this.markOut,
      nextClip: this.#nextId,
      nextMedia: this.#nextMedia,
    };
  }

  /** Where the editor is, as its project saves it (the side panel is the screen's). */
  savedView(): Omit<View, 'side'> {
    return {
      playhead: this.playhead,
      zoom: this.fitted ? 0 : this.zoom,
      fitted: this.fitted,
      scroll: this.fitted ? 0 : this.scroll,
      tool: this.tool,
      snapping: this.snapping,
    };
  }

  /**
   * Opens a saved project: its edit, looking for each file where it was (a few at a time), and
   * the view it was left in. Files not found are marked missing. Nothing to undo afterwards.
   */
  async open(edit: Edit | null, view: View | null) {
    if (edit) {
      this.format = edit.format;
      const media = await inTurns(edit.media, 4, (m) => this.#reopen(m));
      this.media = media;
      this.#nextId = edit.nextClip;
      this.#nextMedia = edit.nextMedia;
      this.#set({ clips: [...edit.clips], markIn: edit.markIn, markOut: edit.markOut, tracks: edit.tracks });
      for (const m of media) if (!m.missing) this.#loadPictures(m);
    }
    this.#undo = [];
    this.#redo = [];
    this.#syncHistory();
    if (view) {
      this.tool = view.tool;
      this.snapping = view.snapping;
      this.#playheadTo(Math.round(view.playhead * this.fps));
      this.fitted = view.fitted || !view.zoom;
      this.#zoom = view.zoom;
      this.scroll = view.scroll;
    }
  }

  /** A saved file, looked for again; probing it also lets the window show it. */
  async #reopen(m: SavedMedia): Promise<Media> {
    const kept = { id: m.id, filmstrip: null, wave: null, still: null, place: m.place };
    if (m.graphic) return { ...kept, info: m.info, url: graphicUrl(m.graphic, textAt(m.graphic, 0, this.fps)), graphic: m.graphic };
    try {
      const info = await probeMedia(m.info.path);
      return { ...kept, info, url: mediaUrl(info.path) };
    } catch {
      return { ...kept, info: m.info, url: '', missing: true };
    }
  }

  /** The files that weren't found. */
  get missing(): Media[] {
    return this.media.filter((m) => m.missing);
  }

  /**
   * Uses the file at `path` for missing file `id`, then looks in the same folder for the other
   * missing files, by name, as they have often moved together. Says how it went.
   */
  async relink(id: number, path: string) {
    const m = this.mediaOf(id);
    if (!m) return;
    let info: MediaInfo;
    try {
      info = await probeMedia(path);
    } catch (e) {
      return this.#tell(errorMessage(e), 'error');
    }
    if (info.kind !== m.info.kind) {
      const what = { video: 'a video', image: 'a picture', audio: 'a sound file' };
      return this.#tell(`${m.info.name} was ${what[m.info.kind]}, but ${info.name} is ${what[info.kind]}. Pick ${what[m.info.kind]}.`, 'error');
    }
    const short = info.kind !== 'image' && info.duration + 0.05 < m.info.duration;
    this.#found(m, info);

    const dir = dirName(path);
    let more = 0;
    for (const other of this.missing) {
      try {
        const found = await probeMedia(joinPath(dir, baseName(other.info.path)));
        if (found.kind !== other.info.kind) continue;
        this.#found(other, found);
        more++;
      } catch {
        // Not there either.
      }
    }
    const left = this.missing.length;
    const parts = [
      short ? `${info.name} is shorter than the file it replaces, so clips near its end may run past it.` : `Found ${m.info.name}.`,
      more ? `${more} more ${more === 1 ? 'was' : 'were'} in the same folder.` : '',
      left ? `${left} still missing.` : '',
    ];
    this.#tell(parts.filter(Boolean).join(' '), short ? 'error' : 'info');
  }

  #found(m: Media, info: MediaInfo) {
    const next: Media = { ...m, info, url: mediaUrl(info.path), missing: undefined };
    this.closeups.forget(m.id);
    this.media = this.media.map((x) => (x.id === m.id ? next : x));
    this.#loadPictures(next);
  }

  // Tracks

  addTrack(kind: Kind) {
    const tracks = { ...this.tracks, [kind]: [...this.tracks[kind], OPEN] };
    this.#change({ tracks });
  }

  /**
   * Takes a track away with its clips; the tracks above it move down. The last of a kind stays,
   * and so does a locked track. Returns whether it went.
   */
  removeTrack(track: Track): boolean {
    const kind = tl.kindOf(track);
    if (this.tracks[kind].length <= 1) return false;
    if (this.isLocked(track)) {
      this.#tell(`${track} is locked. Unlock it to remove it.`, 'info');
      return false;
    }
    const list = this.tracks[kind].filter((_, i) => i !== tl.trackNumber(track) - 1);
    this.#change({ clips: tl.dropTrack(this.clips, track), tracks: { ...this.tracks, [kind]: list } });
    return true;
  }

  /** Hides or shows a video track; mutes or unmutes a sound track. */
  toggleTrack(track: Track) {
    this.#setTrack(track, { off: !this.isOff(track) });
  }

  /** Locks a track, so its clips can't be changed, or unlocks it. Locking lets go of its clips. */
  toggleLock(track: Track) {
    const locked = !this.isLocked(track);
    if (locked) {
      const mine = new Set(tl.onTrack(this.clips, track).map((c) => c.id));
      if (this.selected.some((id) => mine.has(id))) this.selected = this.selected.filter((id) => !mine.has(id));
      if (this.gap?.track === track) this.gap = null;
    }
    this.#setTrack(track, { locked });
  }

  #setTrack(track: Track, change: Partial<TrackState>) {
    const kind = tl.kindOf(track);
    const i = tl.trackNumber(track) - 1;
    const list = this.tracks[kind].map((t, j) => (j === i ? { ...t, ...change } : t));
    this.#change({ tracks: { ...this.tracks, [kind]: list } });
  }

  // Undo

  snapshot(): Snapshot {
    return { clips: this.clips, markIn: this.markIn, markOut: this.markOut, tracks: this.tracks };
  }

  /** Records `before` as what undo goes back to, if anything changed since. */
  commitFrom(before: Snapshot) {
    this.tracks = fitTracks(this.tracks, this.clips);
    // While the assistant works, its changes add up to one step, recorded when it finishes.
    if (this.#batch) return;
    if (sameSnapshot(before, this.snapshot())) return;
    this.#undo.push(before);
    if (this.#undo.length > HISTORY_LIMIT) this.#undo.shift();
    this.#redo = [];
    this.#syncHistory();
  }

  /** True while the assistant works on a request. */
  get batching() {
    return this.#batch !== null;
  }

  /** Starts a run of changes that one undo takes back: the assistant's work on one request. */
  beginBatch() {
    this.#batch ??= this.snapshot();
  }

  /**
   * Ends the run: everything changed since `beginBatch` becomes one undo step. Returns what that
   * step goes back to, or null when nothing changed.
   */
  endBatch(): Snapshot | null {
    const before = this.#batch;
    if (!before) return null;
    this.#batch = null;
    this.commitFrom(before);
    return this.#undo.at(-1) === before ? before : null;
  }

  /** Whether the next undo goes back to `before`: the step that recorded it is still the last one. */
  undoesTo(before: Snapshot) {
    return this.undoCount > 0 && this.#undo.at(-1) === before;
  }

  /** Changes the edit as the assistant's tools do: `next` replaces those parts, as one undo step. */
  change(next: Partial<Snapshot>) {
    this.#change(next);
  }

  /** Moves the playhead to timeline second `t` and selects clips `ids`, to show the person something. */
  showAt(t: number | null, ids: number[] | null = null) {
    if (t !== null) this.#playheadTo(Math.round(t * this.fps));
    if (ids) this.selectMany(ids);
  }

  undo() {
    if (this.#batch) return this.#tell('The assistant is working. Press Stop first, then undo.', 'info');
    const prev = this.#undo.pop();
    if (!prev) return this.#tell('Nothing to undo.', 'info');
    this.#redo.push(this.snapshot());
    this.#apply(prev);
  }

  redo() {
    if (this.#batch) return this.#tell('The assistant is working. Press Stop first, then redo.', 'info');
    const next = this.#redo.pop();
    if (!next) return this.#tell('Nothing to redo.', 'info');
    this.#undo.push(this.snapshot());
    this.#apply(next);
  }

  #change(next: Partial<Snapshot>) {
    const before = this.snapshot();
    this.#set({ ...before, ...next });
    this.commitFrom(before);
  }

  #apply(snapshot: Snapshot) {
    this.#set(snapshot);
    this.#syncHistory();
    // A tip about the change just undone ("Ctrl+Z brings them back") no longer applies.
    if (this.notice?.tone === 'info') this.notice = null;
  }

  #set({ clips, markIn, markOut, tracks }: Snapshot) {
    this.clips = clips;
    this.markIn = markIn;
    this.markOut = markOut;
    this.tracks = fitTracks(tracks, clips);
    // What undo brings back may have gone, or be on a track it locks again.
    if (this.selected.some((id) => this.#lockedClip(id))) this.selected = this.selected.filter((id) => !this.#lockedClip(id));
    this.gap = null;
    this.playhead = Math.min(this.playhead, this.duration);
  }

  #syncHistory() {
    this.undoCount = this.#undo.length;
    this.redoCount = this.#redo.length;
  }

  // Editing

  /** Shown live while a clip is dragged; `commitFrom` records it when the drag ends. */
  showClips(clips: Clip[]) {
    this.clips = clips;
  }

  /** Splits the selected clips at the playhead, or every clip there when none are selected. */
  splitAtPlayhead() {
    this.splitAt(this.playheadFrame, this.selected.length ? this.selected : null);
  }

  /** Cuts clips `ids` (or every clip) in two at timeline frame `f`, except those on locked tracks. */
  splitAt(f: number, ids: number[] | null = null) {
    if (!this.clips.length) return;
    const chosen = ids ? this.clips.filter((c) => ids.includes(c.id)) : this.clips;
    const open = chosen.filter((c) => !this.isLocked(c.track)).map((c) => c.id);
    const next = tl.splitAt(this.clips, f, open, this.ids);
    if (next) return this.#change({ clips: next });
    const under = chosen.filter((c) => f > c.at && f < tl.clipEnd(c));
    if (under.length) this.#tell(lockedText(under.map((c) => c.track), 'cut'), 'info');
    else if (this.clips.some((c) => f > c.at && f < tl.clipEnd(c))) this.#tell("There's already a cut here.", 'info');
    else this.#tell('Move the playhead over a clip to split it.', 'info');
  }

  /** The blade: cuts just clip `id`, at timeline frame `f`. */
  bladeAt(id: number, f: number) {
    this.splitAt(f, [id]);
  }

  /**
   * Removes the selected clips, the selected gap, or the range from In to Out. With `ripple`
   * (Delete) what comes after moves back to close up; without (Backspace) a gap is left.
   * A selected gap always closes.
   */
  deleteSelected(ripple: boolean) {
    const f = this.playheadFrame;
    if (this.selected.length) {
      const ids = this.selected.filter((id) => !this.#lockedClip(id));
      const chosen = this.clips.filter((c) => ids.includes(c.id));
      const main = (chosen.find((c) => tl.kindOf(c.track) === 'video') ?? chosen[0])?.track;
      // The playhead moves back with what was after it.
      let shift = 0;
      if (ripple) {
        for (const c of chosen) {
          if (c.track === main) shift += Math.max(0, Math.min(f, tl.clipEnd(c)) - c.at);
        }
      }
      this.selected = [];
      this.#change({ clips: ripple ? tl.rippleRemove(this.clips, ids) : tl.remove(this.clips, ids) });
      this.#playheadTo(f - shift);
      return;
    }
    const gap = this.gap;
    if (gap) {
      this.#change({ clips: tl.closeGap(this.clips, gap, this.lockedTracks) });
      this.#playheadTo(f >= gap.to ? f - (gap.to - gap.from) : Math.min(f, gap.from));
      return;
    }
    const range = this.markedRange;
    if (range) {
      const [from, to] = range;
      const inside = this.clips.filter((c) => c.at < to && tl.clipEnd(c) > from);
      if (inside.length && inside.every((c) => this.isLocked(c.track))) {
        return this.#tell(lockedText(inside.map((c) => c.track), 'delete'), 'info');
      }
      this.#change({ clips: tl.removeRange(this.clips, from, to, ripple, this.ids, this.lockedTracks), markIn: null, markOut: null });
      if (ripple) this.#playheadTo(f >= to ? f - (to - from) : Math.min(f, from));
      return;
    }
    this.#tell('Select a clip or a gap, or mark In and Out (I and O), then delete.', 'info');
  }

  /** Swaps the selected clips with the clip before (-1) or after (1) them. */
  swap(direction: -1 | 1) {
    if (!this.selected.length) return this.#tell('Select a clip to move it.', 'info');
    const next = tl.swap(this.clips, this.selected, direction, this.ids);
    if (next) this.#change({ clips: next });
    else this.#tell(`There's no clip ${direction < 0 ? 'before' : 'after'} it.`, 'info');
  }

  /** Moves the selected clips `frames` along, covering what they land on. */
  nudge(frames: number) {
    if (!this.selected.length) return;
    this.#change({ clips: tl.moveOver(this.clips, this.selected, frames, this.ids).clips });
  }

  /**
   * Changes where the selected pictures sit (and their fades, or a graphic's drawing), how loud
   * the selected sound is, or the words and style of the selected text. While `done` is false (a
   * slider or the picture being dragged, words being typed) it shows at once; the change is
   * recorded for undo once it is done. `ids` picks other clips than the selected ones.
   */
  adjust(change: tl.Style, done = true, ids: number[] = this.selected) {
    ids = ids.filter((id) => !this.#lockedClip(id));
    if (!ids.length) return;
    const before = this.#adjusting ?? this.snapshot();
    const text = change.text;
    this.clips = text
      ? this.clips.map((c) => (ids.includes(c.id) && c.text ? { ...c, text: withStyle(c.text, text) } : c))
      : this.clips;
    this.clips = tl.restyle(this.clips, ids, { ...change, text: undefined });
    this.#adjusting = done ? null : before;
    if (done) this.commitFrom(before);
  }

  setMarkIn() {
    this.#change({ markIn: this.playheadFrame });
  }

  setMarkOut() {
    this.#change({ markOut: this.playheadFrame });
  }

  clearMarks(which: 'in' | 'out' | 'both' = 'both') {
    const markIn = which === 'out' ? this.markIn : null;
    const markOut = which === 'in' ? this.markOut : null;
    if (markIn !== this.markIn || markOut !== this.markOut) this.#change({ markIn, markOut });
  }

  /**
   * Selects clip `id`: instead of what was selected, added or taken away (`toggle`), or with every
   * clip between it and the last one selected on its track (`extend`).
   */
  select(id: number, mode: 'only' | 'toggle' | 'extend' = 'only') {
    const clip = this.clips.find((c) => c.id === id);
    if (!clip) return;
    if (this.isLocked(clip.track)) return this.#tell(lockedText([clip.track], 'change'), 'info');
    this.gap = null;
    if (mode === 'toggle') {
      this.selected = this.selected.includes(id) ? this.selected.filter((x) => x !== id) : [...this.selected, id];
    } else if (mode === 'extend' && this.selected.length) {
      const track = tl.onTrack(this.clips, clip.track);
      const lastId = this.selected.findLast((x) => track.some((c) => c.id === x)) ?? id;
      const [a, b] = [track.findIndex((c) => c.id === lastId), track.indexOf(clip)].sort((x, y) => x - y);
      this.selected = [...new Set([...this.selected, ...track.slice(a, b + 1).map((c) => c.id)])];
    } else {
      this.selected = [id];
    }
  }

  /** Selects clips `ids` instead of what was selected (a selection box dragged over them), leaving out locked ones. */
  selectMany(ids: number[]) {
    ids = ids.filter((id) => !this.#lockedClip(id));
    this.gap = null;
    if (ids.length !== this.selected.length || ids.some((x, i) => x !== this.selected[i])) this.selected = ids;
  }

  selectGap(gap: Gap) {
    this.selected = [];
    this.gap = this.isLocked(gap.track) ? null : gap;
  }

  /** Selects every clip that isn't on a locked track. */
  selectAll() {
    this.gap = null;
    this.selected = this.clips.filter((c) => !this.isLocked(c.track)).map((c) => c.id);
  }

  clearSelection() {
    if (this.selected.length) this.selected = [];
    this.gap = null;
  }

  /** The cut nearest before (-1) or after (1) the playhead, as a timeline frame. */
  editPoint(direction: -1 | 1): number | null {
    const f = this.playheadFrame;
    const points = tl.edges(this.clips);
    if (direction < 0) return points.findLast((p) => p < f) ?? null;
    return points.find((p) => p > f) ?? null;
  }

  #playheadTo(frame: number) {
    this.playhead = clamp(frame, 0, this.frames) / this.fps;
  }

  // The view

  /** Pixels per second when the whole timeline fits in view. */
  get fitZoom() {
    const room = Math.max(200, this.viewWidth) - PAD_START - PAD_END;
    return room / Math.max(this.duration, 1 / this.fps);
  }

  get maxZoom() {
    return Math.max(this.fitZoom, this.fps * MAX_FRAME_WIDTH);
  }

  /** Pixels per second of timeline. */
  get zoom() {
    if (this.#held) return this.#zoom;
    return this.fitted ? this.fitZoom : clamp(this.#zoom, this.fitZoom, this.maxZoom);
  }

  get contentWidth() {
    return PAD_START + this.duration * this.zoom + PAD_END;
  }

  get maxScroll() {
    return Math.max(0, this.contentWidth - this.viewWidth);
  }

  /** Where timeline second `t` is drawn, in pixels from the left of the visible timeline. */
  xOf(t: number) {
    return PAD_START + t * this.zoom - this.scroll;
  }

  /** The timeline second at pixel `x` of the visible timeline. */
  timeAt(x: number) {
    return (x + this.scroll - PAD_START) / this.zoom;
  }

  /** The timeline frame nearest pixel `x`, kept on the timeline. */
  frameAt(x: number) {
    return clamp(Math.round(this.timeAt(x) * this.fps), 0, this.frames);
  }

  setScroll(px: number) {
    this.scroll = clamp(px, 0, this.maxScroll);
  }

  /** Zooms to `pixelsPerSecond`, keeping the moment at pixel `anchorX` (the playhead by default) still. */
  zoomTo(pixelsPerSecond: number, anchorX = this.#zoomAnchor()) {
    const t = this.timeAt(anchorX);
    const next = clamp(pixelsPerSecond, this.fitZoom, this.maxZoom);
    this.#zoom = next;
    this.fitted = next <= this.fitZoom * 1.0001;
    this.setScroll(PAD_START + t * this.zoom - anchorX);
  }

  zoomBy(factor: number, anchorX?: number) {
    this.zoomTo(this.zoom * factor, anchorX);
  }

  zoomIn() {
    this.zoomBy(ZOOM_STEP);
  }

  zoomOut() {
    this.zoomBy(1 / ZOOM_STEP);
  }

  zoomToFit() {
    this.fitted = true;
    this.scroll = 0;
  }

  /**
   * Keeps the scale still while something is dragged: as the timeline grows or shrinks, it would
   * otherwise rescale under the pointer (to fit, or to stay at least as wide as the view).
   * Returns a function that lets it go again.
   */
  holdZoom(): () => void {
    this.#zoom = this.zoom;
    this.#held = true;
    return () => {
      this.#held = false;
      if (this.fitted) this.scroll = 0;
      else this.#zoom = clamp(this.#zoom, this.fitZoom, this.maxZoom);
    };
  }

  #zoomAnchor() {
    const x = this.xOf(this.playhead);
    return x >= 0 && x <= this.viewWidth ? x : this.viewWidth / 2;
  }

  // Messages

  /** Shows a message. Tips go away by themselves; errors stay until dismissed. */
  tell(text: string, tone: Notice['tone'] = 'info') {
    this.#tell(text, tone);
  }

  #tell(text: string, tone: Notice['tone']) {
    clearTimeout(this.#noticeTimer);
    this.notice = { text, tone };
    if (tone === 'info') this.#noticeTimer = setTimeout(() => (this.notice = null), 4500);
  }
}

/** Why clips on `tracks` were left alone: "V1 is locked…", or "V1 and A1 are locked…". */
function lockedText(tracks: readonly Track[], doing: 'cut' | 'delete' | 'change'): string {
  const names = [...new Set(tracks)];
  const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  const one = names.length === 1;
  const what = doing === 'delete' ? 'delete there' : `${doing} ${one ? 'its' : 'their'} clips`;
  return `${list} ${one ? 'is' : 'are'} locked. Unlock ${one ? 'it' : 'them'} with the padlock on the left to ${what}.`;
}

/** The frame of an edit made from video `info`: its size (even) and frame rate. */
function formatOf(info: MediaInfo): Format {
  const even = (x: number) => Math.max(2, Math.floor(x / 2) * 2);
  const fps = info.fps && info.fps >= 1 && info.fps <= 300 ? info.fps : DEFAULT_FORMAT.fps;
  if (info.width < 2 || info.height < 2) return { ...DEFAULT_FORMAT, fps };
  return { width: even(info.width), height: even(info.height), fps };
}

/** `tracks`, with enough of each kind for every clip (and at least one). */
function fitTracks(tracks: Tracks, clips: readonly Clip[]): Tracks {
  let video = Math.max(1, tracks.video.length);
  let audio = Math.max(1, tracks.audio.length);
  for (const c of clips) {
    if (tl.kindOf(c.track) === 'video') video = Math.max(video, tl.trackNumber(c.track));
    else audio = Math.max(audio, tl.trackNumber(c.track));
  }
  if (video === tracks.video.length && audio === tracks.audio.length) return tracks;
  const grow = (list: readonly TrackState[], n: number) => [...list, ...Array<TrackState>(n - list.length).fill(OPEN)];
  return { video: grow(tracks.video, video), audio: grow(tracks.audio, audio) };
}

/** A small copy of a still picture, to draw on the timeline. */
async function stillOf(url: string): Promise<ImageBitmap> {
  const img = new Image();
  img.src = url;
  await img.decode();
  const height = Math.min(120, img.naturalHeight || 120);
  return createImageBitmap(img, { resizeHeight: height, resizeQuality: 'medium' });
}

function sameClip(a: Clip, b: Clip) {
  const [p, q] = [tl.lookOf(a), tl.lookOf(b)];
  return (
    a.id === b.id &&
    a.track === b.track &&
    a.source === b.source &&
    a.start === b.start &&
    a.end === b.end &&
    a.at === b.at &&
    p.x === q.x &&
    p.y === q.y &&
    p.scale === q.scale &&
    p.opacity === q.opacity &&
    tl.volumeOf(a) === tl.volumeOf(b) &&
    (a.fadeIn ?? 0) === (b.fadeIn ?? 0) &&
    (a.fadeOut ?? 0) === (b.fadeOut ?? 0) &&
    a.graphic === b.graphic &&
    sameText(a.text, b.text)
  );
}

function sameSnapshot(a: Snapshot, b: Snapshot) {
  if (a.markIn !== b.markIn || a.markOut !== b.markOut || a.clips.length !== b.clips.length) return false;
  const sameList = (x: readonly TrackState[], y: readonly TrackState[]) =>
    x.length === y.length && x.every((t, i) => t.off === y[i].off && t.locked === y[i].locked);
  if (!sameList(a.tracks.video, b.tracks.video) || !sameList(a.tracks.audio, b.tracks.audio)) return false;
  return a.clips.every((c, i) => sameClip(c, b.clips[i]));
}

/** `fn` on each of `items`, `width` at a time, the answers in order. */
async function inTurns<T, R>(items: readonly T[], width: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, worker));
  return out;
}
