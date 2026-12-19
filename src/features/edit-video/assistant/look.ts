// What the assistant sees: frames of a file, or of the edit with every track laid over the ones
// below as the export will be, tiled into one numbered picture.
//
// Claude can't watch video. It sees still pictures, and each one costs room in the conversation
// (about one token per 750 pixels), so many frames go into one picture of a sensible size: a
// dozen small frames to find a moment, then a few large ones of a short stretch to check it.
import { videoFrame } from '$lib/core/media';
import type { ToolImage } from '$lib/agent/types';
import { textAt, type Graphic } from '../graphic';
import { drawGraphic } from '../graphicDraw';
import { loadTextFonts, textPicture } from '../textArt';
import { layersAt, type EditView, type FileInfo } from './read';

/** FFmpeg runs at once while fetching frames. */
const AT_ONCE = 4;
/** Frames kept for asking again (a composite needs the same frame of each layer). */
const CACHE_SIZE = 120;

export interface Cell {
  image: CanvasImageSource & { width: number; height: number };
  label: string;
}

export interface Sheet extends ToolImage {
  /** For showing in the panel. */
  url: string;
  width: number;
  height: number;
}

const cache = new Map<string, Promise<ImageBitmap>>();

function remembered(key: string, make: () => Promise<ImageBitmap>): Promise<ImageBitmap> {
  const hit = cache.get(key);
  if (hit) {
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }
  const made = make();
  cache.set(key, made);
  made.catch(() => cache.delete(key));
  while (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!);
  return made;
}

/** A picture from its (data) URL, ready to draw. */
async function pictureOf(url: string): Promise<HTMLImageElement> {
  const img = new Image();
  img.src = url;
  await img.decode();
  return img;
}

/** Graphic `g` at `seconds` into it (a timer counts), `w`×`h` pixels. */
export function graphicFrame(g: Graphic, seconds: number, w: number, h: number, fps: number): Promise<HTMLCanvasElement> {
  return drawGraphic(g, textAt(g, Math.round(seconds * fps), fps), w, h);
}

/** The picture of `file` at `seconds`, at most `width` pixels wide. */
export function frameOf(file: FileInfo & { path: string; url: string }, seconds: number, width: number): Promise<ImageBitmap> {
  const w = Math.max(32, Math.min(1920, Math.ceil(width / 16) * 16));
  if (file.kind === 'image') {
    return remembered(`${file.path}|still|${w}`, async () => {
      // Loaded as CORS (Tauri's file URLs allow it), so it keeps its transparency and the canvas
      // can still be turned into a JPEG. Without CORS the load fails rather than tainting it.
      try {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.src = file.url;
        await img.decode();
        return await createImageBitmap(img, { resizeWidth: Math.min(w, img.naturalWidth || w), resizeQuality: 'high' });
      } catch {
        // FFmpeg's frame has no transparency, but it still shows what the picture is.
        return videoFrame(file.path, 0, Math.min(w, file.width || w));
      }
    });
  }
  if (file.kind !== 'video') return Promise.reject(new Error(`"${file.name}" is sound only: it has no picture.`));
  const frame = fileFrame(file, seconds);
  // FFmpeg shows the first frame at or after the time asked for: half a frame early lands on
  // `frame` itself, whatever the rounding of the time.
  const fps = file.fps || 30;
  return remembered(`${file.path}|${frame}|${w}`, () => videoFrame(file.path, Math.max(0, (frame - 0.5) / fps), w));
}

/** The frame of a video nearest `seconds`, within its frames (past the end: the last one). */
export function fileFrame(file: { fps: number | null; duration: number }, seconds: number): number {
  const fps = file.fps || 30;
  const last = Math.max(0, Math.ceil(file.duration * fps - 0.001) - 1);
  return Math.min(last, Math.max(0, Math.round(seconds * fps)));
}

/** `seconds` moved to the start of its nearest frame, as `frameOf` shows it. */
export const onFrame = (file: { fps: number | null; duration: number }, seconds: number) => fileFrame(file, seconds) / (file.fps || 30);

/** Runs `fn` on each item, `AT_ONCE` at a time, in order. */
export async function inTurn<T, R>(items: readonly T[], fn: (item: T) => Promise<R>, signal: AbortSignal): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      if (signal.aborted) throw new DOMException('Stopped', 'AbortError');
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, items.length) }, worker));
  return out;
}

/** How big each frame is drawn: the box it fits in shrinks as there are more frames. */
export function boxFor(count: number): number {
  if (count <= 1) return 1280;
  if (count <= 4) return 640;
  if (count <= 9) return 480;
  if (count <= 16) return 384;
  return 320;
}

