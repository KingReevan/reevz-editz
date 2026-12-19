// Draws text clips. The viewer, the Text card's previews and the export all draw with this, so
// the exported video shows the words exactly as the viewer does: the export's pictures are
// drawn at the finished video's size and laid over it by FFmpeg like still pictures (see
// src-tauri/src/features/edit_video).
//
// A picture holds just the words and their box (and room for the shadow), not the whole frame.
// At a look's scale of 1 it shows at its own size in the frame: `fitOf` turns that into the
// scale the export's "fit in the frame" placing needs.
import { pictureKey, type FontName, type TextStyle } from './text';

const FAMILIES: Record<FontName, string> = {
  Outfit: '"Outfit Variable", "Outfit", "Segoe UI", sans-serif',
  'Segoe UI': '"Segoe UI", sans-serif',
  Arial: 'Arial, "Segoe UI", sans-serif',
  Georgia: 'Georgia, "Times New Roman", serif',
  Consolas: 'Consolas, "Courier New", monospace',
  Impact: 'Impact, "Arial Black", sans-serif',
};

/** Line height, as a share of the letter size. */
const LINE = 1.22;

/** The CSS family of a font from the list, for showing it in its own letters. */
export const familyOf = (font: FontName) => FAMILIES[font];

/** Letter size in pixels on a frame of `width`×`height`. */
export const pixelsOf = (t: TextStyle, width: number, height: number) => (t.size * Math.min(width, height)) / 1080;

function fontOf(t: TextStyle, px: number) {
  return `${t.italic ? 'italic ' : ''}${t.bold ? 700 : 500} ${px}px ${FAMILIES[t.font]}`;
}

/** Loads the fonts the app ships (Outfit), so nothing is drawn in a stand-in. Fonts of Windows need no loading. */
export async function loadTextFonts(styles: readonly TextStyle[] = []): Promise<void> {
  const fonts = new Set(['500 64px', '700 64px', 'italic 500 64px', 'italic 700 64px'].map((f) => `${f} ${FAMILIES.Outfit}`));
  for (const t of styles) fonts.add(fontOf(t, 64));
  await Promise.all([...fonts].map((f) => document.fonts.load(f, 'Aa').catch(() => [])));
}

/** Draws `t` for a frame of `width`×`height`: a canvas just big enough for it. */
export function drawText(t: TextStyle, width: number, height: number): HTMLCanvasElement {
  const px = Math.max(1, pixelsOf(t, width, height));
  const k = px / t.size;
  const lines = (t.content || ' ').split('\n');
  const canvas = document.createElement('canvas');
  const g = canvas.getContext('2d')!;
  const font = fontOf(t, px);
  g.font = font;
  const widths = lines.map((l) => g.measureText(l).width);
  const lh = px * LINE;
  const textW = Math.max(px * 0.3, ...widths);
  const padX = t.box ? px * 0.55 : 0;
  const padY = t.box ? px * 0.28 : 0;
  const stroke = t.outline ? Math.max(1, px * 0.08) : 0;
  const bleed = Math.ceil(stroke + (t.shadow ? px * 0.3 : 0) + 2);
  const boxW = textW + padX * 2 + stroke * 2;
  const boxH = lh * lines.length + padY * 2;
  canvas.width = Math.ceil(boxW + bleed * 2);
  canvas.height = Math.ceil(boxH + bleed * 2);

  if (t.box && t.boxOpacity > 0) {
    g.globalAlpha = t.boxOpacity;
    g.fillStyle = t.boxColor;
    g.beginPath();
    g.roundRect(bleed, bleed, boxW, boxH, Math.min(t.boxRadius * k, boxH / 2, boxW / 2));
    g.fill();
    g.globalAlpha = 1;
  }

  g.font = font;
  g.textBaseline = 'middle';
  g.textAlign = t.align;
  const left = bleed + padX + stroke;
  const x = t.align === 'left' ? left : t.align === 'right' ? left + textW : left + textW / 2;
  const yOf = (i: number) => bleed + padY + lh * (i + 0.5);
  if (t.shadow) {
    g.shadowColor = 'rgba(0, 0, 0, 0.6)';
    g.shadowBlur = px * 0.14;
    g.shadowOffsetY = px * 0.05;
  }
  if (stroke) {
    g.lineJoin = 'round';
    g.lineWidth = stroke * 2;
    g.strokeStyle = 'rgba(0, 0, 0, 0.9)';
    lines.forEach((l, i) => g.strokeText(l, x, yOf(i)));
    // The shadow is under the outline already.
    g.shadowColor = 'transparent';
  }
  g.fillStyle = t.color;
  lines.forEach((l, i) => g.fillText(l, x, yOf(i)));
  return canvas;
}

/** A drawn text as a picture, with its size in frame pixels. */
export interface TextPicture {
  readonly url: string;
  readonly width: number;
  readonly height: number;
}

const cache = new Map<string, TextPicture>();
const CACHE_LIMIT = 120;

/** `t` drawn for a frame of `width`×`height`, as a picture (kept, so it's quick to show again). */
export function textPicture(t: TextStyle, width: number, height: number): TextPicture {
  const key = `${pictureKey(t)}|${width}x${height}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const canvas = drawText(t, width, height);
  const picture = { url: canvas.toDataURL('image/png'), width: canvas.width, height: canvas.height };
  // Not kept while its font is still loading: it was drawn in a stand-in.
  if (!document.fonts.check(fontOf(t, 64), 'Aa')) return picture;
  if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value!);
  cache.set(key, picture);
  return picture;
}

/** A picture's PNG data in base64, as the export sends it. */
export function base64Of(picture: TextPicture): string {
  return picture.url.slice(picture.url.indexOf(',') + 1);
}

/**
 * How much the export's placing ("fit the picture in the frame, then scale") must scale a text
 * picture of `pw`×`ph` so it shows at `scale` times its own size in a `width`×`height` frame.
 */
export function fitOf(scale: number, pw: number, ph: number, width: number, height: number): number {
  return scale / Math.min(width / Math.max(1, pw), height / Math.max(1, ph));
}
