<script lang="ts">
  // The timeline: a time ruler, then the tracks. Video tracks stack upward from V1, as in the
  // video itself, where each one is drawn over those below it; sound tracks stack downward from
  // A1, and are all heard together. Each track's header, on the left, can lock it (its clips then
  // can't be selected or changed, and are drawn striped), hide or mute it, or remove it.
  //
  // Click the ruler to move the playhead. With the selection tool, click a clip to select it
  // (a video's picture and its sound are separate clips), drag across empty space to select every
  // clip in a box, drag a clip to move it, along and onto other tracks (above the top one makes a
  // new track; hold Ctrl to re-order instead), click a gap to select it, and drag a clip's edge to
  // trim it (with the selected clips whose edges line up). The trim tool's edges ripple; the blade
  // cuts a clip where you click, or every track with Shift. Files dragged from the media pool, and
  // text styles dragged from the Text card, land where they are dropped.
  //
  // The canvases are redrawn only when the edit or the view changes; the playhead and guide lines
  // are separate elements, so playing is cheap.
  import { untrack } from 'svelte';
  import { clamp, clock, clockTenths, timecode } from '$lib/core/format';
  import Icon from '$lib/ui/Icon.svelte';
  import { firstLine, type TextStyle } from './text';
  import * as tl from './timeline';
  import type { Clip, Edge, Kind, Track } from './timeline';
  import type { DropSpot, EditVideoState, Media, Snapshot } from './state.svelte';
  import { Closeups, type Want } from './closeups.svelte';
  import { closeupSpot, closeupStep, loudnessIn, PER_STRIP, rulerSteps, scrollbarScale } from './zoom';

  let { s, onseek }: { s: EditVideoState; onseek: (seconds: number) => void } = $props();

  // Layout, in CSS pixels.
  const RULER = 24;
  const VIDEO_H = 50;
  const AUDIO_H = 38;
  const ROW_GAP = 4;
  /** Room above the top video track and below the bottom sound track: drag a clip there for a new track. */
  const ZONE = 22;
  /** Between the video tracks and the sound tracks. */
  const DIVIDE = 12;
  /** Width of the track headers. */
  const HEAD_W = 120;
  /** How close to a clip's edge grabs it. */
  const GRAB = 7;
  /** How close something must be to snap to it. */
  const SNAP = 9;
  /** How far the pointer must travel before pressing a clip becomes dragging it. */
  const DRAG_START = 4;

  interface Row {
    track: Track;
    kind: Kind;
    y: number;
    h: number;
  }

  type Hover = { x: number; y: number };
  type Drag =
    | { kind: 'scrub' }
    | {
        kind: 'trim';
        main: Edge;
        edges: Edge[];
        before: Snapshot;
        from: number;
        ripple: boolean;
        targets: number[];
        release: () => void;
      }
    /** Pressed on a clip: becomes a move once the pointer travels. */
    | { kind: 'press'; x: number; y: number; frame: number; id: number; reselect: (() => void) | null }
    /** Pressed on empty space: dragging draws a box, and selects the clips it touches (and `base`). */
    | { kind: 'box'; x: number; y: number; base: number[] }
    | {
        kind: 'move';
        before: Snapshot;
        ids: number[];
        moving: Clip[];
        /** The edit with the moving clips taken out, for re-ordering. */
        rest: Clip[];
        /** The track of the clip that was grabbed. */
        track: Track;
        /** Frames from the start of the moving clips to the pointer. */
        grab: number;
        first: number;
        last: number;
        targets: number[];
        points: number[];
        release: () => void;
      };

  let ruler = $state<HTMLCanvasElement>();
  let canvas = $state<HTMLCanvasElement>();
  let lanes = $state<HTMLDivElement>();
  let tracksEl = $state<HTMLDivElement>();
  let scroller = $state<HTMLDivElement>();
  let theme = $state(0);
  let hover = $state<Hover | null>(null);
  /** The clip edge under the pointer: kept apart from `hover` so the canvas redraws only when it changes. */
  let hoverEdge = $state<Edge | null>(null);
  /** Timeline frame of a guide line showing what a drag snapped to, or where clips will go in. */
  let snapLine = $state<number | null>(null);
  /** What a drag is doing, shown by the pointer. */
  let note = $state<{ x: number; text: string } | null>(null);
  let drag = $state<Drag | null>(null);
  /** The selection box being dragged, in canvas pixels. */
  let box = $state<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  /** True while a move re-orders (Ctrl held): the guide shows where the clips go in. */
  let reordering = $state(false);
  /** Where the pointer was last, so pressing or letting go of Ctrl mid-drag updates at once. */
  let lastX = 0;
  let lastY = 0;

  const width = $derived(s.viewWidth);
  const fps = $derived(s.fps);
  const playheadX = $derived(s.xOf(s.playhead));

  /** The track rows, top to bottom: V(n)…V1, then A1…A(n). */
  const rows = $derived.by(() => {
    const out: Row[] = [];
    let y = ZONE;
    for (let n = s.tracks.video.length; n >= 1; n--) {
      out.push({ track: tl.trackName('video', n), kind: 'video', y, h: VIDEO_H });
      y += VIDEO_H + ROW_GAP;
    }
    y += DIVIDE - ROW_GAP;
    for (let n = 1; n <= s.tracks.audio.length; n++) {
      out.push({ track: tl.trackName('audio', n), kind: 'audio', y, h: AUDIO_H });
      y += AUDIO_H + ROW_GAP;
    }
    return out;
  });
  const height = $derived(rows[rows.length - 1].y + rows[rows.length - 1].h + ZONE);
  /** Middle of the gap between the video tracks and the sound tracks. */
  const divideY = $derived.by(() => {
    const a1 = rows.find((r) => r.track === 'A1')!;
    return a1.y - DIVIDE / 2;
  });

  /** Where a track's clips are drawn; a track that doesn't exist yet (a drag onto a new one) is drawn in the empty room past the end. */
  function rowOf(track: Track): Row {
    const row = rows.find((r) => r.track === track);
    if (row) return row;
    const kind = tl.kindOf(track);
    return kind === 'video' ? { track, kind, y: 3, h: ZONE - 6 } : { track, kind, y: height - ZONE + 3, h: ZONE - 6 };
  }

  const bladeFrame = $derived.by(() => {
    if (s.tool !== 'blade' || !hover || drag) return null;
    const row = rowAt(hover.y);
    if (!row || s.isLocked(row.track)) return null;
    return snapFrame(s.frameAt(hover.x), hover.x, targets()).frame;
  });
  const cursor = $derived.by(() => {
    if (drag?.kind === 'move') return 'grabbing';
    if (drag?.kind === 'trim' || (hoverEdge && s.tool !== 'blade')) return 'ew-resize';
    const row = hover && rowAt(hover.y);
    if (!hover || !row) return 'default';
    // Nothing on a locked track can be picked up or cut.
    if (s.isLocked(row.track) && (s.tool === 'blade' || clipUnder(hover.x, hover.y))) return 'not-allowed';
    return s.tool === 'blade' ? 'crosshair' : 'default';
  });

  // Redraw when Windows switches between light and dark.
  $effect(() => {
    const mq = matchMedia('(prefers-color-scheme: light)');
    const bump = () => theme++;
    mq.addEventListener('change', bump);
    return () => mq.removeEventListener('change', bump);
  });

  // Redraws whenever the edit or the view changes (but not as the playhead moves).
  $effect(drawRuler);
  $effect(draw);

  // Keep the scroll inside the timeline as it gets shorter.
  $effect(() => {
    const max = s.maxScroll;
    if (s.scroll > max) s.scroll = max;
  });

  // The scrollbar follows the view, and the view follows the scrollbar. A timeline wider than a
  // browser can scroll (hours, zoomed in to frames) gets a scrollbar for a scaled-down width.
  let barWidth = $state(0);
  const bar = $derived(scrollbarScale(s.maxScroll, barWidth));
  $effect(() => {
    const x = s.scroll / bar.ratio;
    if (scroller && Math.abs(scroller.scrollLeft - x) > 0.5) scroller.scrollLeft = x;
  });

  function onscrollbar() {
    if (!scroller) return;
    // Left alone unless it moved: scaled back, the view could creep by a fraction of a pixel.
    if (Math.abs(scroller.scrollLeft - s.scroll / bar.ratio) > 0.5) s.setScroll(scroller.scrollLeft * bar.ratio);
  }

  // Keep the playhead in view when it moves (a page at a time while playing), but leave the
  // view alone when it is scrolled by hand.
  $effect(() => {
    const t = s.playhead;
    untrack(() => {
      const x = s.xOf(t);
      if (drag || !width) return;
      if (x > width - 16 || x < 0) s.setScroll(s.scroll + x - (s.playing ? 24 : width / 3));
    });
  });

  // Mouse wheel: scroll along the timeline; with Shift, up and down the tracks; with Ctrl (or
  // Alt), zoom around the pointer. Added by hand because the window must not scroll or zoom too.
  // Over the track headers the wheel scrolls the tracks as usual.
  $effect(() => {
    const targets: HTMLElement[] = [];
    if (lanes) targets.push(lanes);
    if (ruler) targets.push(ruler);
    const onwheel = (e: WheelEvent) => {
      e.preventDefault();
      if (e.ctrlKey || e.altKey) {
        s.zoomBy(Math.exp(-e.deltaY * 0.0025), e.clientX - lanes!.getBoundingClientRect().left);
      } else if (e.shiftKey && tracksEl) {
        tracksEl.scrollTop += e.deltaY || e.deltaX;
      } else {
        s.setScroll(s.scroll + (Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY));
      }
    };
    for (const el of targets) el.addEventListener('wheel', onwheel, { passive: false });
    return () => {
      for (const el of targets) el.removeEventListener('wheel', onwheel);
    };
  });

  // A file dragged from the media pool, or a style from the Text card: show where it would land
  // while the pointer is over the tracks.
  $effect(() => {
    const id = s.dragging;
    if (id === null && s.draggingText === null) return;
    const m = id === null ? undefined : s.mediaOf(id);
    const kind: Kind = m?.info.kind === 'audio' ? 'audio' : 'video';
    const move = (e: PointerEvent) => {
      const spot = spotAt(e.clientX, e.clientY, kind);
      if (spot?.track !== s.dropSpot?.track || spot?.frame !== s.dropSpot?.frame) s.dropSpot = spot;
    };
    window.addEventListener('pointermove', move);
    return () => {
      window.removeEventListener('pointermove', move);
      s.dropSpot = null;
    };
  });

  /**
   * Where something of `kind` dropped at window point (`clientX`, `clientY`) would go: the track
   * there (or the matching one of its kind, or a new one past the last), at the frame there.
   * Null when the point isn't over the tracks.
   */
  export function spotAt(clientX: number, clientY: number, kind: Kind): DropSpot | null {
    if (!canvas || !tracksEl || !s.hasMedia) return null;
    const view = tracksEl.getBoundingClientRect();
    const r = canvas.getBoundingClientRect();
    if (clientX < r.left || clientX > r.right || clientY < view.top || clientY > view.bottom) return null;
    const x = clientX - r.left;
    const y = clientY - r.top;
    const { frame } = snapFrame(frameUnder(x), x, targets());
    const row = rowAt(y);
    let n: number;
    if (row) n = tl.trackNumber(row.track);
    else if (y < rows[0].y) n = kind === 'video' ? s.tracks.video.length + 1 : 1;
    else if (y > divideY && kind === 'audio') n = s.tracks.audio.length + 1;
    else n = 1;
    const count = kind === 'video' ? s.tracks.video.length : s.tracks.audio.length;
    return { track: tl.trackName(kind, Math.min(n, count + 1)), frame };
  }

  // Drawing

  function setup(c: HTMLCanvasElement, h: number) {
    const dpr = window.devicePixelRatio || 1;
    const [cw, ch] = [Math.round(width * dpr), Math.round(h * dpr)];
    if (c.width !== cw || c.height !== ch) {
      c.width = cw;
      c.height = ch;
    }
    const g = c.getContext('2d')!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, width, h);
    const css = getComputedStyle(c);
    const color = (name: string) => css.getPropertyValue(name).trim();
    return { g, color, font: css.getPropertyValue('--font') };
  }

  function drawRuler() {
    theme;
    const c = ruler;
    if (!c || !width) return;
    const { g, color, font } = setup(c, RULER);
    if (!s.clips.length) return;
    // Labelled ticks far enough apart to read, from single frames up to hours.
    const { major, minor } = rulerSteps(s.zoom, fps);
    const withFrames = major < 1;
    const t0 = Math.max(0, s.timeAt(0));
    const t1 = Math.min(s.duration, s.timeAt(width));

    g.fillStyle = color('--line-strong');
    if (minor) {
      for (let k = Math.floor(t0 / minor); k * minor <= t1 + 1e-9; k++) {
        const x = Math.round(s.xOf(k * minor));
        g.fillRect(x, RULER - 5, 1, 5);
      }
    }
    g.font = `500 11px ${font}`;
    g.textAlign = 'left';
    g.textBaseline = 'alphabetic';
    for (let k = Math.floor(t0 / major); k * major <= t1 + 1e-9; k++) {
      const t = k * major;
      const x = Math.round(s.xOf(t));
      g.fillStyle = color('--faint');
      g.fillRect(x, RULER - 11, 1, 11);
      g.fillStyle = color('--muted');
      g.fillText(withFrames ? timecode(Math.round(t * fps), fps, true) : clock(t), x + 4, RULER - 9);
    }

    // In and Out marks
    g.fillStyle = color('--accent');
    if (s.markedRange) {
      const x0 = s.xOf(s.markedRange[0] / fps);
      const x1 = s.xOf(s.markedRange[1] / fps);
      g.globalAlpha = 0.35;
      g.fillRect(x0, RULER - 4, x1 - x0, 4);
      g.globalAlpha = 1;
    }
    for (const [mark, side] of [
      [s.markIn, 1],
      [s.markOut, -1],
    ] as const) {
      if (mark === null) continue;
      // Out covers the frame it is on, so its bracket sits at that frame's end.
      const x = s.xOf((side < 0 ? mark + 1 : mark) / fps);
      g.fillRect(x - (side < 0 ? 2 : 0), 2, 2, RULER - 2);
      g.fillRect(side > 0 ? x : x - 7, 2, 7, 2);
      g.fillRect(side > 0 ? x : x - 7, RULER - 2, 7, 2);
    }
  }

  /** Close-ups the clips in view need, collected as they are drawn. */
  let wants = new Map<string, Want>();

  function draw() {
    theme;
    // A graphic's small picture arrived, or close-ups of a video.
    s.graphicStillCount;
    s.closeups.arrived;
    const c = canvas;
    if (!c || !width) return;
    const { g, color, font } = setup(c, height);
    wants = new Map();

    // Track lanes
    for (const row of rows) {
      g.fillStyle = color('--surface');
      g.fillRect(0, row.y - 2, width, row.h + 4);
    }
    g.fillStyle = color('--line');
    g.fillRect(0, Math.round(divideY), width, 1);

    if (!s.clips.length) {
      g.fillStyle = color('--faint');
      g.font = `500 13.5px ${font}`;
      g.textAlign = 'center';
      const text = s.loading
        ? `Reading ${s.loading}…`
        : s.hasMedia
          ? 'Drag files here from your media, or press + on one to put it at the playhead.'
          : 'Your videos, pictures and songs will appear here';
      g.fillText(text, width / 2, divideY + 4);
    }

    // A selected gap
    const gap = s.gap;
    if (gap) {
      const { y, h } = rowOf(gap.track);
      const x0 = s.xOf(gap.from / fps);
      const x1 = s.xOf(gap.to / fps);
      g.fillStyle = color('--range');
      g.fillRect(x0, y, x1 - x0, h);
      g.strokeStyle = color('--select');
      g.lineWidth = 1.5;
      g.setLineDash([4, 3]);
      g.strokeRect(x0 + 0.75, y + 0.75, x1 - x0 - 1.5, h - 1.5);
      g.setLineDash([]);
    }

    const selected = new Set(s.selected);
    for (const clip of s.clips) {
      const x0 = s.xOf(clip.at / fps);
      const x1 = s.xOf(tl.clipEnd(clip) / fps);
      if (x1 < -2 || x0 > width + 2) continue;
      const row = rowOf(clip.track);
      const m = s.mediaOf(clip.source);
      g.globalAlpha = s.isOff(clip.track) ? 0.4 : 1;
      if (row.kind === 'video') drawPicture(g, color, font, clip, m, row, x0, x1, selected.has(clip.id));
      else drawSound(g, color, font, clip, m, row, x0, x1, selected.has(clip.id));
      g.globalAlpha = 1;
    }
    s.closeups.want([...wants.values()]);

    // Locked tracks: stripes over their lanes, moving with the timeline.
    for (const row of rows) {
      if (s.isLocked(row.track)) stripe(g, color('--muted'), row.y - 2, row.h + 4);
    }

    // The marked range, over the clips
    const range = s.markedRange;
    if (range) {
      const x0 = s.xOf(range[0] / fps);
      const x1 = s.xOf(range[1] / fps);
      const top = rows[0].y - 2;
      const bottom = rows[rows.length - 1].y + rows[rows.length - 1].h + 2;
      g.fillStyle = color('--range');
      g.fillRect(x0, top, x1 - x0, bottom - top);
      g.fillStyle = color('--accent');
      g.globalAlpha = 0.5;
      g.fillRect(x0, top, 1, bottom - top);
      g.fillRect(x1 - 1, top, 1, bottom - top);
      g.globalAlpha = 1;
    }

    // The edges under the pointer, or being dragged
    const shown = drag?.kind === 'trim' ? drag.edges : s.tool !== 'blade' && hoverEdge ? [hoverEdge] : [];
    g.fillStyle = color('--select');
    for (const edge of shown) {
      const clip = s.clips.find((c) => c.id === edge.id);
      if (!clip) continue;
      const { y, h } = rowOf(clip.track);
      const x = s.xOf((edge.side === 'start' ? clip.at : tl.clipEnd(clip)) / fps);
      g.beginPath();
      g.roundRect(edge.side === 'start' ? x : x - 4, y - 1, 4, h + 2, 2);
      g.fill();
    }

    // Where a file dragged from the media pool would land (red on a locked track: it can't)
    const spot = s.dropSpot;
    const dropped = s.dragging !== null ? s.mediaOf(s.dragging) : undefined;
    const text = s.draggingText !== null;
    if (spot && (dropped || text)) {
      const x0 = s.xOf(spot.frame / fps);
      const x1 = s.xOf((spot.frame + (dropped ? s.placedLength(dropped) : s.textLength)) / fps);
      const { tracks, blocked } = dropped ? s.dropTarget(dropped.id, spot) : s.textTarget(spot);
      const ink = color(blocked ? '--danger' : '--accent');
      for (const track of blocked ? [blocked] : tracks) {
        const { y, h } = rowOf(track);
        g.fillStyle = ink;
        g.globalAlpha = 0.28;
        g.beginPath();
        g.roundRect(x0, y, Math.max(2, x1 - x0), h, 5);
        g.fill();
        g.globalAlpha = 1;
        g.strokeStyle = ink;
        g.lineWidth = 1.5;
        g.stroke();
      }
    }

    // The selection box
    if (box) {
      g.fillStyle = color('--accent');
      g.globalAlpha = 0.12;
      g.fillRect(box.x0, box.y0, box.x1 - box.x0, box.y1 - box.y0);
      g.globalAlpha = 0.9;
      g.strokeStyle = color('--accent');
      g.lineWidth = 1;
      g.strokeRect(Math.round(box.x0) + 0.5, Math.round(box.y0) + 0.5, Math.round(box.x1 - box.x0) - 1, Math.round(box.y1 - box.y0) - 1);
      g.globalAlpha = 1;
    }
  }

  function drawPicture(
    g: CanvasRenderingContext2D,
    color: (n: string) => string,
    font: string,
    clip: Clip,
    m: Media | undefined,
    row: Row,
    x0: number,
    x1: number,
    selected: boolean,
  ) {
    const { y, h } = row;
    const w = x1 - x0;
    const still = m?.info.kind === 'image';
    if (clip.text) return drawText(g, color, font, clip, clip.text, row, x0, x1, selected);
    g.save();
    g.beginPath();
    g.roundRect(x0 + 0.5, y, Math.max(1, w - 1), h, 5);
    g.clip();
    g.fillStyle = color(still ? '--clip-still' : '--clip-video');
    g.fillRect(x0, y, w, h);
    if (m?.missing) stripes(g, color, x0, x1, y, h);

    const strip = m?.filmstrip;
    if (m && strip && h > 20) {
      const tileW = (h * strip.cellWidth) / strip.cellHeight;
      const frameW = s.zoom / fps;
      // Zoomed in close, the exact frames (close-ups), once read; until then the filmstrip's nearest.
      const step = closeupStep(tileW / frameW, strip.interval * fps, m.info.width, m.info.height);
      /** Draws source frame `f`'s picture at `x`, `w` wide: all of it, or its left part when `w` is less than a picture. */
      const picture = (f: number, x: number, w: number) => {
        const part = Math.min(1, w / tileW);
        if (step) {
          const spot = closeupSpot(f, step);
          const key = Closeups.key(m.id, fps, step, spot.strip);
          const image = s.closeups.get(key);
          if (image) {
            const cw = image.width / PER_STRIP;
            g.drawImage(image, spot.cell * cw, 0, cw * part, image.height, x, y, w, h);
            return;
          }
          if (!wants.has(key)) wants.set(key, { key, path: m.info.path, start: spot.first / fps, step: step / fps });
        }
        const cell = clamp(Math.round(f / fps / strip.interval), 0, strip.count - 1);
        const sx = (cell % strip.columns) * strip.cellWidth;
        const sy = Math.floor(cell / strip.columns) * strip.cellHeight;
        g.drawImage(strip.image, sx, sy, strip.cellWidth * part, strip.cellHeight, x, y, w, h);
      };
      const right = Math.min(x1, width);
      if (frameW >= tileW) {
        // A frame wider than its picture: each frame's picture fills its own stretch, with a line where the next frame starts.
        for (let f = clip.start + Math.max(0, Math.floor(-x0 / frameW)), fx = x0 + (f - clip.start) * frameW; fx < right; f++, fx += frameW) {
          for (let x = fx; x < Math.min(fx + frameW, right); x += tileW) picture(f, x, Math.min(tileW, fx + frameW - x));
          g.fillStyle = 'rgb(10 9 16 / 0.85)';
          g.fillRect(Math.round(fx) - 1, y, 2, h);
        }
      } else {
        // Pictures side by side from the clip's start, each showing the frame at its left edge.
        const first = Math.max(0, Math.floor(-x0 / tileW));
        for (let k = first, x = x0 + k * tileW; x < right; k++, x += tileW) {
          picture(clip.start + Math.floor(((x - x0) / s.zoom) * fps + 1e-6), x, tileW);
        }
      }
    }
    const image = clip.graphic ? s.graphicStill(clip.graphic) : m?.still;
    if (image && h > 20) {
      // The same picture again and again.
      const tileW = Math.max(8, (h * image.width) / image.height);
      const first = Math.max(0, Math.floor(-x0 / tileW));
      for (let k = first, x = x0 + k * tileW; x < Math.min(x1, width); k++, x += tileW) g.drawImage(image, x, y, tileW, h);
    }

    // Fades: a shaded wedge from the edge under a light ramp, rising as the picture fades in
    // (or falling as it fades out).
    const [fadeIn, fadeOut] = tl.fadesOf(clip, fps);
    for (const [edge, frames] of [
      [x0, fadeIn],
      [x1, fadeOut],
    ] as const) {
      if (!frames) continue;
      const fx = edge + (edge === x0 ? 1 : -1) * (frames / fps) * s.zoom;
      g.beginPath();
      g.moveTo(edge, y);
      g.lineTo(fx, y);
      g.lineTo(edge, y + h);
      g.fillStyle = 'rgb(10 9 16 / 0.55)';
      g.fill();
      g.beginPath();
      g.moveTo(edge, y + h);
      g.lineTo(fx, y);
      g.strokeStyle = 'rgb(255 255 255 / 0.9)';
      g.lineWidth = 1.5;
      g.stroke();
    }

    if (h > 20) label(g, font, clip, m, x0, x1, y + 4);
    g.restore();
    outline(g, color, x0, x1, y, h, selected, m?.missing ? '--warn' : still ? '--clip-still-line' : '--clip-video-line');
  }

  /** A text clip: its own colour, a "T" and its words, and a shade at each end that fades. */
  function drawText(
    g: CanvasRenderingContext2D,
    color: (n: string) => string,
    font: string,
    clip: Clip,
    text: TextStyle,
    row: Row,
    x0: number,
    x1: number,
    selected: boolean,
  ) {
    const { y, h } = row;
    const w = x1 - x0;
    g.save();
    g.beginPath();
    g.roundRect(x0 + 0.5, y, Math.max(1, w - 1), h, 5);
    g.clip();
    g.fillStyle = color('--clip-text');
    g.fillRect(x0, y, w, h);
    // The fades, as shades darkest at the clip's ends.
    for (const [secs, at, dir] of [
      [text.fadeIn, x0, 1],
      [text.fadeOut, x1, -1],
    ] as const) {
      const fw = Math.min(w / 2, secs * s.zoom);
      if (fw < 2) continue;
      const shade = g.createLinearGradient(at, 0, at + dir * fw, 0);
      shade.addColorStop(0, 'rgb(0 0 0 / 0.28)');
      shade.addColorStop(1, 'rgb(0 0 0 / 0)');
      g.fillStyle = shade;
      g.fillRect(Math.min(at, at + dir * fw), y, fw, h);
    }
    if (h > 14) {
      const lx = Math.max(x0, 0) + 7;
      const room = Math.min(x1, width) - lx - 8;
      const mid = y + Math.min(h / 2, 12);
      g.fillStyle = color('--ink');
      g.textAlign = 'left';
      g.textBaseline = 'middle';
      if (room > 12) {
        g.font = `800 12px ${font}`;
        g.fillText('T', lx, mid);
      }
      g.font = `600 11.5px ${font}`;
      const words = room > 30 ? shorten(g, firstLine(text), room - 14) : '';
      if (words) g.fillText(words, lx + 13, mid);
      g.textBaseline = 'alphabetic';
    }
    g.restore();
    outline(g, color, x0, x1, y, h, selected, '--clip-text-line');
  }

  function drawSound(
    g: CanvasRenderingContext2D,
    color: (n: string) => string,
    font: string,
    clip: Clip,
    m: Media | undefined,
    row: Row,
    x0: number,
    x1: number,
    selected: boolean,
  ) {
    const { y, h } = row;
    const w = x1 - x0;
    g.save();
    g.beginPath();
    g.roundRect(x0 + 0.5, y, Math.max(1, w - 1), h, 5);
    g.clip();
    g.fillStyle = color('--clip-audio');
    g.fillRect(x0, y, w, h);
    if (m?.missing) stripes(g, color, x0, x1, y, h);

    const sound = m?.wave;
    if (sound) {
      const mid = y + h / 2;
      // Turned down, it looks it.
      const amp = (h / 2 - 3) * Math.min(1, tl.volumeOf(clip));
      const step = 2;
      g.fillStyle = color('--clip-audio-wave');
      g.beginPath();
      // Bars on whole pixels, so they stay crisp wherever the clip starts.
      for (let x = Math.ceil(Math.max(x0, 0)); x < Math.min(x1, width); x += step) {
        const t = clip.start / fps + (x - x0) / s.zoom;
        const a = Math.max(0.5, loudnessIn(sound, t, t + step / s.zoom) * amp);
        g.rect(x, mid - a, step - 1, a * 2);
      }
      g.fill();
    }
    // Its file's name: the song, or the video this sound came from.
    if (h > 20) label(g, font, clip, m, x0, x1, y + 3);
    g.restore();
    outline(g, color, x0, x1, y, h, selected, m?.missing ? '--warn' : '--clip-audio-line');
  }

  /**
   * A clip's file name and length, in its top left corner and kept in view when the clip starts
   * off screen. Short of room, the length goes first, then the name is shortened.
   */
  function label(g: CanvasRenderingContext2D, font: string, clip: Clip, m: Media | undefined, x0: number, x1: number, y: number) {
    const length = clockTenths(tl.clipLength(clip) / fps);
    g.font = `600 11px ${font}`;
    const lx = Math.max(x0, 0) + 6;
    const room = Math.min(x1, width) - lx - 10;
    if (room < 24) return;
    const name = clip.graphic?.name ?? (m?.missing ? `Missing: ${m.info.name}` : m?.info.name);
    let text = name ? `${name} · ${length}` : length;
    if (g.measureText(text).width > room) text = shorten(g, name ?? length, room);
    if (!text) return;
    const tw = g.measureText(text).width;
    g.fillStyle = 'rgb(10 9 16 / 0.62)';
    g.beginPath();
    g.roundRect(lx - 4, y, tw + 8, 16, 4);
    g.fill();
    g.fillStyle = '#f1effa';
    g.textAlign = 'left';
    g.fillText(text, lx, y + 12);
  }

  /** Warning stripes across a clip whose file is missing (see `Media.missing`). */
  function stripes(g: CanvasRenderingContext2D, color: (n: string) => string, x0: number, x1: number, y: number, h: number) {
    const gap = 12;
    g.strokeStyle = color('--warn');
    g.globalAlpha = 0.28;
    g.lineWidth = 4;
    g.beginPath();
    const from = Math.floor((Math.max(x0, -h) - h) / gap) * gap;
    for (let x = from; x < Math.min(x1, width + h); x += gap) {
      g.moveTo(x, y + h);
      g.lineTo(x + h, y);
    }
    g.stroke();
    g.globalAlpha = 1;
  }

  /** `text` cut short with an ellipsis to fit in `room` pixels; empty when even a little won't fit. */
  /** Diagonal stripes across the lane from `y`, `h` high: a locked track. They move with the timeline. */
  function stripe(g: CanvasRenderingContext2D, ink: string, y: number, h: number) {
    const step = 8;
    g.save();
    g.beginPath();
    g.rect(0, y, width, h);
    g.clip();
    g.strokeStyle = ink;
    g.globalAlpha = 0.3;
    g.lineWidth = 1;
    g.beginPath();
    for (let x = -(s.scroll % step) - h; x < width + step; x += step) {
      g.moveTo(x, y + h);
      g.lineTo(x + h, y);
    }
    g.stroke();
    g.restore();
  }

  function shorten(g: CanvasRenderingContext2D, text: string, room: number) {
    if (g.measureText(text).width <= room) return text;
    let keep = text.length - 1;
    while (keep >= 3 && g.measureText(`${text.slice(0, keep).trimEnd()}…`).width > room) keep--;
    return keep >= 3 ? `${text.slice(0, keep).trimEnd()}…` : '';
  }

  function outline(
    g: CanvasRenderingContext2D,
    color: (n: string) => string,
    x0: number,
    x1: number,
    y: number,
    h: number,
    selected: boolean,
    line: string,
  ) {
    g.strokeStyle = color(selected ? '--select' : line);
    g.lineWidth = selected ? 2 : 1;
    const inset = selected ? 1 : 0.5;
    g.beginPath();
    g.roundRect(x0 + inset, y + inset, Math.max(1, x1 - x0 - inset * 2), h - inset * 2, 5);
    g.stroke();
  }

  // Pointer

  /** Things worth snapping to: cuts (except those of clips `skip`), the playhead, and In and Out. */
  function targets(skip: readonly number[] = []): number[] {
    const list = tl.edges(s.clips.filter((c) => !skip.includes(c.id))).concat(s.playheadFrame);
    return list.concat(marks());
  }

  function marks(): number[] {
    const list: number[] = [];
    if (s.markIn !== null) list.push(s.markIn);
    if (s.markOut !== null) list.push(s.markOut + 1);
    return list;
  }

  /** `frame` (at pixel `x`), moved onto a nearby target when snapping is on. */
  function snapFrame(frame: number, x: number, list: number[]): { frame: number; snapped: boolean } {
    if (!s.snapping) return { frame, snapped: false };
    const reachFrames = (SNAP / s.zoom) * fps;
    const hit = tl.nearest(s.timeAt(x) * fps, list, reachFrames);
    return hit === null ? { frame, snapped: false } : { frame: hit, snapped: true };
  }

  /** The timeline frame under pixel `x`, not kept inside the timeline: a drag can go past its end. */
  function frameUnder(x: number) {
    return Math.max(0, Math.round(s.timeAt(x) * fps));
  }

  function local(e: PointerEvent, el: HTMLElement) {
    const r = el.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  /** The track row at height `y`, or null between rows and in the empty room. */
  function rowAt(y: number): Row | null {
    return rows.find((r) => y >= r.y - ROW_GAP / 2 && y < r.y + r.h + ROW_GAP / 2) ?? null;
  }

  /**
   * The track of `kind` nearest height `y`, for a clip dragged there: above the top video track
   * (or below the bottom sound track) is a new one.
   */
  function trackAt(y: number, kind: Kind): Track {
    const list = rows.filter((r) => r.kind === kind);
    if (kind === 'video' && y < list[0].y - ROW_GAP) return tl.trackName('video', list.length + 1);
    const last = list[list.length - 1];
    if (kind === 'audio' && y > last.y + last.h + ROW_GAP) return tl.trackName('audio', list.length + 1);
    const middle = (r: Row) => r.y + r.h / 2;
    return list.reduce((best, r) => (Math.abs(y - middle(r)) < Math.abs(y - middle(best)) ? r : best)).track;
  }

  function clipUnder(x: number, y: number): Clip | null {
    const row = rowAt(y);
    return row ? tl.clipAt(s.clips, row.track, s.timeAt(x) * fps) : null;
  }

  /**
   * The clip edge within reach of pixel `x` on the track at `y`. Where two clips touch, just right
   * of the cut grabs the start of the clip after it and just left the end of the one before; next
   * to a gap, either side grabs the edge.
   */
  function edgeAt(x: number, y: number): Edge | null {
    const row = rowAt(y);
    if (!row || s.isLocked(row.track)) return null;
    const list = tl.onTrack(s.clips, row.track);
    let best: Edge | null = null;
    let bestDistance = GRAB + 1;
    const consider = (edge: Edge, d: number) => {
      if (d <= GRAB && d < bestDistance) {
        best = edge;
        bestDistance = d;
      }
    };
    for (const c of list) {
      const end = tl.clipEnd(c);
      const ds = x - s.xOf(c.at / fps);
      const de = x - s.xOf(end / fps);
      if (ds >= 0 || !list.some((o) => tl.clipEnd(o) === c.at)) consider({ id: c.id, side: 'start' }, Math.abs(ds));
      if (de < 0 || !list.some((o) => o.at === end)) consider({ id: c.id, side: 'end' }, Math.abs(de));
    }
    return best;
  }

  function onrulerdown(e: PointerEvent) {
    if (!s.clips.length || e.button !== 0) return;
    ruler!.setPointerCapture(e.pointerId);
    drag = { kind: 'scrub' };
    scrubTo(local(e, ruler!).x);
  }

  function onrulermove(e: PointerEvent) {
    if (drag?.kind === 'scrub') scrubTo(local(e, ruler!).x);
  }

  function onpointerdown(e: PointerEvent) {
    if (!s.clips.length || e.button !== 0) return;
    const { x, y } = local(e, canvas!);
    canvas!.setPointerCapture(e.pointerId);
    lastX = x;
    lastY = y;

    if (s.tool === 'blade') {
      const clip = clipUnder(x, y);
      const frame = snapFrame(s.frameAt(x), x, targets()).frame;
      if (e.shiftKey) s.splitAt(frame);
      else if (clip) s.bladeAt(clip.id, frame);
      return;
    }
    const edge = edgeAt(x, y);
    if (edge) return startTrim(edge, s.tool === 'trim', x);

    const clip = clipUnder(x, y);
    if (clip && s.isLocked(clip.track)) {
      // Its track is locked: selecting it says so, and the press is one on empty space.
      s.select(clip.id);
    } else if (clip) {
      const mode = e.ctrlKey || e.metaKey ? 'toggle' : e.shiftKey ? 'extend' : 'only';
      // Pressing a clip that's already selected keeps the selection, so several can be dragged;
      // letting go without dragging then selects just that one.
      let reselect: (() => void) | null = null;
      if (mode === 'only' && s.selected.includes(clip.id)) reselect = () => s.select(clip.id, 'only');
      else s.select(clip.id, mode);
      if (s.tool === 'select' && s.selected.includes(clip.id)) {
        drag = { kind: 'press', x, y, frame: s.timeAt(x) * fps, id: clip.id, reselect };
      }
      return;
    }
    // Empty space: a click selects the gap there (or nothing); a drag draws a selection box.
    // With Ctrl or Shift the box adds to what is selected.
    const adding = e.ctrlKey || e.metaKey || e.shiftKey;
    const row = rowAt(y);
    const gap = row ? tl.gapAt(s.clips, row.track, s.timeAt(x) * fps) : null;
    if (!adding) {
      if (gap) s.selectGap(gap);
      else s.clearSelection();
    }
    drag = { kind: 'box', x, y, base: adding ? s.selected : [] };
  }

  function onpointermove(e: PointerEvent) {
    if (!s.hasMedia) return;
    const { x, y } = local(e, canvas!);
    lastX = x;
    lastY = y;
    if (drag?.kind === 'trim') return trimTo(x);
    if (drag?.kind === 'move') return moveTo(x, y, e.ctrlKey || e.metaKey);
    if (drag?.kind === 'box') return boxTo(x, y);
    if (drag?.kind === 'press') {
      if (Math.abs(x - drag.x) > DRAG_START || Math.abs(y - drag.y) > DRAG_START) startMove(drag, x, y, e.ctrlKey || e.metaKey);
      return;
    }
    hover = { x, y };
    const edge = s.tool !== 'blade' ? edgeAt(x, y) : null;
    if (edge?.id !== hoverEdge?.id || edge?.side !== hoverEdge?.side) hoverEdge = edge;
    snapLine = bladeFrame !== null && s.snapping ? snapGuide(x) : null;
  }

  function snapGuide(x: number) {
    const r = snapFrame(s.frameAt(x), x, targets());
    return r.snapped ? r.frame : null;
  }

  function onpointerup() {
    if (drag?.kind === 'trim' || drag?.kind === 'move') {
      s.commitFrom(drag.before);
      s.peek = null;
      drag.release();
    } else if (drag?.kind === 'press') {
      drag.reselect?.();
    }
    drag = null;
    box = null;
    snapLine = null;
    note = null;
  }

  function onpointerleave() {
    if (!drag) {
      hover = null;
      hoverEdge = null;
      snapLine = null;
    }
  }

  /** Ctrl switches a move between covering and re-ordering; Escape calls off a drag. */
  function onkey(e: KeyboardEvent) {
    if (drag?.kind === 'move' && (e.key === 'Control' || e.key === 'Meta')) moveTo(lastX, lastY, e.type === 'keydown');
    if (e.type === 'keydown' && e.key === 'Escape' && (drag?.kind === 'move' || drag?.kind === 'trim')) {
      e.stopPropagation();
      s.showClips(drag.before.clips);
      s.peek = null;
      drag.release();
      drag = null;
      snapLine = null;
      note = null;
    }
  }

  /** Stretches the selection box to the pointer, and selects every clip it touches. */
  function boxTo(x: number, y: number) {
    if (drag?.kind !== 'box') return;
    if (!box && Math.abs(x - drag.x) <= DRAG_START && Math.abs(y - drag.y) <= DRAG_START) return;
    const [x0, x1] = [Math.min(drag.x, x), Math.max(drag.x, x)];
    const [y0, y1] = [Math.min(drag.y, y), Math.max(drag.y, y)];
    box = { x0, y0, x1, y1 };
    const tracks = rows.filter((r) => r.y < y1 && r.y + r.h > y0).map((r) => r.track);
    const touched = tl.clipsIn(s.clips, tracks, s.timeAt(x0) * fps, s.timeAt(x1) * fps).map((c) => c.id);
    s.selectMany([...new Set([...drag.base, ...touched])]);
  }

  function scrubTo(x: number) {
    // The playhead snaps to cuts and marks, but not to itself.
    const { frame, snapped } = snapFrame(s.frameAt(x), x, targets().filter((f) => f !== s.playheadFrame));
    snapLine = snapped ? frame : null;
    onseek(frame / fps);
  }

  // Trimming

  /**
   * Grabs a clip edge, and when the clip is selected, the same edge of the other selected clips
   * that line up with it (a picture and its sound, say). With `ripple` (the trim tool) what
   * follows on the track moves with the edge.
   */
  function startTrim(edge: Edge, ripple: boolean, x: number) {
    const clip = s.clips.find((c) => c.id === edge.id)!;
    const edges = tl.edgesWith(s.clips, edge, s.selected);
    const from = edge.side === 'start' ? clip.at : tl.clipEnd(clip);
    // What moves during the drag isn't worth snapping to.
    const fixed = s.clips.filter((c) => !edges.some((e) => e.id === c.id) && (!ripple || tl.clipEnd(c) <= from));
    const list = tl.edges(fixed).concat(s.playheadFrame, marks()).filter((f) => f !== from);
    drag = {
      kind: 'trim',
      main: edge,
      edges,
      before: s.snapshot(),
      from,
      ripple,
      targets: list,
      release: s.holdZoom(),
    };
    trimTo(x);
  }

  /**
   * Moves the grabbed edge to the pointer. With ripple, trimming a start keeps the clip where it
   * is and changes which frame it starts on, and everything after it moves along.
   */
  function trimTo(x: number) {
    if (drag?.kind !== 'trim') return;
    const { main, edges, before, from, ripple, targets: list } = drag;
    const { frame, snapped } = snapFrame(frameUnder(x), x, list);
    const result = tl.trim(before.clips, edges, frame - from, ripple, s.bounds);
    s.showClips(result.clips);
    const now = result.clips.find((c) => c.id === main.id)!;
    snapLine = snapped && !(ripple && main.side === 'start') ? frame : null;
    // The viewer shows the frame at the edge: the clip's new first or last frame (of its
    // picture, when a sound edge was grabbed with it).
    const picture = edges.map((e) => result.clips.find((c) => c.id === e.id)!).find((c) => tl.kindOf(c.track) === 'video');
    s.peek = picture ? { clip: picture.id, frame: main.side === 'start' ? picture.start : picture.end - 1 } : null;
    // How much longer or shorter the clip got, and its length now.
    const was = before.clips.find((c) => c.id === main.id)!;
    const longer = tl.clipLength(now) - tl.clipLength(was);
    note = { x: clamp(x, 60, width - 60), text: `${signed(longer)} · ${clockTenths(tl.clipLength(now) / fps)}` };
  }

  // Moving

  function startMove(press: Extract<Drag, { kind: 'press' }>, x: number, y: number, reorder: boolean) {
    const before = s.snapshot();
    const ids = s.selected;
    const moving = before.clips.filter((c) => ids.includes(c.id));
    const pressed = moving.find((c) => c.id === press.id);
    if (!moving.length || !pressed) return;
    const first = Math.min(...moving.map((c) => c.at));
    const tracks = [...new Set(moving.map((c) => c.track))];
    const rest = tl.rippleRemove(before.clips, ids);
    drag = {
      kind: 'move',
      before,
      ids,
      moving,
      rest,
      track: pressed.track,
      grab: press.frame - first,
      first,
      last: Math.max(...moving.map(tl.clipEnd)),
      targets: targets(ids),
      points: tl.insertPoints(rest, tracks),
      release: s.holdZoom(),
    };
    moveTo(x, y, reorder);
  }

  /**
   * How many tracks up (or down, for sound: the clips' tracks mirror each other) the pointer at
   * height `y` takes the dragged clips, kept so every clip stays on a track, or one new one.
   */
  function trackSteps(move: Extract<Drag, { kind: 'move' }>, y: number) {
    const kind = tl.kindOf(move.track);
    let steps = tl.trackNumber(trackAt(y, kind)) - tl.trackNumber(move.track);
    let lo = -Infinity;
    let hi = Infinity;
    for (const c of move.moving) {
      const n = tl.trackNumber(c.track);
      const count = tl.kindOf(c.track) === 'video' ? s.tracks.video.length : s.tracks.audio.length;
      lo = Math.max(lo, 1 - n);
      hi = Math.min(hi, count + 1 - n);
    }
    steps = lo <= hi ? clamp(steps, lo, hi) : 0;
    // Never onto a locked track: back toward where they are until every clip lands on an open one.
    const open = (k: number) => move.moving.every((c) => !s.isLocked(tl.trackName(tl.kindOf(c.track), tl.trackNumber(c.track) + k)));
    while (steps !== 0 && !open(steps)) steps -= Math.sign(steps);
    return steps;
  }

  /**
   * Puts the dragged clips where the pointer is. Normally they cover what they land on and leave
   * a gap behind (as in Resolve), and go up or down tracks with the pointer. With Ctrl they
   * re-order: they go in at the nearest cut of their own tracks, the clips there move along to
   * make room, and the gap they left closes.
   */
  function moveTo(x: number, y: number, reorder: boolean) {
    if (drag?.kind !== 'move') return;
    const { before, ids, moving, rest, grab, first, last, points, track } = drag;
    const want = s.timeAt(x) * fps - grab;
    const noteX = clamp(x, 80, width - 80);
    reordering = reorder;
    if (reorder) {
      const at = tl.nearest(want, points, Infinity) ?? 0;
      s.showClips(tl.insertAt(rest, moving, at, s.ids));
      snapLine = at;
      note = { x: noteX, text: `Re-order · in at ${timecode(at, fps, true)}` };
      return;
    }
    let d = Math.round(want) - first;
    snapLine = null;
    if (s.snapping) {
      // Snap whichever end of the moving clips is nearer something.
      const reach = (SNAP / s.zoom) * fps;
      const a = tl.nearest(first + d, drag.targets, reach);
      const b = tl.nearest(last + d, drag.targets, reach);
      const da = a === null ? Infinity : a - (first + d);
      const db = b === null ? Infinity : b - (last + d);
      if (a !== null && Math.abs(da) <= Math.abs(db)) {
        d += da;
        snapLine = a;
      } else if (b !== null) {
        d += db;
        snapLine = b;
      }
    }
    const steps = trackSteps(drag, y);
    const to = (c: Clip) => tl.trackName(tl.kindOf(c.track), tl.trackNumber(c.track) + steps);
    const result = tl.moveOver(before.clips, ids, d, s.ids, to);
    s.showClips(result.clips);
    const landed = to(moving.find((c) => c.track === track) ?? moving[0]);
    const count = tl.kindOf(landed) === 'video' ? s.tracks.video.length : s.tracks.audio.length;
    const where = steps ? ` · ${tl.trackNumber(landed) > count ? `new track ${landed}` : landed}` : '';
    note = { x: noteX, text: `${signed(result.delta)}${where} · Ctrl to re-order` };
  }

  function signed(frames: number) {
    const sign = frames > 0 ? '+' : frames < 0 ? '−' : '±';
    return `${sign}${timecode(Math.abs(frames), fps, true)}`;
  }

  // Track headers

  function removeTrack(track: Track) {
    const had = s.clips.some((c) => c.track === track);
    if (s.removeTrack(track) && had) s.tell(`${track} and its clips were removed. Ctrl+Z brings them back.`);
  }

  function toggleTitle(row: Row) {
    const off = s.isOff(row.track);
    if (row.kind === 'video') return off ? `Show ${row.track}` : `Hide ${row.track} in the video`;
    return off ? `Unmute ${row.track}` : `Mute ${row.track}`;
  }

  function lockTitle(row: Row) {
    return s.isLocked(row.track) ? `Unlock ${row.track}` : `Lock ${row.track}, so its clips can't be changed`;
  }

  // Toolbar

  const zoomSteps = 1000;
  const zoomValue = $derived(
    s.maxZoom > s.fitZoom ? (Math.log(s.zoom / s.fitZoom) / Math.log(s.maxZoom / s.fitZoom)) * zoomSteps : 0,
  );
  const zoomFill = $derived(`${(zoomValue / zoomSteps) * 100}%`);

  function onzoominput(e: Event) {
    const v = Number((e.currentTarget as HTMLInputElement).value) / zoomSteps;
    s.zoomTo(s.fitZoom * Math.pow(s.maxZoom / s.fitZoom, v));
  }

  const summary = $derived.by(() => {
    if (!s.clips.length) return '';
    const n = s.clipCount;
    return `${n} clip${n === 1 ? '' : 's'}`;
  });

  const tools = [
    { id: 'select', icon: 'pointer', title: 'Selection: click clips, drag across empty space to select several, drag clips and their edges (A)' },
    { id: 'trim', icon: 'trimTool', title: 'Trim: dragging an edge moves everything after it too (T)' },
    { id: 'blade', icon: 'scissors', title: 'Blade: click a clip to cut it there; Shift+click cuts every track (B)' },
  ] as const;
</script>

<svelte:window onkeydown={onkey} onkeyup={onkey} />

<section class="timeline" class:disabled={!s.hasMedia} aria-label="Timeline">
  <div class="toolbar">
    <div class="seg" role="group" aria-label="Tool">
      {#each tools as tool (tool.id)}
        <button class:on={s.tool === tool.id} onclick={() => (s.tool = tool.id)} title={tool.title} aria-pressed={s.tool === tool.id}>
          <Icon name={tool.icon} size={15} />
        </button>
      {/each}
    </div>

    <span class="sep"></span>
    <button class="btn btn-sm" onclick={() => s.splitAtPlayhead()} disabled={!s.clips.length} title="Split at the playhead: the selected clips, or every clip there (Ctrl+B)">
      <Icon name="scissors" size={14} /> Split
    </button>
    <button class="btn btn-sm" onclick={() => s.deleteSelected(false)} disabled={!s.canDelete} title="Delete the selected clips, or In to Out, and leave a gap (Backspace)">
      <Icon name="trash" size={14} /> Delete
    </button>
    <button class="btn btn-sm" onclick={() => s.deleteSelected(true)} disabled={!s.canDelete} title="Ripple delete: remove them and close the gap (Delete)">
      <Icon name="rippleDelete" size={14} /> Ripple delete
    </button>

    <span class="sep"></span>
    <button class="btn btn-sm btn-ghost" onclick={() => s.setMarkIn()} disabled={!s.clips.length} title="Mark In at the playhead (I)">
      <Icon name="markIn" size={15} /> In
    </button>
    <button class="btn btn-sm btn-ghost" onclick={() => s.setMarkOut()} disabled={!s.clips.length} title="Mark Out at the playhead (O)">
      Out <Icon name="markOut" size={15} />
    </button>
    {#if s.markIn !== null || s.markOut !== null}
      <button class="btn btn-sm btn-ghost icon" onclick={() => s.clearMarks()} title="Clear In and Out (Alt+X)" aria-label="Clear In and Out">
        <Icon name="x" size={14} />
      </button>
    {/if}

    <span class="sep"></span>
    <button class="btn btn-sm btn-ghost icon" onclick={() => s.undo()} disabled={!s.undoCount} title="Undo (Ctrl+Z)" aria-label="Undo">
      <Icon name="undo" size={15} />
    </button>
    <button class="btn btn-sm btn-ghost icon" onclick={() => s.redo()} disabled={!s.redoCount} title="Redo (Ctrl+Shift+Z)" aria-label="Redo">
      <Icon name="redo" size={15} />
    </button>

    <span class="summary num">{summary}</span>

    <button class="btn btn-sm btn-ghost icon" class:on={s.snapping} onclick={() => (s.snapping = !s.snapping)} title="Snapping: {s.snapping ? 'on' : 'off'} (N)" aria-pressed={s.snapping}>
      <Icon name="magnet" size={15} />
    </button>
    <div class="zoom">
      <button class="btn btn-sm btn-ghost icon" onclick={() => s.zoomOut()} title="Zoom out (Ctrl+−)" aria-label="Zoom out">
        <Icon name="zoomOut" size={15} />
      </button>
      <input type="range" aria-label="Zoom" min="0" max={zoomSteps} step="1" value={zoomValue} style:--fill={zoomFill} oninput={onzoominput} />
      <button class="btn btn-sm btn-ghost icon" onclick={() => s.zoomIn()} title="Zoom in (Ctrl+=)" aria-label="Zoom in">
        <Icon name="zoomIn" size={15} />
      </button>
      <button class="btn btn-sm btn-ghost icon" class:on={s.fitted} onclick={() => s.zoomToFit()} title="Fit the whole timeline (Shift+Z)" aria-label="Fit the whole timeline">
        <Icon name="fit" size={15} />
      </button>
    </div>
  </div>

  <div class="body" style:--head-w="{HEAD_W}px">
    <div class="head-tc num">{s.clips.length ? timecode(s.playheadFrame, fps, true) : ''}</div>
    <canvas
      class="ruler"
      bind:this={ruler}
      style:width="{width}px"
      style:height="{RULER}px"
      aria-hidden="true"
      onpointerdown={onrulerdown}
      onpointermove={onrulermove}
      onpointerup={onpointerup}
      onpointercancel={onpointerup}
    ></canvas>

    <div class="tracks" bind:this={tracksEl}>
      <div class="tracks-inner" style:height="{height}px">
        <div class="heads">
          <button class="add" style:top="3px" onclick={() => s.addTrack('video')} disabled={!s.hasMedia} title="Add a video track on top">
            <Icon name="plus" size={12} /> Video track
          </button>
          {#each rows as row (row.track)}
            {@const off = s.isOff(row.track)}
            {@const locked = s.isLocked(row.track)}
            <div class="head" class:off class:locked style:top="{row.y}px" style:height="{row.h}px">
              <span class="name">{row.track}</span>
              <button class="tiny lock" onclick={() => s.toggleLock(row.track)} title={lockTitle(row)} aria-label={lockTitle(row)} aria-pressed={locked}>
                <Icon name={locked ? 'lock' : 'unlock'} size={13} />
              </button>
              <button class="tiny toggle" onclick={() => s.toggleTrack(row.track)} title={toggleTitle(row)} aria-label={toggleTitle(row)} aria-pressed={off}>
                <Icon name={row.kind === 'video' ? (off ? 'eyeOff' : 'eye') : off ? 'mute' : 'volume'} size={13} />
              </button>
              {#if s.tracks[row.kind].length > 1 && !locked}
                <button class="tiny remove" onclick={() => removeTrack(row.track)} title="Remove {row.track} and its clips" aria-label="Remove {row.track}">
                  <Icon name="x" size={12} />
                </button>
              {:else}
                <span class="tiny-room"></span>
              {/if}
            </div>
          {/each}
          <button class="add" style:top="{height - ZONE + 3}px" onclick={() => s.addTrack('audio')} disabled={!s.hasMedia} title="Add a sound track at the bottom">
            <Icon name="plus" size={12} /> Sound track
          </button>
        </div>

        <div class="lanes" bind:this={lanes} bind:clientWidth={s.viewWidth}>
          <canvas
            bind:this={canvas}
            style:cursor
            aria-label="Timeline with {summary || 'nothing on it yet'}. Use the toolbar or the keyboard shortcuts to edit."
            {onpointerdown}
            {onpointermove}
            {onpointerup}
            onpointercancel={onpointerup}
            {onpointerleave}
          ></canvas>
        </div>
      </div>
    </div>

    <div class="overlay" style:width="{width}px">
      {#if s.clips.length && playheadX >= -1 && playheadX <= width + 1}
        <div class="playhead" style:transform="translateX({Math.round(playheadX)}px)">
          {#if s.zoom / fps >= 6}<b style:width="{s.zoom / fps}px" style:height="{RULER}px"></b>{/if}<i></i>
        </div>
      {/if}
      {#if bladeFrame !== null}
        <div class="guide blade" style:transform="translateX({Math.round(s.xOf(bladeFrame / fps))}px)" style:top="{RULER}px"></div>
      {/if}
      {#if snapLine !== null}
        <div class="guide snap" class:insert={drag?.kind === 'move' && reordering} style:transform="translateX({Math.round(s.xOf(snapLine / fps))}px)"></div>
      {/if}
      {#if note}
        <span class="trim-note num" style:left="{note.x}px">{note.text}</span>
      {/if}
    </div>
  </div>

  <div class="scroller" bind:this={scroller} bind:clientWidth={barWidth} onscroll={onscrollbar} aria-hidden="true">
    <div style:width="{bar.width}px"></div>
  </div>
</section>

<style>
  .timeline {
    display: flex;
    flex-direction: column;
    background: var(--panel);
    border: 1px solid var(--line);
    border-radius: var(--radius);
    box-shadow: var(--shadow);
    padding: 10px 12px 6px;
    user-select: none;
  }
  .timeline.disabled .toolbar {
    opacity: 0.45;
    pointer-events: none;
  }

  .toolbar {
    display: flex;
    align-items: center;
    gap: 6px;
    padding-bottom: 8px;
    border-bottom: 1px solid var(--line);
    min-width: 0;
  }
  .toolbar :global(.btn) {
    flex: none;
  }
  .icon {
    width: 30px;
    padding: 0;
  }
  .btn.on {
    color: var(--accent);
    background: var(--accent-soft);
  }
  .sep {
    flex: none;
    width: 1px;
    height: 20px;
    margin: 0 4px;
    background: var(--line);
  }
  .seg {
    display: flex;
    padding: 2px;
    border-radius: 9px;
    background: var(--surface);
    border: 1px solid var(--line);
  }
  .seg button {
    display: grid;
    place-items: center;
    width: 32px;
    height: 26px;
    border: 0;
    border-radius: 7px;
    background: transparent;
    color: var(--muted);
    cursor: pointer;
  }
  .seg button:hover {
    color: var(--ink);
  }
  .seg button.on {
    background: var(--accent);
    color: var(--on-accent);
  }
  .summary {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    text-align: right;
    padding: 0 6px;
    font-size: 12.5px;
    color: var(--faint);
  }
  .zoom {
    display: flex;
    align-items: center;
    gap: 2px;
  }
  .zoom input {
    width: 110px;
    margin: 0 4px;
  }

  .body {
    position: relative;
    display: grid;
    grid-template-columns: var(--head-w) minmax(0, 1fr);
    margin-top: 6px;
  }
  .head-tc {
    height: 24px;
    padding-top: 3px;
    font-size: 11px;
    font-weight: 700;
    color: var(--head);
    border-right: 1px solid var(--line);
  }
  .ruler {
    display: block;
    touch-action: none;
  }
  .tracks {
    grid-column: 1 / -1;
    max-height: min(300px, 34vh);
    overflow-x: hidden;
    overflow-y: auto;
    scrollbar-width: thin;
  }
  .tracks-inner {
    display: grid;
    grid-template-columns: var(--head-w) minmax(0, 1fr);
  }
  .heads {
    position: relative;
    border-right: 1px solid var(--line);
  }
  .head {
    position: absolute;
    left: 0;
    right: 6px;
    display: flex;
    align-items: center;
    gap: 2px;
    padding-left: 2px;
    font-size: 12px;
    font-weight: 700;
    color: var(--muted);
  }
  .head .name {
    flex: 1;
  }
  .head.off .name {
    color: var(--faint);
    text-decoration: line-through;
  }
  .tiny {
    flex: none;
    display: grid;
    place-items: center;
    width: 22px;
    height: 22px;
    padding: 0;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: var(--muted);
    cursor: pointer;
  }
  .tiny:hover {
    background: var(--surface);
    color: var(--ink);
  }
  .head.off .tiny.toggle {
    color: var(--danger);
    background: var(--danger-soft);
  }
  .head.locked {
    color: var(--ink);
  }
  .head.locked .tiny.lock {
    color: var(--accent);
    background: var(--accent-soft);
  }
  .tiny-room {
    flex: none;
    width: 22px;
  }
  .tiny.remove {
    opacity: 0;
  }
  .head:hover .tiny.remove,
  .tiny.remove:focus-visible {
    opacity: 1;
  }
  .add {
    position: absolute;
    left: 0;
    display: flex;
    align-items: center;
    gap: 3px;
    height: 16px;
    padding: 0 6px 0 3px;
    border: 0;
    border-radius: 5px;
    background: transparent;
    color: var(--faint);
    font: inherit;
    font-size: 10.5px;
    font-weight: 600;
    cursor: pointer;
  }
  .add:hover:not(:disabled) {
    background: var(--surface);
    color: var(--ink);
  }
  .add:disabled {
    opacity: 0.5;
    cursor: default;
  }

  .lanes {
    position: relative;
    min-width: 0;
  }
  .lanes canvas {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    display: block;
    touch-action: none;
  }
  .overlay {
    position: absolute;
    top: 0;
    bottom: 0;
    left: var(--head-w);
    overflow: hidden;
    pointer-events: none;
  }
  .playhead {
    position: absolute;
    top: 0;
    bottom: 0;
    left: -1px;
    width: 2px;
    background: var(--head);
  }
  /* The frame the playhead is on, over the ruler. */
  .playhead b {
    position: absolute;
    top: 0;
    left: 1px;
    background: var(--head);
    opacity: 0.22;
  }
  .playhead i {
    position: absolute;
    top: 0;
    left: -5px;
    width: 12px;
    height: 13px;
    background: var(--head);
    clip-path: polygon(0 0, 100% 0, 100% 55%, 50% 100%, 0 55%);
  }
  .guide {
    position: absolute;
    top: 0;
    bottom: 0;
    left: 0;
    width: 1px;
  }
  .guide.blade {
    background: var(--ink);
    box-shadow: 0 0 0 1px rgb(0 0 0 / 0.25);
  }
  .guide.snap {
    background: var(--select);
  }
  .guide.snap.insert {
    left: -1px;
    width: 3px;
    border-radius: 2px;
    background: var(--accent);
    box-shadow: 0 0 0 1px rgb(0 0 0 / 0.3);
  }
  .trim-note {
    position: absolute;
    top: 2px;
    transform: translateX(-50%);
    padding: 1px 7px;
    border-radius: 6px;
    background: var(--surface);
    border: 1px solid var(--line-strong);
    font-size: 11px;
    font-weight: 600;
    white-space: nowrap;
  }

  .scroller {
    margin-left: var(--head-w, 96px);
    overflow-x: auto;
    overflow-y: hidden;
    height: 12px;
  }
  .scroller div {
    height: 1px;
  }
</style>