/** Columns for `count` frames of shape `aspect` (width / height). */
export function columnsFor(count: number, aspect: number): number {
  if (count <= 1) return 1;
  if (aspect < 1) return Math.min(count, Math.ceil(Math.sqrt(count * 1.6)));
  if (count <= 2) return count;
  if (count <= 4) return 2;
  if (count <= 9) return 3;
  if (count <= 16) return 4;
  return 5;
}

/** Size of a frame of shape `aspect` fitted in a `box`-pixel square. */
export function cellSize(aspect: number, box: number): { w: number; h: number } {
  return aspect >= 1 ? { w: box, h: Math.round(box / aspect) } : { w: Math.round(box * aspect), h: box };
}

/** The frame of the edit at timeline frame `f`, every showing track laid in, `width` pixels wide. */
export async function editFrame(
  v: EditView,
  f: number,
  width: number,
  fileOf: (id: number) => (FileInfo & { path: string; url: string }) | undefined,
): Promise<HTMLCanvasElement> {
  const { width: W, height: H } = v.format;
  const k = width / W;
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width);
  canvas.height = Math.round(H * k);
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  for (const layer of layersAt(v, f)) {
    const cx = canvas.width / 2 + layer.look.x * canvas.width;
    const cy = canvas.height / 2 + layer.look.y * canvas.height;
    ctx.globalAlpha = Math.max(0, Math.min(1, layer.look.opacity * layer.fade));
    const t = layer.clip.text;
    if (t) {
      // As the viewer shows it: at its own size, then scaled and moved by its look.
      await loadTextFonts([t]);
      const drawn = textPicture(t, W, H);
      const w = drawn.width * layer.look.scale * k;
      const h = drawn.height * layer.look.scale * k;
      ctx.drawImage(await pictureOf(drawn.url), cx - w / 2, cy - h / 2, w, h);
      continue;
    }
    const file = layer.file && fileOf(layer.file.id);
    if (!file) continue;
    // As the viewer places it: fitted inside the frame, then scaled and moved by its look.
    const g = layer.clip.graphic;
    const sw = g?.width || file.width || W;
    const sh = g?.height || file.height || H;
    const fit = Math.min(W / sw, H / sh) * layer.look.scale;
    const w = sw * fit * k;
    const h = sh * fit * k;
    const image = g ? await graphicFrame(g, layer.seconds, w, h, v.format.fps) : await frameOf(file, layer.seconds, w);
    ctx.drawImage(image, cx - w / 2, cy - h / 2, w, h);
  }
  ctx.globalAlpha = 1;
  return canvas;
}

/**
 * Frames tiled left to right, then top to bottom, as one JPEG. Each label sits in a strip under
 * its frame, so it never hides part of the picture (a logo in a corner, a caption).
 */
export function sheet(cells: readonly Cell[], aspect: number): Sheet {
  const box = boxFor(cells.length);
  const { w, h } = cellSize(aspect, box);
  const columns = columnsFor(cells.length, aspect);
  const rows = Math.ceil(cells.length / columns);
  const gap = cells.length > 1 ? 6 : 0;
  const size = Math.max(14, Math.round(Math.min(w, h) * 0.065));
  const strip = Math.round(size * 1.7);
  const canvas = document.createElement('canvas');
  canvas.width = columns * w + (columns - 1) * gap;
  canvas.height = rows * (h + strip) + (rows - 1) * gap;
  const g = canvas.getContext('2d')!;
  g.fillStyle = '#16151c';
  g.fillRect(0, 0, canvas.width, canvas.height);
  g.font = `600 ${size}px "Segoe UI", system-ui, sans-serif`;
  g.textBaseline = 'middle';
  cells.forEach((cell, i) => {
    const x = (i % columns) * (w + gap);
    const y = Math.floor(i / columns) * (h + strip + gap);
    g.fillStyle = '#000';
    g.fillRect(x, y, w, h);
    // Fitted into the cell, in case one frame has another shape.
    const s = Math.min(w / cell.image.width, h / cell.image.height);
    const dw = cell.image.width * s;
    const dh = cell.image.height * s;
    g.drawImage(cell.image, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
    g.fillStyle = '#fff';
    g.fillText(cell.label, x + Math.round(size * 0.4), y + h + strip / 2, w - size);
  });
  const url = canvas.toDataURL('image/jpeg', 0.82);
  return { url, data: url.slice(url.indexOf(',') + 1), width: canvas.width, height: canvas.height };
}

/** `count` moments evenly spread from `from` to `to` (seconds), each in the middle of its share. */
export function spread(from: number, to: number, count: number): number[] {
  const n = Math.max(1, Math.round(count));
  if (to <= from) return [from];
  const step = (to - from) / n;
  return Array.from({ length: n }, (_, i) => from + step * (i + 0.5));
}
