// Draws the counter. The preview and the export both draw with this, so the export looks exactly
// like the preview: the export's pictures are drawn at the video's own size and laid over it
// by FFmpeg (see src-tauri/src/features/counter_overlay).
import {
  LABEL_SCALE,
  badgeSize,
  bleed,
  fontSize,
  place,
  unionBox,
  type BadgeStyle,
  type Box,
  type CounterLook,
} from './counter';

const FAMILY = '"Outfit Variable", "Outfit", "Segoe UI", sans-serif';
const numberFont = (px: number) => `800 ${px}px ${FAMILY}`;
const labelFont = (px: number) => `600 ${px}px ${FAMILY}`;

const COLORS: Record<BadgeStyle, { fill: string | null; number: string; label: string }> = {
  dark: { fill: 'rgba(10, 14, 12, 0.62)', number: '#ffffff', label: 'rgba(255, 255, 255, 0.84)' },
  light: { fill: 'rgba(255, 255, 255, 0.92)', number: '#15131d', label: 'rgba(21, 19, 29, 0.72)' },
  plain: { fill: null, number: '#ffffff', label: '#ffffff' },
};

/** Loads the counter's font, so nothing is drawn in a stand-in. */
export async function loadFont(): Promise<void> {
  await Promise.all([document.fonts.load(numberFont(64), '0123456789'), document.fonts.load(labelFont(32), 'abc')]);
}

/** The text of a number on the counter. */
export const numberText = (n: number) => String(Math.max(0, Math.round(n)));

/** A counter in one look on one video: its size and place for any number, and drawing it. */
export class Badge {
  readonly font: number;
  readonly label: string;
  readonly style: BadgeStyle;
  /** Width of the widest digit: every digit gets this much, so the counter doesn't wobble. */
  readonly #digit: number;
  /** How far digits reach above the baseline, to centre them. */
  readonly #ascent: number;
  readonly #labelWidth: number;

  constructor(
    look: Pick<CounterLook, 'label' | 'size' | 'style'>,
    readonly videoW: number,
    readonly videoH: number,
  ) {
    this.font = fontSize(look, videoW, videoH);
    this.label = look.label.trim();
    this.style = look.style;
    const ctx = document.createElement('canvas').getContext('2d')!;
    ctx.font = numberFont(this.font);
    const digits = [...'0123456789'].map((d) => ctx.measureText(d));
    this.#digit = Math.max(...digits.map((m) => m.width));
    this.#ascent = Math.max(...digits.map((m) => m.actualBoundingBoxAscent));
    ctx.font = labelFont(this.font * LABEL_SCALE);
    this.#labelWidth = this.label ? ctx.measureText(this.label).width : 0;
  }

  /** How far the shadow reaches past the box. */
  get bleed() {
    return bleed(this.style, this.font);
  }

  #size(n: number) {
    return badgeSize(this.style, {
      font: this.font,
      numberWidth: numberText(n).length * this.#digit,
      labelWidth: this.#labelWidth,
    });
  }

  /** Where the counter showing `n` sits, in video pixels. */
  box(n: number, at: Pick<CounterLook, 'x' | 'y'>): Box {
    const { width, height } = this.#size(n);
    return place(at, width, height, this.videoW, this.videoH);
  }

  /**
   * Draws the counter showing `n` with its top left at `left`, `top` (in the context's units).
   * `scale` is how many canvas pixels a unit is: shadows don't follow the canvas transform.
   */
  draw(ctx: CanvasRenderingContext2D, n: number, left: number, top: number, scale = 1) {
    const { width, height, padX, gap } = this.#size(n);
    const colors = COLORS[this.style];
    const text = numberText(n);
    const baseline = top + (height + this.#ascent) / 2;
    ctx.save();
    if (colors.fill) {
      ctx.fillStyle = colors.fill;
      ctx.beginPath();
      ctx.roundRect(left, top, width, height, height / 2);
      ctx.fill();
    } else {
      // Plain text needs a shadow to read on bright video.
      ctx.shadowColor = 'rgba(0, 0, 0, 0.7)';
      ctx.shadowBlur = this.font * 0.1 * scale;
      ctx.shadowOffsetY = this.font * 0.025 * scale;
    }
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = colors.number;
    ctx.font = numberFont(this.font);
    ctx.textAlign = 'center';
    [...text].forEach((d, i) => ctx.fillText(d, left + padX + this.#digit * (i + 0.5), baseline));
    if (this.label) {
      ctx.fillStyle = colors.label;
      ctx.font = labelFont(this.font * LABEL_SCALE);
      ctx.textAlign = 'left';
      ctx.fillText(this.label, left + padX + text.length * this.#digit + gap, baseline);
    }
    ctx.restore();
  }
}

/** The pictures the export lays over the video: one for each number, all one size, at one place. */
export interface Pictures {
  /** PNG files in base64, in the order of `numbers`. */
  pictures: string[];
  /** Where their top left goes, in video pixels. */
  left: number;
  top: number;
}

/** Draws the counter for each of `numbers` at the video's own size. */
export async function drawPictures(
  badge: Badge,
  numbers: readonly number[],
  at: Pick<CounterLook, 'x' | 'y'>,
  onProgress: (done: number) => void,
  cancelled: () => boolean,
): Promise<Pictures | null> {
  const boxes = numbers.map((n) => badge.box(n, at));
  const area = unionBox(boxes, badge.bleed);
  const canvas = document.createElement('canvas');
  canvas.width = area.width;
  canvas.height = area.height;
  const ctx = canvas.getContext('2d')!;
  const pictures: string[] = [];
  let rested = performance.now();
  for (let i = 0; i < numbers.length; i++) {
    if (cancelled()) return null;
    ctx.clearRect(0, 0, area.width, area.height);
    badge.draw(ctx, numbers[i], boxes[i].left - area.left, boxes[i].top - area.top);
    // Small pictures encode in a millisecond or two; the async way waits far longer for each.
    const url = canvas.toDataURL('image/png');
    if (!url.startsWith('data:image/png;base64,')) throw new Error("Couldn't draw the counter.");
    pictures.push(url.slice(url.indexOf(',') + 1));
    // Lets the progress bar (and Cancel) keep up.
    if (performance.now() - rested > 50) {
      onProgress(i / numbers.length);
      await new Promise((done) => setTimeout(done));
      rested = performance.now();
    }
  }
  return { pictures, left: area.left, top: area.top };
}
