<script lang="ts">
  // The timeline: a time ruler, the picture track (V1) with pictures from the video, and the
  // sound track (A1). Click the ruler to move the playhead. With the selection tool, click a clip
  // to select it (with its linked sound or picture; Alt+click for just one), drag it to move it
  // (hold Ctrl to re-order instead), click a gap to select it, and drag a clip's edge to trim it.
  // The trim tool's edges ripple; the blade cuts a clip where you click.
  //
  // The canvas is redrawn only when the edit or the view changes; the playhead and guide lines
  // are separate elements, so playing is cheap.
  import { untrack } from 'svelte';
  import { clamp, clock, clockTenths, timecode } from '$lib/core/format';
  import Icon from '$lib/ui/Icon.svelte';
  import * as tl from './timeline';
  import type { Clip, Edge, Track } from './timeline';
  import type { EditVideoState, Snapshot } from './state.svelte';

  let { s, onseek }: { s: EditVideoState; onseek: (seconds: number) => void } = $props();

  // Layout, in CSS pixels.
  const RULER = 24;
  const VIDEO_Y = RULER + 8;
  const VIDEO_H = 58;
  const AUDIO_Y = VIDEO_Y + VIDEO_H + 5;
  const AUDIO_H = 44;
  const HEIGHT = AUDIO_Y + AUDIO_H + 8;
  const LANES: Record<Track, [number, number]> = { video: [VIDEO_Y, VIDEO_H], audio: [AUDIO_Y, AUDIO_H] };
  /** How close to a clip's edge grabs it. */
  const GRAB = 7;
  /** How close something must be to snap to it. */
  const SNAP = 9;
  /** How far the pointer must travel before pressing a clip becomes dragging it. */
  const DRAG_START = 4;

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
    | { kind: 'press'; x: number; frame: number; id: number; reselect: (() => void) | null }
    | {
        kind: 'move';
        before: Snapshot;
        ids: number[];
        moving: Clip[];
        /** The edit with the moving clips taken out, for re-ordering. */
        rest: Clip[];
        /** Frames from the start of the moving clips to the pointer. */
        grab: number;
        first: number;
        last: number;
        targets: number[];
        points: number[];
        release: () => void;
      };

  let canvas = $state<HTMLCanvasElement>();
  let lanes = $state<HTMLDivElement>();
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
  /** True while a move re-orders (Ctrl held): the guide shows where the clips go in. */
  let reordering = $state(false);
  /** Where the pointer was last, so pressing or letting go of Ctrl mid-drag updates at once. */
  let lastX = 0;

  const width = $derived(s.viewWidth);
  const fps = $derived(s.fps);
  const playheadX = $derived(s.xOf(s.playhead));
  const bladeFrame = $derived.by(() => {
    if (s.tool !== 'blade' || !hover || hover.y < VIDEO_Y || drag) return null;
    return snapFrame(s.frameAt(hover.x), hover.x, targets()).frame;
  });
  const cursor = $derived.by(() => {
    if (drag?.kind === 'move') return 'grabbing';
    if (drag?.kind === 'trim' || (hoverEdge && s.tool !== 'blade')) return 'ew-resize';
    if (s.tool === 'blade' && hover && hover.y >= VIDEO_Y) return 'crosshair';
    return 'default';
  });

  // Redraw when Windows switches between light and dark.
  $effect(() => {
    const mq = matchMedia('(prefers-color-scheme: light)');
    const bump = () => theme++;
    mq.addEventListener('change', bump);
    return () => mq.removeEventListener('change', bump);
  });

  // Redraws whenever the edit or the view changes (but not as the playhead moves).
  $effect(draw);

  // Keep the scroll inside the timeline as it gets shorter.
  $effect(() => {
    const max = s.maxScroll;
    if (s.scroll > max) s.scroll = max;
  });

  // The scrollbar follows the view, and the view follows the scrollbar.
  $effect(() => {
    const x = s.scroll;
    if (scroller && Math.abs(scroller.scrollLeft - x) > 0.5) scroller.scrollLeft = x;
  });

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

  // Mouse wheel: scroll along the timeline; with Ctrl (or Alt), zoom around the pointer.
  // Added by hand because the window must not scroll or zoom too.
  $effect(() => {
    const el = lanes;
    if (!el) return;
    const onwheel = (e: WheelEvent) => {
      e.preventDefault();
      if (e.ctrlKey || e.altKey) {
        s.zoomBy(Math.exp(-e.deltaY * 0.0018), e.clientX - el.getBoundingClientRect().left);
      } else {
        s.setScroll(s.scroll + (Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY));
      }
    };
    el.addEventListener('wheel', onwheel, { passive: false });
    return () => el.removeEventListener('wheel', onwheel);
  });

  // Drawing

  function draw() {
    theme;
    const c = canvas;
    if (!c || !width) return;
    const dpr = window.devicePixelRatio || 1;
    const [cw, ch] = [Math.round(width * dpr), Math.round(HEIGHT * dpr)];
    if (c.width !== cw || c.height !== ch) {
      c.width = cw;
      c.height = ch;
    }
    const g = c.getContext('2d')!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, width, HEIGHT);
    const css = getComputedStyle(c);
    const color = (name: string) => css.getPropertyValue(name).trim();
    const font = css.getPropertyValue('--font');

    // Track lanes
    g.fillStyle = color('--surface');
    g.fillRect(0, VIDEO_Y - 2, width, VIDEO_H + 4);
    g.fillRect(0, AUDIO_Y - 2, width, AUDIO_H + 4);

    if (!s.source) {
      g.fillStyle = color('--faint');
      g.font = `500 13.5px ${font}`;
      g.textAlign = 'center';
      g.fillText(s.loading ? `Reading ${s.loading}…` : 'Your video will appear here', width / 2, AUDIO_Y - 4);
      return;
    }

    drawRuler(g, color, font);
    if (!s.clips.length) {
      g.fillStyle = color('--muted');
      g.font = `500 13.5px ${font}`;
      g.textAlign = 'center';
      g.fillText('Everything has been cut. Press Ctrl+Z to bring it back.', width / 2, AUDIO_Y - 4);
      return;
    }

    // A selected gap
    const gap = s.gap;
    if (gap) {
      const [y, h] = LANES[gap.track];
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
      const isSelected = selected.has(clip.id);
      if (clip.track === 'video') drawVideoClip(g, color, font, clip, x0, x1, isSelected);
      else drawAudioClip(g, color, clip, x0, x1, isSelected);
      const offset = tl.syncOffset(s.clips, clip);
      if (offset) drawOffset(g, color, font, offset, x0, x1, LANES[clip.track][0]);
    }

    // The marked range, over the clips
    const range = s.markedRange;
    if (range) {
      const x0 = s.xOf(range[0] / fps);
      const x1 = s.xOf(range[1] / fps);
      g.fillStyle = color('--range');
      g.fillRect(x0, VIDEO_Y - 2, x1 - x0, AUDIO_Y + AUDIO_H + 2 - VIDEO_Y);
      g.fillStyle = color('--accent');
      g.globalAlpha = 0.5;
      g.fillRect(x0, VIDEO_Y - 2, 1, AUDIO_Y + AUDIO_H + 4 - VIDEO_Y);
      g.fillRect(x1 - 1, VIDEO_Y - 2, 1, AUDIO_Y + AUDIO_H + 4 - VIDEO_Y);
      g.globalAlpha = 1;
    }

    // The edges under the pointer, or being dragged
    const shown = drag?.kind === 'trim' ? drag.edges : s.tool !== 'blade' && hoverEdge ? [hoverEdge] : [];
    g.fillStyle = color('--select');
    for (const edge of shown) {
      const clip = s.clips.find((c) => c.id === edge.id);
      if (!clip) continue;
      const [y, h] = LANES[clip.track];
      const x = s.xOf((edge.side === 'start' ? clip.at : tl.clipEnd(clip)) / fps);
      g.beginPath();
      g.roundRect(edge.side === 'start' ? x : x - 4, y - 1, 4, h + 2, 2);
      g.fill();
    }
  }

  function drawRuler(g: CanvasRenderingContext2D, color: (n: string) => string, font: string) {
    const pps = s.zoom;
    // Labelled ticks far enough apart to read, from single frames up to hours.
    const steps = [1, 2, 5, 10].map((n) => n / fps).concat([0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600]);
    const major = steps.find((st) => st * pps >= 84) ?? 7200;
    const minor = major * pps >= 50 ? major / 5 : major / 2;
    const withFrames = major < 1;
    const t0 = Math.max(0, s.timeAt(0));
    const t1 = Math.min(s.duration, s.timeAt(width));

    g.fillStyle = color('--line-strong');
    for (let k = Math.floor(t0 / minor); k * minor <= t1 + 1e-9; k++) {
      const x = Math.round(s.xOf(k * minor));
      g.fillRect(x, RULER - 5, 1, 5);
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

  function drawVideoClip(
    g: CanvasRenderingContext2D,
    color: (n: string) => string,
    font: string,
    clip: Clip,
    x0: number,
    x1: number,
    selected: boolean,
  ) {
    const w = x1 - x0;
    g.save();
    g.beginPath();
    g.roundRect(x0 + 0.5, VIDEO_Y, Math.max(1, w - 1), VIDEO_H, 5);
    g.clip();
    g.fillStyle = color('--clip-video');
    g.fillRect(x0, VIDEO_Y, w, VIDEO_H);

    // Pictures, side by side from the clip's start, each showing the moment at its left edge.
    const strip = s.filmstrip;
    if (strip) {
      const tileW = (VIDEO_H * strip.cellWidth) / strip.cellHeight;
      const first = Math.max(0, Math.floor(-x0 / tileW));
      for (let k = first, x = x0 + k * tileW; x < Math.min(x1, width); k++, x += tileW) {
        const t = clip.start / fps + (x - x0) / s.zoom;
        const cell = clamp(Math.round(t / strip.interval), 0, strip.count - 1);
        const sx = (cell % strip.columns) * strip.cellWidth;
        const sy = Math.floor(cell / strip.columns) * strip.cellHeight;
        g.drawImage(strip.image, sx, sy, strip.cellWidth, strip.cellHeight, x, VIDEO_Y, tileW, VIDEO_H);
      }
    }

    // Its length, kept in view when the clip starts off screen
    if (w > 44) {
      const label = clockTenths(tl.clipLength(clip) / fps);
      g.font = `600 11px ${font}`;
      const lx = Math.max(x0, 0) + 6;
      const tw = g.measureText(label).width;
      if (lx + tw + 6 < x1) {
        g.fillStyle = 'rgb(10 9 16 / 0.62)';
        g.beginPath();
        g.roundRect(lx - 4, VIDEO_Y + 4, tw + 8, 16, 4);
        g.fill();
        g.fillStyle = '#f1effa';
        g.textAlign = 'left';
        g.fillText(label, lx, VIDEO_Y + 16);
      }
    }
    g.restore();
    outline(g, color, x0, x1, VIDEO_Y, VIDEO_H, selected, '--clip-video-line');
  }

  function drawAudioClip(
    g: CanvasRenderingContext2D,
    color: (n: string) => string,
    clip: Clip,
    x0: number,
    x1: number,
    selected: boolean,
  ) {
    const w = x1 - x0;
    g.save();
    g.beginPath();
    g.roundRect(x0 + 0.5, AUDIO_Y, Math.max(1, w - 1), AUDIO_H, 5);
    g.clip();
    g.fillStyle = color('--clip-audio');
    g.fillRect(x0, AUDIO_Y, w, AUDIO_H);

    const wave = s.wave;
    if (wave && wave.peaks.length) {
      const peaks = wave.peaks;
      const n = peaks.length;
      const perSecond = n / wave.duration;
      const mid = AUDIO_Y + AUDIO_H / 2;
      const amp = AUDIO_H / 2 - 4;
      const step = 2;
      g.fillStyle = color('--clip-audio-wave');
      g.beginPath();
      // Bars on whole pixels, so they stay crisp wherever the clip starts.
      for (let x = Math.ceil(Math.max(x0, 0)); x < Math.min(x1, width); x += step) {
        const t = clip.start / fps + (x - x0) / s.zoom;
        const i0 = Math.floor(t * perSecond);
        const i1 = Math.max(i0 + 1, Math.ceil((t + step / s.zoom) * perSecond));
        let peak = 0;
        for (let i = Math.max(0, i0); i < Math.min(n, i1); i++) peak = Math.max(peak, peaks[i]);
        const a = Math.max(0.5, peak * amp);
        g.rect(x, mid - a, step - 1, a * 2);
      }
      g.fill();
    }
    g.restore();
    outline(g, color, x0, x1, AUDIO_Y, AUDIO_H, selected, '--clip-audio-line');
  }

  /** How far a linked clip is out of step with its partner, in frames, as Resolve shows it. */
  function drawOffset(
    g: CanvasRenderingContext2D,
    color: (n: string) => string,
    font: string,
    offset: number,
    x0: number,
    x1: number,
    y: number,
  ) {
    const label = `${offset > 0 ? '+' : '−'}${Math.abs(offset)}`;
    g.font = `700 10.5px ${font}`;
    const tw = g.measureText(label).width;
    const right = Math.min(x1, width) - 5;
    if (right - tw - 8 < Math.max(x0, 0) + 4) return;
    g.fillStyle = color('--danger');
    g.beginPath();
    g.roundRect(right - tw - 8, y + 4, tw + 8, 15, 4);
    g.fill();
    g.fillStyle = '#fff';
    g.textAlign = 'right';
    g.fillText(label, right - 4, y + 15);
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
    const hit = nearest(s.timeAt(x) * fps, list, reachFrames);
    return hit === null ? { frame, snapped: false } : { frame: hit, snapped: true };
  }

  const nearest = tl.nearest;

  /** The timeline frame under pixel `x`, not kept inside the timeline: a drag can go past its end. */
  function frameUnder(x: number) {
    return Math.max(0, Math.round(s.timeAt(x) * fps));
  }

  function local(e: PointerEvent) {
    const r = canvas!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  /** The track at height `y`, or null over the ruler. */
  function laneAt(y: number): Track | null {
    if (y < VIDEO_Y - 2) return null;
    return y < (VIDEO_Y + VIDEO_H + AUDIO_Y) / 2 ? 'video' : 'audio';
  }

  function clipUnder(x: number, y: number): Clip | null {
    const track = laneAt(y);
    return track ? tl.clipAt(s.clips, track, s.timeAt(x) * fps) : null;
  }

  /**
   * The clip edge within reach of pixel `x` on the track at `y`. Where two clips touch, just right
   * of the cut grabs the start of the clip after it and just left the end of the one before; next
   * to a gap, either side grabs the edge.
   */
  function edgeAt(x: number, y: number): Edge | null {
    const track = laneAt(y);
    if (!track) return null;
    const list = tl.onTrack(s.clips, track);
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

  function onpointerdown(e: PointerEvent) {
    if (!s.source || e.button !== 0) return;
    const { x, y } = local(e);
    canvas!.setPointerCapture(e.pointerId);
    lastX = x;

    if (y < VIDEO_Y - 2) {
      drag = { kind: 'scrub' };
      scrubTo(x);
      return;
    }
    if (s.tool === 'blade') {
      const clip = clipUnder(x, y);
      if (clip) s.bladeAt(clip.id, snapFrame(s.frameAt(x), x, targets()).frame, e.altKey);
      return;
    }
    const edge = edgeAt(x, y);
    if (edge) return startTrim(edge, e.altKey, s.tool === 'trim', x);

    const clip = clipUnder(x, y);
    if (clip) {
      const mode = e.ctrlKey || e.metaKey ? 'toggle' : e.shiftKey ? 'extend' : 'only';
      // Pressing a clip that's already selected keeps the selection, so several can be dragged;
      // letting go without dragging then selects just that one.
      let reselect: (() => void) | null = null;
      if (mode === 'only' && s.selected.includes(clip.id)) reselect = () => s.select(clip.id, 'only', e.altKey);
      else s.select(clip.id, mode, e.altKey);
      if (s.tool === 'select' && s.selected.includes(clip.id)) {
        drag = { kind: 'press', x, frame: s.timeAt(x) * fps, id: clip.id, reselect };
      }
      return;
    }
    const track = laneAt(y);
    const gap = track ? tl.gapAt(s.clips, track, s.timeAt(x) * fps) : null;
    if (gap) s.selectGap(gap);
    else s.clearSelection();
  }

  function onpointermove(e: PointerEvent) {
    if (!s.source) return;
    const { x, y } = local(e);
    lastX = x;
    if (drag?.kind === 'scrub') return scrubTo(x);
    if (drag?.kind === 'trim') return trimTo(x);
    if (drag?.kind === 'move') return moveTo(x, e.ctrlKey || e.metaKey);
    if (drag?.kind === 'press') {
      if (Math.abs(x - drag.x) > DRAG_START) startMove(drag, x, e.ctrlKey || e.metaKey);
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
    if (drag?.kind === 'move' && (e.key === 'Control' || e.key === 'Meta')) moveTo(lastX, e.type === 'keydown');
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

  function scrubTo(x: number) {
    // The playhead snaps to cuts and marks, but not to itself.
    const { frame, snapped } = snapFrame(s.frameAt(x), x, targets().filter((f) => f !== s.playheadFrame));
    snapLine = snapped ? frame : null;
    onseek(frame / fps);
  }

  // Trimming

  /**
   * Grabs a clip edge, and the same edge of the clip linked to it unless `alone`. With `ripple`
   * (the trim tool) what follows on the track moves with the edge.
   */
  function startTrim(edge: Edge, alone: boolean, ripple: boolean, x: number) {
    const clip = s.clips.find((c) => c.id === edge.id)!;
    const other = alone ? null : tl.partner(s.clips, clip);
    const from = edge.side === 'start' ? clip.at : tl.clipEnd(clip);
    // What moves during the drag isn't worth snapping to.
    const fixed = s.clips.filter((c) => c.id !== clip.id && c.id !== other?.id && (!ripple || tl.clipEnd(c) <= from));
    const list = tl.edges(fixed).concat(s.playheadFrame, marks()).filter((f) => f !== from);
    drag = {
      kind: 'trim',
      main: edge,
      edges: other ? [edge, { id: other.id, side: edge.side }] : [edge],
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
    const result = tl.trim(before.clips, edges, frame - from, ripple, s.sourceFrames);
    s.showClips(result.clips);
    const now = result.clips.find((c) => c.id === main.id)!;
    snapLine = snapped && !(ripple && main.side === 'start') ? frame : null;
    // The viewer shows the frame at the edge: the clip's new first or last frame.
    s.peek = main.side === 'start' ? now.start : now.end - 1;
    // How much longer or shorter the clip got, and its length now.
    const was = before.clips.find((c) => c.id === main.id)!;
    const longer = tl.clipLength(now) - tl.clipLength(was);
    note = { x: clamp(x, 60, width - 60), text: `${signed(longer)} · ${clockTenths(tl.clipLength(now) / fps)}` };
  }

  // Moving

  function startMove(press: Extract<Drag, { kind: 'press' }>, x: number, reorder: boolean) {
    const before = s.snapshot();
    const ids = s.selected;
    const moving = before.clips.filter((c) => ids.includes(c.id));
    if (!moving.length) return;
    const first = Math.min(...moving.map((c) => c.at));
    const tracks = [...new Set(moving.map((c) => c.track))];
    const rest = tl.rippleRemove(before.clips, ids);
    drag = {
      kind: 'move',
      before,
      ids,
      moving,
      rest,
      grab: press.frame - first,
      first,
      last: Math.max(...moving.map(tl.clipEnd)),
      targets: targets(ids),
      points: tl.insertPoints(rest, tracks),
      release: s.holdZoom(),
    };
    moveTo(x, reorder);
  }

  /**
   * Puts the dragged clips where the pointer is. Normally they cover what they land on and leave
   * a gap behind (as in Resolve). With Ctrl they re-order: they go in at the nearest cut, the
   * clips there move along to make room, and the gap they left closes.
   */
  function moveTo(x: number, reorder: boolean) {
    if (drag?.kind !== 'move') return;
    const { before, ids, moving, rest, grab, first, last, points } = drag;
    const want = s.timeAt(x) * fps - grab;
    const noteX = clamp(x, 80, width - 80);
    reordering = reorder;
    if (reorder) {
      const at = nearest(want, points, Infinity) ?? 0;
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
      const a = nearest(first + d, drag.targets, reach);
      const b = nearest(last + d, drag.targets, reach);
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
    const result = tl.moveOver(before.clips, ids, d, s.ids);
    s.showClips(result.clips);
    note = { x: noteX, text: `${signed(result.delta)} · Ctrl to re-order` };
  }

  function signed(frames: number) {
    const sign = frames > 0 ? '+' : frames < 0 ? '−' : '±';
    return `${sign}${timecode(Math.abs(frames), fps, true)}`;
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

  // How much is cut out shows beside the video, so the toolbar keeps to the clip count.
  const summary = $derived.by(() => {
    if (!s.source) return '';
    const n = s.clipCount;
    return `${n} clip${n === 1 ? '' : 's'}`;
  });

  const tools = [
    { id: 'select', icon: 'pointer', title: 'Selection: click clips, drag them, drag their edges (A)' },
    { id: 'trim', icon: 'trimTool', title: 'Trim: dragging an edge moves everything after it too (T)' },
    { id: 'blade', icon: 'scissors', title: 'Blade: click a clip to cut it there (B)' },
  ] as const;
</script>

<svelte:window onkeydown={onkey} onkeyup={onkey} />

<section class="timeline" class:disabled={!s.source} aria-label="Timeline">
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
    <button
      class="btn btn-sm"
      onclick={() => s.toggleLink()}
      disabled={!s.linkAction}
      title={s.linkAction === 'link' ? 'Link the selected picture and sound (Ctrl+Alt+L)' : 'Unlink: separate the sound from the picture (Ctrl+Alt+L)'}
    >
      <Icon name={s.linkAction === 'link' ? 'link' : 'unlink'} size={14} /> {s.linkAction === 'link' ? 'Link' : 'Unlink'}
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
      <button class="btn btn-sm btn-ghost icon" onclick={() => s.zoomBy(1 / 1.6)} title="Zoom out (Ctrl+−)" aria-label="Zoom out">
        <Icon name="zoomOut" size={15} />
      </button>
      <input type="range" aria-label="Zoom" min="0" max={zoomSteps} step="1" value={zoomValue} style:--fill={zoomFill} oninput={onzoominput} />
      <button class="btn btn-sm btn-ghost icon" onclick={() => s.zoomBy(1.6)} title="Zoom in (Ctrl+=)" aria-label="Zoom in">
        <Icon name="zoomIn" size={15} />
      </button>
      <button class="btn btn-sm btn-ghost icon" class:on={s.fitted} onclick={() => s.zoomToFit()} title="Fit the whole timeline (Shift+Z)" aria-label="Fit the whole timeline">
        <Icon name="fit" size={15} />
      </button>
    </div>
  </div>

  <div class="body">
    <div class="heads" aria-hidden="true">
      <div class="head-tc num">{s.source ? timecode(s.playheadFrame, fps, true) : ''}</div>
      <div class="head" style:top="{VIDEO_Y}px" style:height="{VIDEO_H}px"><Icon name="film" size={13} /> V1</div>
      <div class="head" style:top="{AUDIO_Y}px" style:height="{AUDIO_H}px">
        <Icon name="volume" size={13} /> A1
        {#if s.source && !s.source.hasAudio}<span class="no-sound">No sound</span>{/if}
      </div>
    </div>

    <div class="lanes" bind:this={lanes} bind:clientWidth={s.viewWidth} style:height="{HEIGHT}px">
      <canvas
        bind:this={canvas}
        style:cursor
        aria-label="Timeline with {summary || 'no video'}. Use the toolbar or the keyboard shortcuts to edit."
        {onpointerdown}
        {onpointermove}
        {onpointerup}
        onpointercancel={onpointerup}
        {onpointerleave}
      ></canvas>

      {#if s.source && playheadX >= -1 && playheadX <= width + 1}
        <div class="playhead" style:transform="translateX({Math.round(playheadX)}px)"><i></i></div>
      {/if}
      {#if bladeFrame !== null}
        <div class="guide blade" style:transform="translateX({Math.round(s.xOf(bladeFrame / fps))}px)" style:top="{VIDEO_Y - 4}px"></div>
      {/if}
      {#if snapLine !== null}
        <div class="guide snap" class:insert={drag?.kind === 'move' && reordering} style:transform="translateX({Math.round(s.xOf(snapLine / fps))}px)"></div>
      {/if}
      {#if note}
        <span class="trim-note num" style:left="{note.x}px">{note.text}</span>
      {/if}
    </div>
  </div>

  <div class="scroller" bind:this={scroller} onscroll={() => scroller && s.setScroll(scroller.scrollLeft)} aria-hidden="true">
    <div style:width="{s.contentWidth}px"></div>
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
    display: grid;
    grid-template-columns: 58px minmax(0, 1fr);
    margin-top: 6px;
  }
  .heads {
    position: relative;
    border-right: 1px solid var(--line);
  }
  .head-tc {
    height: 24px;
    padding-top: 3px;
    font-size: 11px;
    font-weight: 700;
    color: var(--head);
  }
  .head {
    position: absolute;
    left: 0;
    right: 8px;
    display: flex;
    flex-direction: column;
    justify-content: center;
    gap: 2px;
    padding-left: 2px;
    font-size: 12px;
    font-weight: 700;
    color: var(--muted);
  }
  .head :global(.icon) {
    color: var(--faint);
  }
  .no-sound {
    font-size: 10.5px;
    font-weight: 500;
    color: var(--faint);
  }

  .lanes {
    position: relative;
    overflow: hidden;
  }
  canvas {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    display: block;
    touch-action: none;
  }
  .playhead {
    position: absolute;
    top: 0;
    bottom: 0;
    left: -1px;
    width: 2px;
    background: var(--head);
    pointer-events: none;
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
    pointer-events: none;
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
    pointer-events: none;
  }

  .scroller {
    margin-left: 58px;
    overflow-x: auto;
    overflow-y: hidden;
    height: 12px;
  }
  .scroller div {
    height: 1px;
  }
</style>
