// Everything the Counter overlay screen knows, and the rules for changing it. Components read
// and write this; the rules themselves are in counter.ts.
//
// The counter's look is kept between sessions, and so are each video's marks (for the last few
// videos), so a long count isn't lost if the app closes.
import { errorMessage } from '$lib/core/errors';
import { baseName, fileGroup } from '$lib/core/files';
import { probeMedia, type MediaInfo } from '$lib/core/media';
import { Badge } from './badge';
import { addMark, cleanLook, cleanMarks, countAt, lastMarkBy, type Box, type CounterLook } from './counter';

const LOOK_KEY = 'reevz.counterOverlay.look';
const MARKS_KEY = 'reevz.counterOverlay.marks';
/** How many videos' marks are kept. */
const KEEP_VIDEOS = 20;
const UNDO_STEPS = 200;

export interface Notice {
  text: string;
  tone: 'error' | 'info';
}

type SavedMarks = Record<string, { size: number; marks: number[]; at: number }>;

function read<T>(key: string): T | null {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null') as T | null;
  } catch {
    return null;
  }
}

function write(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage full or blocked: the marks just aren't kept.
  }
}

export class CounterOverlayState {
  video = $state<MediaInfo | null>(null);
  /** The name of a file being read right now. */
  loading = $state<string | null>(null);
  notice = $state<Notice | null>(null);

  look = $state<CounterLook>(cleanLook(read<Partial<CounterLook>>(LOOK_KEY)));
  /** Times of the frames the count goes up on, in order. */
  marks = $state.raw<number[]>([]);

  // Playback
  playing = $state(false);
  /** The playhead, in seconds. */
  time = $state(0);
  /** The time of the frame on screen. Counts go here. */
  frameTime = $state(0);
  /** Playback speed: slower makes fast moves easier to count. */
  rate = $state(1);
  /** The video can't be played in the preview. */
  broken = $state(false);

  /** True once the counter's font has loaded (see badge.ts), so it can be measured. */
  fontReady = $state(false);
  /** The counter as it's drawn on this video, in this look. */
  badge = $derived(
    this.video && this.fontReady
      ? new Badge({ label: this.look.label, size: this.look.size, style: this.look.style }, this.video.width, this.video.height)
      : null,
  );

  #past = $state.raw<number[][]>([]);
  #future = $state.raw<number[][]>([]);
  #request = 0;

  get fps() {
    const f = this.video?.fps;
    return f && f >= 1 ? f : 30;
  }

  /** One frame's length, in seconds. */
  get frame() {
    return 1 / this.fps;
  }

  get duration() {
    return this.video?.duration ?? 0;
  }

  /** The number on screen now. */
  get count() {
    return this.look.startAt + countAt(this.marks, this.frameTime, this.frame);
  }

  /** The number at the end. */
  get last() {
    return this.look.startAt + this.marks.length;
  }

  /** Which mark the number on screen comes from, or -1 before the first. */
  get currentMark() {
    return lastMarkBy(this.marks, this.frameTime, this.frame);
  }

  /** Where the counter is now, in video pixels. */
  get box(): Box | null {
    return this.badge?.box(this.count, this.look) ?? null;
  }

  get canUndo() {
    return this.#past.length > 0;
  }

  get canRedo() {
    return this.#future.length > 0;
  }

  // Counting

  /** Counts one on the frame on screen. False if that frame already has a count. */
  countHere(): boolean {
    if (!this.video) return false;
    const next = addMark(this.marks, this.frameTime, this.frame);
    if (!next) return false;
    this.#change(next);
    return true;
  }

  removeMark(i: number) {
    if (i < 0 || i >= this.marks.length) return;
    this.#change(this.marks.filter((_, j) => j !== i));
  }

  /** Takes back the last count on or before the frame on screen. False if there's none. */
  takeBack(): boolean {
    const i = this.currentMark;
    if (i < 0) return false;
    this.removeMark(i);
    return true;
  }

  clear() {
    if (this.marks.length) this.#change([]);
  }

  undo() {
    const previous = this.#past.at(-1);
    if (!previous) return;
    this.#past = this.#past.slice(0, -1);
    this.#future = [this.marks, ...this.#future];
    this.marks = previous;
    this.#save();
  }

  redo() {
    const [next, ...rest] = this.#future;
    if (!next) return;
    this.#future = rest;
    this.#past = [...this.#past, this.marks];
    this.marks = next;
    this.#save();
  }

  #change(next: number[]) {
    this.#past = [...this.#past.slice(1 - UNDO_STEPS), this.marks];
    this.#future = [];
    this.marks = next;
    this.#save();
  }

  /** Keeps this video's marks, and those of the last few others. */
  #save() {
    const v = this.video;
    if (!v) return;
    const all = read<SavedMarks>(MARKS_KEY) ?? {};
    if (this.marks.length) all[v.path] = { size: v.sizeBytes, marks: this.marks, at: Date.now() };
    else delete all[v.path];
    const keep = Object.entries(all)
      .sort(([, a], [, b]) => b.at - a.at)
      .slice(0, KEEP_VIDEOS);
    write(MARKS_KEY, Object.fromEntries(keep));
  }

  saveLook() {
    write(LOOK_KEY, this.look);
  }

  // Opening a video

  /** Opens the first dropped file that looks like a video (or, failing that, the first file). */
  async openPaths(paths: string[]) {
    const path = paths.find((p) => fileGroup(p) === 'video') ?? paths[0];
    if (path) await this.openVideo(path);
  }

  async openVideo(path: string) {
    const request = ++this.#request;
    this.loading = baseName(path);
    this.notice = null;
    try {
      const info = await probeMedia(path);
      if (request !== this.#request) return;
      if (info.kind !== 'video') {
        const what = info.kind === 'image' ? 'a picture' : 'only sound';
        throw new Error(`${info.name} is ${what}. Choose a video to count on.`);
      }
      this.video = info;
      this.playing = false;
      this.time = 0;
      this.frameTime = 0;
      this.broken = false;
      this.#past = [];
      this.#future = [];
      const saved = (read<SavedMarks>(MARKS_KEY) ?? {})[info.path];
      this.marks = saved?.size === info.sizeBytes ? cleanMarks(saved.marks, info.duration + this.frame, this.frame) : [];
      if (this.marks.length) {
        const n = this.marks.length;
        this.notice = {
          text: `Picked up where you left off: ${n} ${n === 1 ? 'count' : 'counts'} on this video. Clear them under Counts to start again.`,
          tone: 'info',
        };
      }
    } catch (e) {
      if (request === this.#request) this.notice = { text: errorMessage(e), tone: 'error' };
    } finally {
      if (request === this.#request) this.loading = null;
    }
  }
}
