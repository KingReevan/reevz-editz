// Everything the Edit video screen knows, and the rules for changing it. Components read and
// write this; the edit itself is plain data changed by the functions in timeline.ts, and every
// change to it can be undone.
//
// Files are imported into the media pool, then put on the timeline's tracks: pictures (videos
// and still images) on video tracks, where higher tracks cover lower ones, and sound on sound
// tracks, which are all heard together. The first video sets the size and frame rate of the edit.
//
// Clicking a clip selects it with the clip linked to it (its sound or picture); Alt+click takes
// just the one. What is selected is what gets deleted, moved, swapped, unlinked or restyled.
import { errorMessage } from '$lib/core/errors';
import { baseName } from '$lib/core/files';
import { clamp } from '$lib/core/format';
import {
  audioWaveform,
  mediaUrl,
  probeMedia,
  videoFilmstrip,
  type Filmstrip,
  type MediaInfo,
  type Waveform,
} from '$lib/core/media';
import type { ExportRequest, Piece } from './api';
import * as tl from './timeline';
import type { Clip, Gap, Ids, Kind, Look, Track } from './timeline';

/** Frame rate and size of an edit that has no video to take them from (as in Rust's plan.rs). */
const DEFAULT_FORMAT: Format = { width: 1920, height: 1080, fps: 30 };
/** How long a still picture shows when it's put on the timeline. */
const STILL_SECONDS = 5;
/** Space before the timeline's start and after its end, in pixels. */
export const PAD_START = 14;
export const PAD_END = 48;
/** Most zoomed in: pixels per frame. */
const MAX_FRAME_WIDTH = 32;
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
  readonly wave: Waveform | null;
  /** A still picture, small, for its clips on the timeline. */
  readonly still: ImageBitmap | null;
}

/** The finished video's frame. */
export interface Format {
  readonly width: number;
  readonly height: number;
  readonly fps: number;
}

/** One entry per track (V1 or A1 first): true where it's turned off (hidden, or muted). */
export interface Tracks {
  readonly video: readonly boolean[];
  readonly audio: readonly boolean[];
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
  format = $state.raw<Format>(DEFAULT_FORMAT);
  notice = $state<Notice | null>(null);

  // The edit
  clips = $state.raw<Clip[]>([]);
  /** Timeline frames of the In and Out marks. Delete removes from In up to and including Out. */
  markIn = $state<number | null>(null);
  markOut = $state<number | null>(null);
  tracks = $state.raw<Tracks>({ video: [false], audio: [false] });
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
  /** Where it would land on the timeline (set by the timeline while the pointer is over it). */
  dropSpot = $state.raw<DropSpot | null>(null);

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
  #nextLink = 1;
  #nextMedia = 1;
  /** The state before a change that's still going on (a slider being dragged). */
  #adjusting: Snapshot | null = null;
  /** New clip ids and link numbers, for the functions in timeline.ts. */
  readonly ids: Ids = { clip: () => this.#nextId++, link: () => this.#nextLink++ };
  #noticeTimer: ReturnType<typeof setTimeout> | undefined;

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
    const list = tl.kindOf(track) === 'video' ? this.tracks.video : this.tracks.audio;
    return list[tl.trackNumber(track) - 1] ?? false;
  }

  mediaOf(id: number): Media | undefined {
    return this.media.find((m) => m.id === id);
  }

  /** True when clip `c` shows a still picture. */
  isStill(c: Clip) {
    return this.mediaOf(c.source)?.info.kind === 'image';
  }

  /** Frames in a file at the edit's rate; endless for a still picture. */
  lengthOf(m: Media) {
    if (m.info.kind === 'image') return Infinity;
    return Math.max(1, Math.round(m.info.duration * this.fps));
  }

  /** How far each clip's edges can go: all of its file, or any length of a picture. */
  readonly bounds: tl.Bounds = (c) => {
    const m = this.mediaOf(c.source);
    return !m || m.info.kind === 'image' ? [-Infinity, Infinity] : [0, this.lengthOf(m)];
  };

