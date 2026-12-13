// Drawing graphics (see graphic.ts), and checking the SVG they are drawn from.
//
// A graphic is always drawn as an image (an <img>, or an image on a canvas), never put into the
// page: an SVG shown as an image runs no scripts and loads nothing from outside, and can use only
// the fonts installed on the computer. The check (`cleanSvg`) also takes out anything that would
// try, so what is kept is just the drawing.
//
// The viewer shows a graphic as an SVG image, sharp at any size; the assistant's frames and the
// export draw it onto a canvas at the size it shows, and the export saves those as PNG pictures.
import { filled, TIMER_FIELD, type Graphic } from './graphic';

/** The longest SVG accepted, in characters. */
export const MAX_SVG = 200_000;
const MAX_SIDE = 20_000;

/** Elements that are never kept: they run code, show other documents, or move on their own. */
const BANNED = new Set([
  'script',
  'foreignobject',
  'iframe',
  'object',
  'embed',
  'audio',
  'video',
  'canvas',
  'a',
  'animate',
  'animatemotion',
  'animatetransform',
  'animatecolor',
  'set',
  'discard',
  'handler',
  'listener',
]);
/** Pictures inside a graphic come only as data, never from a file or the web. */
const DATA_IMAGE = /^data:image\/(png|jpe?g|gif|webp);base64,[a-z0-9+/=\s]+$/i;
/** `url(…)` that points anywhere but inside the drawing (gradients, clips and masks use `url(#id)`). */
const OUTSIDE_URL = /url\(\s*(?!['"]?#)/i;

export interface CleanSvg {
  svg: string;
  width: number;
  height: number;
}

/** Checks and tidies an SVG for a graphic. Throws an Error that says what is wrong. */
export function cleanSvg(text: string): CleanSvg {
  if (text.length > MAX_SVG) throw new Error(`The SVG is too long (${text.length} characters; at most ${MAX_SVG}).`);
  const doc = new DOMParser().parseFromString(text.trim(), 'image/svg+xml');
  const error = doc.querySelector('parsererror');
  if (error) {
    // Chromium wraps the reason in a page's worth of words.
    const why = (error.textContent ?? '').replace(/\s+/g, ' ').replace(/^.*?(error on line)/i, '$1').replace(/Below is a rendering.*$/i, '').trim();
    throw new Error(`The SVG isn't well-formed XML: ${why.slice(0, 300)}`);
  }
  const root = doc.documentElement;
  if (root.localName !== 'svg') throw new Error('The drawing must be one <svg> element.');

  // Its shape: the viewBox, or else its width and height.
  let box = (root.getAttribute('viewBox') ?? '')
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  if (box.length !== 4 || box.some((v) => !Number.isFinite(v))) {
    const w = parseFloat(root.getAttribute('width') ?? '');
    const h = parseFloat(root.getAttribute('height') ?? '');
    if (!(w > 0 && h > 0)) throw new Error('Give the <svg> a viewBox (such as viewBox="0 0 400 160"): it sets the drawing\'s shape.');
    box = [0, 0, w, h];
    root.setAttribute('viewBox', box.join(' '));
  }
  const [, , width, height] = box;
  if (!(width > 0 && height > 0) || width > MAX_SIDE || height > MAX_SIDE) {
    throw new Error(`The viewBox's width and height must be between 0 and ${MAX_SIDE}.`);
  }
  // Its size on screen comes from where it is placed, not from the SVG.
  root.removeAttribute('width');
  root.removeAttribute('height');
  root.setAttribute('xmlns', 'http://www.w3.org/2000/svg');

  for (const el of [...doc.querySelectorAll('*')]) {
    if (!el.isConnected) continue;
    const name = el.localName.toLowerCase();
    if (BANNED.has(name)) {
      el.remove();
      continue;
    }
    if (name === 'style') {
      const css = el.textContent ?? '';
      if (OUTSIDE_URL.test(css) || /@import|expression\s*\(|javascript:/i.test(css)) el.remove();
      continue;
    }
    for (const attr of [...el.attributes]) {
      const key = attr.name.toLowerCase();
      const value = attr.value;
      const link = key === 'href' || key.endsWith(':href');
      const bad =
        key.startsWith('on') ||
        /javascript:/i.test(value) ||
        (link && !(value.startsWith('#') || (name === 'image' && DATA_IMAGE.test(value)))) ||
        (!link && OUTSIDE_URL.test(value)) ||
        (key === 'style' && /@import|expression\s*\(/i.test(value));
      if (bad) el.removeAttribute(attr.name);
    }
    // An <image> left with nothing to show.
    if (name === 'image' && !el.getAttribute('href') && !el.getAttribute('xlink:href')) el.remove();
  }
  return { svg: new XMLSerializer().serializeToString(doc), width, height };
}

/** The SVG with a size of its own, `w`×`h` pixels (an <img> or a canvas draws it at that size). */
function sized(svg: string, w: number, h: number): string {
  return svg.replace(/^<svg\b/, `<svg width="${w}" height="${h}"`);
}

const urls = new Map<string, string>();

/** An image URL for graphic `g` showing `text` in its live part, for an <img>. */
export function graphicUrl(g: Graphic, text: string | null): string {
  const key = `${text ?? ''}\u0000${g.svg}`;
  let url = urls.get(key);
  if (!url) {
    url = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(sized(filled(g.svg, text), g.width, g.height))}`;
    urls.set(key, url);
    // Enough for a few timers' worth of numbers.
    if (urls.size > 600) urls.delete(urls.keys().next().value!);
  }
  return url;
}

/** Graphic `g` showing `text`, drawn on a canvas of `w`×`h` pixels (its shape, at that size). */
export async function drawGraphic(g: Graphic, text: string | null, w: number, h: number): Promise<HTMLCanvasElement> {
  const [cw, ch] = [Math.max(1, Math.round(w)), Math.max(1, Math.round(h))];
  const img = new Image();
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(sized(filled(g.svg, text), cw, ch))}`;
  await img.decode();
  const canvas = document.createElement('canvas');
  canvas.width = cw;
  canvas.height = ch;
  canvas.getContext('2d')!.drawImage(img, 0, 0, cw, ch);
  return canvas;
}

/** A canvas as a PNG, in base64. */
export async function pngBase64(canvas: HTMLCanvasElement): Promise<string> {
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('A graphic could not be drawn.');
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

// Changing a graphic by hand (the inspector)

/** A piece of text in a graphic that can be changed: the nth element with words of its own. */
export interface TextPart {
  index: number;
  text: string;
}

/** Elements holding text of their own, in order: <text> or <tspan> with a text node in them. */
function textHolders(doc: Document): Element[] {
  return [...doc.querySelectorAll('text, tspan, textPath')].filter((el) =>
    [...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && (n.textContent ?? '').trim()),
  );
}

const parse = (svg: string) => new DOMParser().parseFromString(svg, 'image/svg+xml');
const ownText = (el: Element) =>
  [...el.childNodes]
    .filter((n) => n.nodeType === Node.TEXT_NODE)
    .map((n) => n.textContent ?? '')
    .join('')
    .trim();

/** The graphic's words that can be changed (not the timer: it has its own settings). */
export function textParts(svg: string): TextPart[] {
  return textHolders(parse(svg))
    .map((el, index) => ({ index, text: ownText(el) }))
    .filter((p) => !p.text.includes(TIMER_FIELD));
}

/** The SVG with text part `index` saying `text`. */
export function withText(svg: string, index: number, text: string): string {
  const doc = parse(svg);
  const el = textHolders(doc)[index];
  if (!el) return svg;
  const nodes = [...el.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE);
  nodes.forEach((n, i) => (n.textContent = i === 0 ? text : ''));
  return new XMLSerializer().serializeToString(doc);
}

const PAINTS = ['fill', 'stroke', 'stop-color', 'flood-color', 'color'];

/** A colour as #rrggbb, or null when it isn't a plain colour (none, a gradient, currentColor). */
function hexOf(value: string, probe: CanvasRenderingContext2D): string | null {
  const v = value.trim();
  if (!v || /^(none|transparent|inherit|currentcolor)$/i.test(v) || v.startsWith('url(')) return null;
  probe.fillStyle = '#000001';
  probe.fillStyle = v;
  const out = String(probe.fillStyle);
  if (out === '#000001' && v.toLowerCase() !== '#000001') return null;
  return /^#[0-9a-f]{6}$/i.test(out) ? out.toLowerCase() : null;
}

/** Each place a colour is set in the graphic: an attribute, or a declaration in a style attribute. */
function paintSlots(doc: Document): { el: Element; prop: string; inStyle: boolean; value: string }[] {
  const out: { el: Element; prop: string; inStyle: boolean; value: string }[] = [];
  for (const el of doc.querySelectorAll('*')) {
    for (const prop of PAINTS) {
      const v = el.getAttribute(prop);
      if (v) out.push({ el, prop, inStyle: false, value: v });
    }
    const style = el.getAttribute('style');
    if (style) {
      for (const decl of style.split(';')) {
        const [k, ...rest] = decl.split(':');
        const prop = k?.trim().toLowerCase();
        if (prop && PAINTS.includes(prop)) out.push({ el, prop, inStyle: true, value: rest.join(':').trim() });
      }
    }
  }
  return out;
}

let probe: CanvasRenderingContext2D | null = null;
const probeCtx = () => (probe ??= document.createElement('canvas').getContext('2d')!);

/** The plain colours a graphic uses, most used first (at most `most`). */
export function colours(svg: string, most = 8): string[] {
  const count = new Map<string, number>();
  for (const slot of paintSlots(parse(svg))) {
    const hex = hexOf(slot.value, probeCtx());
    if (hex) count.set(hex, (count.get(hex) ?? 0) + 1);
  }
  return [...count].sort((a, b) => b[1] - a[1]).slice(0, most).map(([hex]) => hex);
}

/** The SVG with every use of colour `from` (#rrggbb) changed to `to`. */
export function withColour(svg: string, from: string, to: string): string {
  const doc = parse(svg);
  const ctx = probeCtx();
  for (const slot of paintSlots(doc)) {
    if (hexOf(slot.value, ctx) !== from) continue;
    if (!slot.inStyle) {
      slot.el.setAttribute(slot.prop, to);
      continue;
    }
    const style = (slot.el.getAttribute('style') ?? '')
      .split(';')
      .map((decl) => {
        const [k] = decl.split(':');
        return k?.trim().toLowerCase() === slot.prop ? `${slot.prop}:${to}` : decl;
      })
      .join(';');
    slot.el.setAttribute('style', style);
  }
  return new XMLSerializer().serializeToString(doc);
}

// Ready-made graphics, for adding one by hand

const FONT = "'Segoe UI', sans-serif";

export function titleGraphic(): Graphic {
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 900 170">' +
    '<rect x="0" y="0" width="900" height="170" rx="28" fill="#101522" fill-opacity="0.78"/>' +
    `<text x="450" y="112" text-anchor="middle" font-family="${FONT}" font-weight="700" font-size="78" fill="#ffffff">Your title here</text>` +
    '</svg>';
  return { name: 'Title', svg, width: 900, height: 170 };
}

export function timerGraphic(): Graphic {
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 440 170">' +
    '<rect x="0" y="0" width="440" height="170" rx="30" fill="#101522" fill-opacity="0.78"/>' +
    `<text x="220" y="122" text-anchor="middle" font-family="Bahnschrift, ${FONT}" font-weight="700" font-size="110" fill="#ffffff">${TIMER_FIELD}</text>` +
    '</svg>';
  return { name: 'Timer', svg, width: 440, height: 170, timer: { mode: 'down', from: 60, format: 'm:ss' } };
}
