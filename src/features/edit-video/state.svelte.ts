// Everything the Edit video screen knows, and the rules for changing it. Components read and
// write this; the edit itself is plain data changed by the functions in timeline.ts, and every
// change can be undone.
import { errorMessage } from '$lib/core/errors';
import { baseName } from '$lib/core/files';
import { clamp } from '$lib/core/format';
import {
  audioWaveform,
  probeMedia,
  videoFilmstrip,
  type Filmstrip,
  type MediaInfo,
  type Waveform,
} from '$lib/core/media';
import * as tl from './timeline';
import type { Clip } from './timeline';

/** Frame rate assumed when a video doesn't say what it has (as in Rust's plan.rs). */
const DEFAULT_FPS = 30;
/** Space before the timeline's start and after its end, in pixels. */
export const PAD_START = 14;
export const PAD_END = 48;
/** Most zoomed in: pixels per frame. */
const MAX_FRAME_WIDTH = 32;
const HISTORY_LIMIT = 300;

export type Tool = 'select' | 'blade';

export interface Notice {
  text: string;
  tone: 'error' | 'info';
}

/** What undo brings back. */
export interface Snapshot {
  clips: Clip[];
  markIn: number | null;
  markOut: number | null;
}

export class EditVideoState {
  // The video
  source = $state.raw<MediaInfo | null>(null);
  /** Name of a file being opened. */
  loading = $state<string | null>(null);
  filmstrip = $state.raw<Filmstrip | null>(null);
  wave = $state.raw<Waveform | null>(null);
  notice = $state<Notice | null>(null);

  // The edit
  clips = $state.raw<Clip[]>([]);
  /** Timeline frames of the In and Out marks. Delete removes from In up to and including Out. */
  markIn = $state<number | null>(null);
  markOut = $state<number | null>(null);
  /** Ids of the selected clips. */
  selected = $state.raw<number[]>([]);
  tool = $state<Tool>('select');
  snapping = $state(true);
  undoCount = $state(0);
  redoCount = $state(0);

  // Playback
  /** Seconds into the timeline. On a frame while stopped. */
  playhead = $state(0);
  playing = $state(false);
  /** A source frame to show instead of the playhead's while a clip's edge is dragged. */
  peek = $state<number | null>(null);

  // View
  /** Width of the visible part of the timeline, in pixels. */
  viewWidth = $state(0);
  /** Pixels scrolled past the timeline's start. */
  scroll = $state(0);
  /** True while the whole timeline is kept in view as its length changes. */
  fitted = $state(true);
  #zoom = $state(0);

  #undo: Snapshot[] = [];
  #redo: Snapshot[] = [];
  #nextId = 1;
  #openRequest = 0;
  #noticeTimer: ReturnType<typeof setTimeout> | undefined;

  // Facts

  get fps() {
    const f = this.source?.fps;
    return f && f >= 1 && f <= 300 ? f : DEFAULT_FPS;
  }