  /** Clips on the timeline, counting a video clip and its sound as one. */
  get clipCount() {
    return new Set(this.clips.map((c) => c.link)).size;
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

  /** What Link/Unlink would do to the selection, if anything. */
  get linkAction(): 'link' | 'unlink' | null {
    const chosen = this.clips.filter((c) => this.selected.includes(c.id));
    if (chosen.some((c) => tl.partner(this.clips, c))) return 'unlink';
    return chosen.length === 2 && tl.kindOf(chosen[0].track) !== tl.kindOf(chosen[1].track) ? 'link' : null;
  }

  /** The selected clips on video tracks: what the inspector places. */
  get selectedPictures(): Clip[] {
    return this.clips.filter((c) => this.selected.includes(c.id) && tl.kindOf(c.track) === 'video');
  }

  /** The selected clips on sound tracks. */
  get selectedSounds(): Clip[] {
    return this.clips.filter((c) => this.selected.includes(c.id) && tl.kindOf(c.track) === 'audio');
  }

  /** The export as the Rust side reads it: every track that shows or is heard, in seconds. */
  exportRequest(outputPath: string): ExportRequest {
    const video = this.shownTracks.map((t) => tl.onTrack(this.clips, t));
    const audio = this.heardTracks.map((t) => tl.onTrack(this.clips, t));
    const used = [...new Set([...video, ...audio].flat().map((c) => c.source))];
    const fps = this.fps;
    const piece = (c: Clip): Piece => {
      const look = tl.lookOf(c);
      return {
        source: used.indexOf(c.source),
        at: c.at / fps,
        start: c.start / fps,
        end: c.end / fps,
        ...look,
        volume: tl.volumeOf(c),
      };
    };
    return {
      outputPath,
      sources: used.map((id) => this.mediaOf(id)!.info.path),
      ...this.format,
      duration: this.duration,
      video: video.map((list) => list.map(piece)),
      audio: audio.map((list) => list.map(piece)),
    };
  }

  // The media pool

  /**
   * Reads files into the media pool. On an empty timeline they go on it too: pictures and videos
   * one after another, songs under them from the start. With `spot`, they go there instead.
   */
  async import(paths: string[], spot: DropSpot | null = null) {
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
    if (!added.length) return;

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
  }

  /** Takes file `id` out of the media pool, if no clip uses it. */
  removeMedia(id: number) {
    if (this.clips.some((c) => c.source === id)) {
      return this.#tell("It's on the timeline. Delete its clips first.", 'info');
    }
    const m = this.mediaOf(id);
    m?.filmstrip?.image.close();
    m?.still?.close();
    this.media = this.media.filter((x) => x.id !== id);
  }

  /** Puts file `id` at the playhead, on the lowest tracks that are free there. */
  addAtPlayhead(id: number) {
    const m = this.mediaOf(id);
    if (!m) return;
    const f = this.playheadFrame;
    const to = f + this.placedLength(m);
    const kind: Kind = m.info.kind === 'audio' ? 'audio' : 'video';
    const n = tl.freeTrack(this.clips, kind, f, to, kind === 'video' ? this.tracks.video.length : this.tracks.audio.length);
    const sound = m.info.kind === 'video' && m.info.hasAudio ? tl.freeTrack(this.clips, 'audio', f, to, this.tracks.audio.length) : n;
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

  /** Puts files one after another from `frame`, on track `track` (or the matching one of the other kind). */
  #placeAll(list: Media[], track: Track, frame: number): Clip[] {
    const n = tl.trackNumber(track);
    let clips = this.clips;
    let at = frame;
    const adding: Clip[] = [];
    for (const m of list) {
      // Songs dropped on an empty timeline go under the pictures, from the start.
      const songFirst = m.info.kind === 'audio' && !this.clips.length && track === 'V1';
      const start = songFirst ? 0 : at;
      const sound = songFirst ? tl.freeTrack(clips, 'audio', 0, this.placedLength(m), 99) : n;
      const made = this.#clipsFor(m, start, n, sound);
      clips = tl.place(clips, made, this.ids);
      adding.push(...made);
      if (!songFirst) at += this.placedLength(m);
    }
    this.#change({ clips });
    return adding;
  }

  /** New clips for file `m` from timeline frame `at`: its picture on V`video`, its sound on A`sound`. */
  #clipsFor(m: Media, at: number, video: number, sound: number): Clip[] {
    const length = this.placedLength(m);
    const link = this.#nextLink++;
    const base = { source: m.id, start: 0, end: length, at, link };
    const out: Clip[] = [];
    if (m.info.kind !== 'audio') out.push({ id: this.#nextId++, track: tl.trackName('video', video), ...base });
    if (m.info.hasAudio) out.push({ id: this.#nextId++, track: tl.trackName('audio', sound), ...base });
    return out;
  }

  /** How long a file is when first put on the timeline, in frames. */
  placedLength(m: Media) {
    return m.info.kind === 'image' ? Math.round(STILL_SECONDS * this.fps) : this.lengthOf(m);
  }

  /** Pictures and sound for the timeline arrive in the background; editing works without them. */
  #loadPictures(m: Media) {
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
      const bins = clamp(Math.ceil(m.info.duration * 30), 1600, 20000);
      audioWaveform(m.info.path, bins)
        .then((wave) => update({ wave }))
        .catch(() => {});
    }
  }

  // Tracks

  addTrack(kind: Kind) {
    const tracks = { ...this.tracks, [kind]: [...this.tracks[kind], false] };
    this.#change({ tracks });
  }

  /** Takes a track away with its clips; the tracks above it move down. The last of a kind stays. */
  removeTrack(track: Track) {
    const kind = tl.kindOf(track);
    if (this.tracks[kind].length <= 1) return;
    const list = this.tracks[kind].filter((_, i) => i !== tl.trackNumber(track) - 1);
    this.#change({ clips: tl.dropTrack(this.clips, track), tracks: { ...this.tracks, [kind]: list } });
  }

  /** Hides or shows a video track; mutes or unmutes a sound track. */
  toggleTrack(track: Track) {
    const kind = tl.kindOf(track);
    const i = tl.trackNumber(track) - 1;
    const list = this.tracks[kind].map((off, j) => (j === i ? !off : off));
    this.#change({ tracks: { ...this.tracks, [kind]: list } });
  }

  // Undo

  snapshot(): Snapshot {
    return { clips: this.clips, markIn: this.markIn, markOut: this.markOut, tracks: this.tracks };
  }

  /** Records `before` as what undo goes back to, if anything changed since. */
  commitFrom(before: Snapshot) {
    this.tracks = fitTracks(this.tracks, this.clips);
    if (sameSnapshot(before, this.snapshot())) return;
    this.#undo.push(before);
    if (this.#undo.length > HISTORY_LIMIT) this.#undo.shift();
    this.#redo = [];
    this.#syncHistory();
  }

  undo() {
    const prev = this.#undo.pop();
    if (!prev) return this.#tell('Nothing to undo.', 'info');
    this.#redo.push(this.snapshot());
    this.#apply(prev);
  }

  redo() {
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
    const ids = new Set(clips.map((c) => c.id));
    if (this.selected.some((id) => !ids.has(id))) this.selected = this.selected.filter((id) => ids.has(id));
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
    const ids = this.selected.length ? tl.withLinks(this.clips, this.selected) : null;
    this.splitAt(this.playheadFrame, ids);
  }

  /** Cuts clips `ids` (or every clip) in two at timeline frame `f`. */
  splitAt(f: number, ids: number[] | null = null) {
    if (!this.clips.length) return;
    const next = tl.splitAt(this.clips, f, ids, this.ids);
    if (next) this.#change({ clips: next });
    else if (this.clips.some((c) => f > c.at && f < tl.clipEnd(c))) this.#tell("There's already a cut here.", 'info');
    else this.#tell('Move the playhead over a clip to split it.', 'info');
  }

  /** The blade: cuts clip `id` and, unless `alone`, the clip linked to it. */
  bladeAt(id: number, f: number, alone = false) {
    this.splitAt(f, alone ? [id] : tl.withLinks(this.clips, [id]));
  }

  /**
   * Removes the selected clips, the selected gap, or the range from In to Out. With `ripple`
   * (Delete) what comes after moves back to close up; without (Backspace) a gap is left.
   * A selected gap always closes.
   */
  deleteSelected(ripple: boolean) {
    const f = this.playheadFrame;
    if (this.selected.length) {
      const ids = this.selected;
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
      this.#change({ clips: tl.closeGap(this.clips, gap) });
      this.#playheadTo(f >= gap.to ? f - (gap.to - gap.from) : Math.min(f, gap.from));
      return;
    }
    const range = this.markedRange;
    if (range) {
      const [from, to] = range;
      this.#change({ clips: tl.removeRange(this.clips, from, to, ripple, this.ids), markIn: null, markOut: null });
      if (ripple) this.#playheadTo(f >= to ? f - (to - from) : Math.min(f, from));
      return;
    }
    this.#tell('Select a clip or a gap, or mark In and Out (I and O), then delete.', 'info');
  }

  /** Unlinks the selected clips from their partners, or links a selected picture clip and sound clip. */
  toggleLink() {
    const action = this.linkAction;
    if (action === 'unlink') {
      this.#change({ clips: tl.unlink(this.clips, this.selected, this.ids) });
    } else if (action === 'link') {
      this.#change({ clips: tl.link(this.clips, this.selected, this.ids)! });
    } else {
      this.#tell('Select a clip to unlink its sound, or a picture clip and a sound clip to link.', 'info');
    }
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
   * Changes where the selected pictures sit, or how loud the selected sound is. While `done` is
   * false (a slider or the picture being dragged) it shows at once; the change is recorded for
   * undo once it is done. `ids` picks other clips than the selected ones.
   */
  adjust(change: { look?: Partial<Look>; volume?: number }, done = true, ids: number[] = this.selected) {
    if (!ids.length) return;
    const before = this.#adjusting ?? this.snapshot();
    this.clips = tl.restyle(this.clips, ids, change);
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
   * Selects clip `id` with the clip linked to it (just the one when `alone`): instead of what was
   * selected, added or taken away (`toggle`), or with every clip between it and the last one
   * selected on its track (`extend`).
   */
  select(id: number, mode: 'only' | 'toggle' | 'extend' = 'only', alone = false) {
    const group = alone ? [id] : tl.withLinks(this.clips, [id]);
    this.gap = null;
    if (mode === 'toggle') {
      this.selected = this.selected.includes(id)
        ? this.selected.filter((x) => !group.includes(x))
        : [...new Set([...this.selected, ...group])];
    } else if (mode === 'extend' && this.selected.length) {
      const clip = this.clips.find((c) => c.id === id)!;
      const track = tl.onTrack(this.clips, clip.track);
      const lastId = this.selected.findLast((x) => track.some((c) => c.id === x)) ?? id;
      const [a, b] = [track.findIndex((c) => c.id === lastId), track.indexOf(clip)].sort((x, y) => x - y);
      const between = track.slice(a, b + 1).map((c) => c.id);
      this.selected = [...new Set([...this.selected, ...(alone ? between : tl.withLinks(this.clips, between))])];
    } else {
      this.selected = group;
    }
  }

  selectGap(gap: Gap) {
    this.selected = [];
    this.gap = gap;
  }

  selectAll() {
    this.gap = null;
    this.selected = this.clips.map((c) => c.id);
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
  const grow = (list: readonly boolean[], n: number) => [...list, ...Array<boolean>(n - list.length).fill(false)];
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
    a.link === b.link &&
    p.x === q.x &&
    p.y === q.y &&
    p.scale === q.scale &&
    p.opacity === q.opacity &&
    tl.volumeOf(a) === tl.volumeOf(b)
  );
}

function sameSnapshot(a: Snapshot, b: Snapshot) {
  if (a.markIn !== b.markIn || a.markOut !== b.markOut || a.clips.length !== b.clips.length) return false;
  const sameList = (x: readonly boolean[], y: readonly boolean[]) => x.length === y.length && x.every((v, i) => v === y[i]);
  if (!sameList(a.tracks.video, b.tracks.video) || !sameList(a.tracks.audio, b.tracks.audio)) return false;
  return a.clips.every((c, i) => sameClip(c, b.clips[i]));
}
