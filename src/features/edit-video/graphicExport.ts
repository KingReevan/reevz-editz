// The edit's graphics drawn for the export: each at the size it shows in the finished video, as
// PNG pictures that src-tauri/src/features/edit_video/plan.rs lays in like any picture.
//
// A graphic that never changes is drawn once for each size it shows at. A timer is drawn once for
// each number it shows, and each of its clips is its own list of pictures, counted from the
// clip's first frame.
import { showings, type Graphic } from './graphic';
import { drawGraphic, pngBase64 } from './graphicDraw';
import type { GraphicSource } from './api';
import { lookOf, type Clip } from './timeline';

/** Most pictures one export draws (as plan.rs allows). */
const MAX_PICTURES = 20_000;

export interface DrawnGraphics {
  graphics: GraphicSource[];
  /** For each graphic clip (by id): which graphic it shows, and whether it counts from 0 (a timer). */
  of: Map<number, { index: number; fromStart: boolean }>;
}

/** The pixel size graphic `g` shows at in a `W`×`H` frame at `scale` (at most twice the frame, so it can't get huge). */
export function shownSize(g: Graphic, W: number, H: number, scale: number): [number, number] {
  const fit = Math.min(W / g.width, H / g.height) * scale;
  let [w, h] = [g.width * fit, g.height * fit];
  const k = Math.min(1, (2 * W) / w, (2 * H) / h);
  [w, h] = [w * k, h * k];
  return [Math.max(2, Math.round(w)), Math.max(2, Math.round(h))];
}

/** Draws every graphic clip of `clips` for an export of a `W`×`H` frame at `fps`. */
export async function drawGraphics(
  clips: readonly Clip[],
  W: number,
  H: number,
  fps: number,
  onProgress?: (done: number) => void,
): Promise<DrawnGraphics> {
  const graphics: GraphicSource[] = [];
  const of = new Map<number, { index: number; fromStart: boolean }>();
  // What to draw, first: so the export is refused before any drawing when it would be too much.
  type Job = { clip: Clip; size: [number, number]; texts: (string | null)[]; shows: { picture: number; frames: number }[] };
  const jobs: Job[] = [];
  const stills = new Map<Graphic, Map<string, number>>();
  let pictures = 0;
  for (const clip of clips) {
    const g = clip.graphic;
    if (!g) continue;
    const size = shownSize(g, W, H, lookOf(clip).scale);
    if (!g.timer) {
      // The same drawing at the same size is drawn once.
      const sizes = stills.get(g) ?? new Map<string, number>();
      stills.set(g, sizes);
      const key = size.join('x');
      const known = sizes.get(key);
      if (known !== undefined) {
        of.set(clip.id, { index: known, fromStart: false });
        continue;
      }
      sizes.set(key, jobs.length);
      of.set(clip.id, { index: jobs.length, fromStart: false });
      jobs.push({ clip, size, texts: [null], shows: [] });
      pictures++;
      continue;
    }
    const texts: (string | null)[] = [];
    const shows = showings(g, clip.start, clip.end, fps).map((sh) => {
      let picture = texts.indexOf(sh.text);
      if (picture < 0) picture = texts.push(sh.text) - 1;
      return { picture, frames: sh.to - sh.from };
    });
    of.set(clip.id, { index: jobs.length, fromStart: true });
    jobs.push({ clip, size, texts, shows });
    pictures += texts.length;
  }
  if (pictures > MAX_PICTURES) {
    throw new Error(
      `The timers change ${pictures} times, more than ${MAX_PICTURES}: one to the hundredth changes on every frame. Show it for less time, or count in whole seconds.`,
    );
  }

  let done = 0;
  for (const job of jobs) {
    const g = job.clip.graphic!;
    const drawn: string[] = [];
    for (const text of job.texts) {
      drawn.push(await pngBase64(await drawGraphic(g, text, job.size[0], job.size[1])));
      onProgress?.(++done / pictures);
    }
    graphics.push({ pictures: drawn, shows: job.shows });
  }
  return { graphics, of };
}
