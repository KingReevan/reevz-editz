// Close-ups: the exact frames a timeline zoomed in close shows on its video clips (see zoom.ts).
// The timeline says which strips it needs each time it draws; once the view has stayed still for
// a moment, they are read in that order, a couple at a time, and the latest ones are kept.
import { videoCloseups } from '$lib/core/media';
import { CLOSEUP_HEIGHT, PER_STRIP } from './zoom';

/** A strip of close-ups to read: `PER_STRIP` frames of `path`, `step` seconds apart from `start`. */
export interface Want {
  readonly key: string;
  readonly path: string;
  readonly start: number;
  readonly step: number;
}

/** Strips kept, the least recently drawn going first (each is about 0.6 MB). */
const KEEP = 48;
/** FFmpeg runs at once. */
const AT_ONCE = 2;
/** How long the view must stay still before strips are read, in milliseconds. */
const SETTLE = 120;

export class Closeups {
  /** Counts up as strips arrive, so the timeline redraws. */
  arrived = $state(0);
  /** Strips by key, in the order last drawn; null while being read, or when it couldn't be. */
  #strips = new Map<string, ImageBitmap | null>();
  #wanted: Want[] = [];
  #running = 0;
  #timer: ReturnType<typeof setTimeout> | undefined;

  /** The key of the strip `strip` of close-ups `step` frames apart, of file `media` at `fps`. */
  static key(media: number, fps: number, step: number, strip: number) {
    return `${media}/${fps}/${step}/${strip}`;
  }

  /** Strip `key`, if it has arrived. */
  get(key: string): ImageBitmap | undefined {
    const image = this.#strips.get(key);
    if (!image) return undefined;
    this.#strips.delete(key);
    this.#strips.set(key, image);
    return image;
  }

  /** The strips the timeline shows now, nearest first. Replaces what it wanted before. */
  want(list: Want[]) {
    this.#wanted = list.filter((w) => !this.#strips.has(w.key));
    clearTimeout(this.#timer);
    if (this.#wanted.length) this.#timer = setTimeout(() => this.#next(), SETTLE);
  }

  /** Lets go of the strips of file `media`, taken out of the media pool. */
  forget(media: number) {
    for (const [key, image] of this.#strips) {
      if (!key.startsWith(`${media}/`)) continue;
      image?.close();
      this.#strips.delete(key);
    }
  }

  #next() {
    while (this.#running < AT_ONCE) {
      const w = this.#wanted.shift();
      if (!w) return;
      if (this.#strips.has(w.key)) continue;
      this.#strips.set(w.key, null);
      this.#running++;
      videoCloseups(w.path, w.start, w.step, PER_STRIP, CLOSEUP_HEIGHT)
        .then((image) => {
          // Forgotten meanwhile: its file was taken out.
          if (!this.#strips.has(w.key)) return image.close();
          this.#strips.delete(w.key);
          this.#strips.set(w.key, image);
          this.#trim();
          this.arrived++;
        })
        // It stays null, and the filmstrip is drawn there instead.
        .catch(() => {})
        .finally(() => {
          this.#running--;
          this.#next();
        });
    }
  }

  #trim() {
    for (const [key, image] of this.#strips) {
      if (this.#strips.size <= KEEP) return;
      if (!image) continue;
      image.close();
      this.#strips.delete(key);
    }
  }
}