  /** Frames in the original video. */
  get sourceFrames() {
    return this.source ? Math.max(1, Math.round(this.source.duration * this.fps)) : 0;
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

  /** The source frame the viewer shows while stopped. */
  get shownFrame() {
    return this.peek ?? tl.sourceFrameAt(this.clips, this.playheadFrame);
  }

  /** Timeline frames from In up to (not including) the frame after Out, when both are set. */
  get markedRange(): [number, number] | null {
    if (this.markIn === null || this.markOut === null) return null;
    const from = Math.min(this.markIn, this.markOut);
    const to = Math.min(this.frames, Math.max(this.markIn, this.markOut) + 1);
    return to > from ? [from, to] : null;
  }

  get canDelete() {
    return this.selected.length > 0 || this.markedRange !== null;
  }

  get canExport() {
    return !!this.source && this.clips.length > 0;
  }

  /** The clips as parts of the video in seconds, for the export. */
  get keptParts() {
    const fps = this.fps;
    return this.clips.map((c) => ({ start: c.start / fps, end: c.end / fps }));
  }

  // Opening a video

  async open(path: string) {
    const request = ++this.#openRequest;
    this.loading = baseName(path);
    this.notice = null;
    try {
      const info = await probeMedia(path);
      if (request !== this.#openRequest) return;
      if (info.kind !== 'video') {
        const what = info.kind === 'image' ? 'a picture' : 'only sound';
        throw new Error(`${info.name} is ${what}. Choose a video to edit.`);
      }
      this.#start(info, request);
    } catch (e) {
      if (request === this.#openRequest) this.#tell(errorMessage(e), 'error');
    } finally {
      if (request === this.#openRequest) this.loading = null;
    }
  }

  /** A fresh timeline holding the whole video as one clip. */
  #start(info: MediaInfo, request: number) {
    this.source = info;
    this.filmstrip?.image.close();
    this.filmstrip = null;
    this.wave = null;
    this.#nextId = 1;
    this.clips = [{ id: this.#nextId++, start: 0, end: this.sourceFrames }];
    this.markIn = this.markOut = this.peek = null;
    this.selected = [];
    this.#undo = [];
    this.#redo = [];
    this.#syncHistory();
    this.playhead = 0;
    this.scroll = 0;
    this.fitted = true;
    this.tool = 'select';

    // Pictures and sound for the timeline arrive in the background; editing works without them.
    videoFilmstrip(info.path, info.duration)
      .then((strip) => {
        if (request === this.#openRequest) this.filmstrip = strip;
        else strip.image.close();
      })
      .catch(() => {});
    if (info.hasAudio) {
      const bins = clamp(Math.ceil(info.duration * 30), 1600, 20000);
      audioWaveform(info.path, bins)
        .then((wave) => {
          if (request === this.#openRequest) this.wave = wave;
        })
        .catch(() => {});
    }
  }

  // Undo

  snapshot(): Snapshot {
    return { clips: this.clips, markIn: this.markIn, markOut: this.markOut };
  }

  /** Records `before` as what undo goes back to, if anything changed since. */
  commitFrom(before: Snapshot) {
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
  }

  #set({ clips, markIn, markOut }: Snapshot) {
    this.clips = clips;
    this.markIn = markIn;
    this.markOut = markOut;
    const ids = new Set(clips.map((c) => c.id));
    if (this.selected.some((id) => !ids.has(id))) this.selected = this.selected.filter((id) => ids.has(id));
    this.playhead = Math.min(this.playhead, this.duration);
  }

  #syncHistory() {
    this.undoCount = this.#undo.length;
    this.redoCount = this.#redo.length;
  }

  // Editing

  /** Shown live while a clip's edge is dragged; `commitFrom` records it when the drag ends. */
  showClips(clips: Clip[]) {
    this.clips = clips;
  }

  splitAtPlayhead() {
    this.splitAt(this.playheadFrame);
  }

  /** Cuts the clip under timeline frame `f` in two. */
  splitAt(f: number) {
    if (!this.clips.length) return;
    const next = tl.splitAt(this.clips, f, () => this.#nextId++);
    if (next) this.#change({ clips: next });
    else if (f <= 0 || f >= this.frames) this.#tell('Move the playhead over a clip to split it.', 'info');
    else this.#tell("There's already a cut here.", 'info');
  }

  /** Removes the selected clips or, with none selected, the range from In to Out. The timeline closes up. */
  deleteSelected() {
    const f = this.playheadFrame;
    if (this.selected.length) {
      // The playhead moves back with the material after it.
      const e = tl.edges(this.clips);
      let shift = 0;
      this.clips.forEach((c, i) => {
        if (!this.selected.includes(c.id)) return;
        if (e[i + 1] <= f) shift += e[i + 1] - e[i];
        else if (e[i] < f) shift += f - e[i];
      });
      const clips = tl.removeClips(this.clips, this.selected);
      this.selected = [];
      this.#change({ clips });
      this.#playheadTo(f - shift);
      return;
    }
    const range = this.markedRange;
    if (range) {
      const [from, to] = range;
      this.#change({ clips: tl.removeRange(this.clips, from, to, () => this.#nextId++), markIn: null, markOut: null });
      this.#playheadTo(f >= to ? f - (to - from) : Math.min(f, from));
      return;
    }
    this.#tell('Select a clip, or mark In and Out (I and O), then press Delete.', 'info');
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

  /** Selects a clip: alone, added or removed (`toggle`), or with every clip between it and the last selected (`extend`). */
  select(id: number, mode: 'only' | 'toggle' | 'extend' = 'only') {
    if (mode === 'toggle') {
      this.selected = this.selected.includes(id) ? this.selected.filter((x) => x !== id) : [...this.selected, id];
    } else if (mode === 'extend' && this.selected.length) {
      const index = (clipId: number) => this.clips.findIndex((c) => c.id === clipId);
      const [a, b] = [index(this.selected[this.selected.length - 1]), index(id)].sort((x, y) => x - y);
      const between = this.clips.slice(a, b + 1).map((c) => c.id);
      this.selected = [...new Set([...this.selected, ...between])];
    } else {
      this.selected = [id];
    }
  }

  selectAll() {
    this.selected = this.clips.map((c) => c.id);
  }

  clearSelection() {
    if (this.selected.length) this.selected = [];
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
   * Keeps the scale still while something is dragged: when fitting, the timeline would otherwise
   * rescale under the pointer as a clip grows or shrinks. Returns a function that lets it fit again.
   */
  holdZoom(): () => void {
    if (!this.fitted) return () => {};
    this.#zoom = this.fitZoom;
    this.fitted = false;
    return () => {
      this.fitted = true;
      this.scroll = 0;
    };
  }

  #zoomAnchor() {
    const x = this.xOf(this.playhead);
    return x >= 0 && x <= this.viewWidth ? x : this.viewWidth / 2;
  }

  // Messages

  /** Shows a message. Tips go away by themselves; errors stay until dismissed. */
  #tell(text: string, tone: Notice['tone']) {
    clearTimeout(this.#noticeTimer);
    this.notice = { text, tone };
    if (tone === 'info') this.#noticeTimer = setTimeout(() => (this.notice = null), 3500);
  }
}

function sameSnapshot(a: Snapshot, b: Snapshot) {
  if (a.markIn !== b.markIn || a.markOut !== b.markOut || a.clips.length !== b.clips.length) return false;
  return a.clips.every((c, i) => c.id === b.clips[i].id && c.start === b.clips[i].start && c.end === b.clips[i].end);
}
