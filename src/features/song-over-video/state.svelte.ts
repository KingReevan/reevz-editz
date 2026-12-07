// Everything the Song over video screen knows, and the rules for changing it.
// Components read and write this; none of them talk to Rust directly except through it
// and api.ts.
import { audioWaveform, probeMedia, type MediaInfo, type Waveform } from '$lib/core/media';
import { errorMessage } from '$lib/core/errors';
import { baseName, fileGroup } from '$lib/core/files';
import { clamp } from '$lib/core/format';

/** YouTube Shorts can be up to 3 minutes long. */
export const SHORTS_MAX = 180;
/** Shortest part of the song an image video can use, in seconds. */
export const MIN_PART = 1;
/** Images are made into video at their own size, scaled down to fit 4K (as in Rust's plan.rs). */
const MAX_LONG_SIDE = 3840;
const MAX_SHORT_SIDE = 2160;
/** Picture formats that are copied as they are (as in Rust's plan.rs). */
const COPYABLE_VIDEO = ['h264', 'hevc', 'av1', 'vp9', 'mpeg4'];

export interface Notice {
  text: string;
  tone: 'error' | 'info';
}

export class SongOverVideoState {
  // Files
  visual = $state<MediaInfo | null>(null);
  song = $state<MediaInfo | null>(null);
  wave = $state<Waveform | null>(null);
  /** Names of files being read right now. */
  loadingVisual = $state<string | null>(null);
  loadingSong = $state<string | null>(null);
  notice = $state<Notice | null>(null);

  // Choices
  /** Where in the song the chosen part starts, in seconds. */
  start = $state(0);
  /** Image only: how long the chosen part is. The video is this long. */
  partLength = $state(0);
  /** Percent. */
  songVolume = $state(100);
  keepOriginal = $state(false);
  originalVolume = $state(40);
  makingShort = $state(false);

  // Preview playback
  playing = $state(false);
  /** Seconds into the finished video. */
  position = $state(0);

  #visualRequest = 0;
  #songRequest = 0;

  get isImage() {
    return this.visual?.kind === 'image';
  }

  get songDuration() {
    return this.wave?.duration ?? 0;
  }

  /** How many seconds of the song are used. */
  get partSpan() {
    const d = this.songDuration;
    if (!d) return 0;
    if (this.isImage) return this.partLength;
    return this.visual ? Math.min(this.visual.duration, d) : d;
  }

  /** Length of the finished video, in seconds. */
  get outputLength() {
    if (!this.visual) return 0;
    if (this.isImage) return this.wave ? this.partLength : 0;
    return this.visual.duration;
  }

  get ready() {
    return !!this.visual && !!this.wave;
  }

  get canKeepOriginal() {
    return !!this.visual && !this.isImage && this.visual.hasAudio;
  }

  /** True when the picture is copied without re-encoding. */
  get copiesPicture() {
    return !this.isImage && COPYABLE_VIDEO.includes(this.visual?.videoCodec ?? '');
  }

  /** Width and height of the finished video. */
  get outputSize(): [number, number] | null {
    const v = this.visual;
    if (!v || !v.width || !v.height) return null;
    if (!this.isImage && this.copiesPicture) return [v.width, v.height];
    const factor = this.isImage
      ? Math.min(1, MAX_LONG_SIDE / Math.max(v.width, v.height), MAX_SHORT_SIDE / Math.min(v.width, v.height))
      : 1;
    const even = (x: number) => Math.max(2, Math.floor(x) & ~1);
    return [even(v.width * factor), even(v.height * factor)];
  }

  /** What would stop this from being posted as a YouTube Short. */
  get shortsProblems(): string[] {
    if (!this.makingShort || !this.visual) return [];
    const problems: string[] = [];
    const len = this.outputLength;
    if (len > SHORTS_MAX + 0.05) {
      problems.push(
        this.isImage
          ? 'Shorts can be up to 3:00 long. Pick a shorter part of the song.'
          : 'Shorts can be up to 3:00 long. Trim the video first.',
      );
    }
    const { width, height } = this.visual;
    if (width > height) {
      problems.push(`This is wider than it is tall (${width}×${height}). YouTube only treats vertical or square videos as Shorts.`);
    }
    return problems;
  }

  // Choosing the part of the song

  /** Keeps the chosen part inside the song (and, for a video, the same length as the video). */
  clampPart() {
    const d = this.songDuration;
    if (!d) return;
    if (this.isImage) {
      this.partLength = clamp(this.partLength || d, Math.min(MIN_PART, d), d);
      this.start = clamp(this.start, 0, d - this.partLength);
    } else {
      this.start = clamp(this.start, 0, Math.max(0, d - (this.visual?.duration ?? d)));
    }
    this.position = clamp(this.position, 0, this.outputLength);
  }

  /** Moves the whole part so it starts at `t`. */
  setStart(t: number) {
    this.start = t;
    this.clampPart();
  }

  /** Image only: moves the start and keeps the end where it is. */
  moveStartEdge(t: number) {
    const end = this.start + this.partLength;
    const s = clamp(t, 0, end - MIN_PART);
    this.start = s;
    this.partLength = end - s;
    this.clampPart();
  }

  /** Image only: moves the end and keeps the start where it is. */
  moveEndEdge(t: number) {
    const e = clamp(t, this.start + MIN_PART, this.songDuration);
    this.partLength = e - this.start;
    this.clampPart();
  }

  useWholeSong() {
    this.start = 0;
    this.partLength = this.songDuration;
    this.clampPart();
  }

  // Opening files

  /** Opens dropped files: the first picture file and the first sound file. */
  async openPaths(paths: string[]) {
    const audio = paths.find((p) => fileGroup(p) === 'audio');
    const visual = paths.find((p) => ['video', 'image'].includes(fileGroup(p) ?? ''));
    if (!audio && !visual) {
      // Unknown extension: let FFprobe decide what it is.
      if (paths[0]) await this.openVisual(paths[0]);
      return;
    }
    await Promise.all([visual && this.openVisual(visual), audio && this.openSong(audio)]);
  }

  async openVisual(path: string) {
    const request = ++this.#visualRequest;
    this.loadingVisual = baseName(path);
    this.notice = null;
    try {
      const info = await probeMedia(path);
      if (request !== this.#visualRequest) return;
      if (info.kind === 'audio') {
        // A song was chosen where the picture goes; it is the song.
        this.loadingVisual = null;
        await this.openSong(path);
        return;
      }
      this.visual = info;
      this.position = 0;
      if (!this.canKeepOriginal) this.keepOriginal = false;
      this.clampPart();
    } catch (e) {
      if (request === this.#visualRequest) this.notice = { text: errorMessage(e), tone: 'error' };
    } finally {
      if (request === this.#visualRequest) this.loadingVisual = null;
    }
  }

  async openSong(path: string) {
    const request = ++this.#songRequest;
    this.loadingSong = baseName(path);
    this.notice = null;
    try {
      const info = await probeMedia(path);
      if (!info.hasAudio) throw new Error(`${info.name} has no sound in it.`);
      const wave = await audioWaveform(path);
      if (request !== this.#songRequest) return;
      this.song = info;
      this.wave = wave;
      this.start = 0;
      this.partLength = wave.duration;
      this.position = 0;
      this.clampPart();
    } catch (e) {
      if (request === this.#songRequest) this.notice = { text: errorMessage(e), tone: 'error' };
    } finally {
      if (request === this.#songRequest) this.loadingSong = null;
    }
  }
}
