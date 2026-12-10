// Text clips: words laid over the video, as titles, lower thirds, captions and callouts. A text
// clip sits on a video track like a still picture (any length, 5 seconds to start with) and
// carries its words and their style. Plain data and functions with no Svelte or canvas in them,
// so they are quick to test (`npm run test:ui`); textArt.ts draws them.

import type { Look } from './timeline';

/** The fonts on offer. */
export const FONTS = ['Outfit', 'Segoe UI', 'Arial', 'Georgia', 'Consolas', 'Impact'] as const;
export type FontName = (typeof FONTS)[number];
export type Align = 'left' | 'center' | 'right';

/** What a text clip says and how it looks. */
export interface TextStyle {
  /** The words; a new line starts a new line on screen. */
  readonly content: string;
  readonly font: FontName;
  /** Letter size in pixels, on a frame whose shorter side is 1080 (so it scales with the frame). */
  readonly size: number;
  readonly bold: boolean;
  readonly italic: boolean;
  readonly align: Align;
  /** The letters' colour, `#rrggbb`. */
  readonly color: string;
  /** A box behind the words. */
  readonly box: boolean;
  readonly boxColor: string;
  /** 0 (see-through) to 1. */
  readonly boxOpacity: number;
  /** How round the box's corners are, in pixels as `size`. */
  readonly boxRadius: number;
  /** A dark line around the letters. */
  readonly outline: boolean;
  /** A soft dark shadow under the letters. */
  readonly shadow: boolean;
  /** Seconds it takes to fade in at the clip's start and out at its end. */
  readonly fadeIn: number;
  readonly fadeOut: number;
}

/** Limits of the inspector's controls. */
export const SIZE_RANGE = [12, 240] as const;
export const RADIUS_RANGE = [0, 40] as const;
export const FADE_MAX = 2;

/** The source number text clips carry: no file in the media pool has it (theirs start at 1). */
export const TEXT_SOURCE = 0;

const BASE: TextStyle = {
  content: 'Your text',
  font: 'Outfit',
  size: 64,
  bold: true,
  italic: false,
  align: 'center',
  color: '#ffffff',
  box: false,
  boxColor: '#120f1c',
  boxOpacity: 0.78,
  boxRadius: 10,
  outline: false,
  shadow: false,
  fadeIn: 0.3,
  fadeOut: 0.3,
};

export type PresetName = 'title' | 'lower' | 'caption' | 'callout';

/** A ready style in the Text card: the words and look a new clip starts with, and where it sits. */
export interface Preset {
  readonly name: PresetName;
  readonly label: string;
  readonly style: TextStyle;
  readonly look: Look;
}

export const PRESETS: readonly Preset[] = [
  {
    name: 'title',
    label: 'Title',
    style: { ...BASE, content: 'Title', size: 110, shadow: true },
    look: { x: 0, y: -0.22, scale: 1, opacity: 1 },
  },
  {
    name: 'lower',
    label: 'Lower third',
    style: { ...BASE, content: 'Your name\nWhat this is about', size: 46, align: 'left', box: true },
    look: { x: -0.3, y: 0.3, scale: 1, opacity: 1 },
  },
  {
    name: 'caption',
    label: 'Caption',
    style: {
      ...BASE,
      content: 'A caption line',
      size: 44,
      bold: false,
      box: true,
      boxColor: '#000000',
      boxOpacity: 0.65,
      boxRadius: 6,
      fadeIn: 0,
      fadeOut: 0,
    },
    look: { x: 0, y: 0.38, scale: 1, opacity: 1 },
  },
  {
    name: 'callout',
    label: 'Callout',
    style: { ...BASE, content: 'Look here!', size: 48, color: '#1c1a2e', box: true, boxColor: '#ffd36b', boxOpacity: 1, boxRadius: 40 },
    look: { x: 0.28, y: -0.3, scale: 1, opacity: 1 },
  },
];

export const presetOf = (name: PresetName): Preset => PRESETS.find((p) => p.name === name) ?? PRESETS[0];

/** `style` with `change` made, kept inside the controls' limits. */
export function withStyle(style: TextStyle, change: Partial<TextStyle>): TextStyle {
  const next = { ...style, ...change };
  return {
    ...next,
    size: clamp(Math.round(next.size), SIZE_RANGE[0], SIZE_RANGE[1]),
    boxOpacity: clamp(next.boxOpacity, 0, 1),
    boxRadius: clamp(next.boxRadius, RADIUS_RANGE[0], RADIUS_RANGE[1]),
    fadeIn: clamp(round(next.fadeIn, 2), 0, FADE_MAX),
    fadeOut: clamp(round(next.fadeOut, 2), 0, FADE_MAX),
    color: hexColor(next.color) ?? style.color,
    boxColor: hexColor(next.boxColor) ?? style.boxColor,
  };
}

/** The same look in every way that shows (the fades don't change the picture). */
export function samePicture(a: TextStyle, b: TextStyle): boolean {
  return pictureKey(a) === pictureKey(b);
}

/** A key for a text's picture: equal keys draw the same picture. */
export function pictureKey(t: TextStyle): string {
  return JSON.stringify([t.content, t.font, t.size, t.bold, t.italic, t.align, t.color, t.box, t.boxColor, t.boxOpacity, t.boxRadius, t.outline, t.shadow]);
}

export function sameText(a: TextStyle | undefined, b: TextStyle | undefined): boolean {
  if (!a || !b) return a === b;
  return samePicture(a, b) && a.fadeIn === b.fadeIn && a.fadeOut === b.fadeOut;
}

/**
 * How much of a text clip shows `seconds` into it (0–1), as it fades in and out. Fades longer
 * than the clip share it, so a short clip still reaches full strength in its middle.
 */
export function fadeAt(t: Pick<TextStyle, 'fadeIn' | 'fadeOut'>, seconds: number, length: number): number {
  let [fin, fout] = [Math.max(0, t.fadeIn), Math.max(0, t.fadeOut)];
  if (fin + fout > length && fin + fout > 0) {
    const k = length / (fin + fout);
    [fin, fout] = [fin * k, fout * k];
  }
  let a = 1;
  if (fin > 0) a = Math.min(a, seconds / fin);
  if (fout > 0) a = Math.min(a, (length - seconds) / fout);
  return clamp(a, 0, 1);
}

/** The first line of the words, for the timeline's label. */
export function firstLine(t: TextStyle): string {
  const lines = t.content.split('\n').map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return 'Empty text';
  return lines.length > 1 ? `${lines[0]} · ${lines.slice(1).join(' ')}` : lines[0];
}

/** `#rrggbb` (lower case) from `#rgb` or `#rrggbb`, with or without the `#`; null if it isn't a colour. */
export function hexColor(text: string): string | null {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(text.trim());
  if (!m) return null;
  const hex = m[1].length === 3 ? [...m[1]].map((c) => c + c).join('') : m[1];
  return `#${hex.toLowerCase()}`;
}

function clamp(v: number, lo: number, hi: number) {
  return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : lo;
}

function round(v: number, places: number) {
  return Math.round(v * 10 ** places) / 10 ** places;
}
