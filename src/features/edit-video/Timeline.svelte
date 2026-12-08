<script lang="ts">
  // The timeline: a time ruler, the video track (V1) with pictures from the video, and its sound
  // (A1). Click the ruler to move the playhead, click a clip to select it, drag a clip's edge to
  // trim it, or use the blade to cut a clip in two. The canvas is redrawn only when the edit or
  // the view changes; the playhead and guide lines are separate elements, so playing is cheap.
  import { untrack } from 'svelte';
  import { clamp, clock, clockTenths, timecode } from '$lib/core/format';
  import Icon from '$lib/ui/Icon.svelte';
  import { clipIndexAt, clipLength, edges, nearest, trimEnd, trimStart, type Clip } from './timeline';
  import { PAD_START, type EditVideoState, type Snapshot } from './state.svelte';

  let { s, onseek }: { s: EditVideoState; onseek: (seconds: number) => void } = $props();

  // Layout, in CSS pixels.
  const RULER = 24;
  const VIDEO_Y = RULER + 8;
  const VIDEO_H = 58;
  const AUDIO_Y = VIDEO_Y + VIDEO_H + 5;
  const AUDIO_H = 44;
  const HEIGHT = AUDIO_Y + AUDIO_H + 8;
  /** How close to a clip's edge grabs it. */
  const GRAB = 7;
  /** How close something must be to snap to it. */
  const SNAP = 9;

  type Edge = { index: number; side: 'start' | 'end' };
  type Hover = { x: number; y: number };
  type Drag =
    | { kind: 'scrub' }
    | { kind: 'trim'; edge: Edge; before: Snapshot; from: number; clip: Clip; targets: number[]; release: () => void };

  let canvas = $state<HTMLCanvasElement>();
  let lanes = $state<HTMLDivElement>();
  let scroller = $state<HTMLDivElement>();
  let theme = $state(0);
  let hover = $state<Hover | null>(null);
  /** The clip edge under the pointer: kept apart from `hover` so the canvas redraws only when it changes. */
  let hoverEdge = $state<Edge | null>(null);
  /** Timeline frame of a guide line showing what a drag snapped to. */
  let snapLine = $state<number | null>(null);
  /** What a trim has changed, shown by the pointer while dragging. */
  let trimNote = $state<{ x: number; text: string } | null>(null);
  let drag = $state<Drag | null>(null);

  const width = $derived(s.viewWidth);
  const fps = $derived(s.fps);
  const playheadX = $derived(s.xOf(s.playhead));
  const bladeFrame = $derived.by(() => {
    if (s.tool !== 'blade' || !hover || hover.y < VIDEO_Y || drag) return null;
    return snapFrame(s.frameAt(hover.x), hover.x, targets()).frame;
  });
  const cursor = $derived.by(() => {
    if (drag?.kind === 'trim' || (hoverEdge && s.tool === 'select')) return 'ew-resize';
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

    const e = edges(s.clips);
    const selected = new Set(s.selected);
    for (let i = 0; i < s.clips.length; i++) {
      const x0 = s.xOf(e[i] / fps);
      const x1 = s.xOf(e[i + 1] / fps);
      if (x1 < -2 || x0 > width + 2) continue;
      const clip = s.clips[i];
      const isSelected = selected.has(clip.id);
      drawVideoClip(g, color, font, clip, x0, x1, isSelected);
      if (s.source.hasAudio) drawAudioClip(g, color, clip, x0, x1, isSelected);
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

    // The edge under the pointer, or being dragged
    const edge = drag?.kind === 'trim' ? drag.edge : s.tool === 'select' ? hoverEdge : null;
    if (edge) {
      const f = edge.side === 'start' ? e[edge.index] : e[edge.index + 1];
      const x = s.xOf(f / fps);
      g.fillStyle = color('--select');
      g.beginPath();
      g.roundRect(edge.side === 'start' ? x : x - 4, VIDEO_Y - 1, 4, AUDIO_Y + AUDIO_H + 2 - VIDEO_Y, 2);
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
      const label = clockTenths(clipLength(clip) / fps);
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

  /** Things worth snapping to: cuts, the playhead, and In and Out. */
  function targets(exceptFrame?: number): number[] {
    const list = edges(s.clips).concat(s.playheadFrame);
    if (s.markIn !== null) list.push(s.markIn);
    if (s.markOut !== null) list.push(s.markOut + 1);
    return exceptFrame === undefined ? list : list.filter((f) => f !== exceptFrame);
  }

  /** `frame` (at pixel `x`), moved onto a nearby target when snapping is on. */
  function snapFrame(frame: number, x: number, list: number[]): { frame: number; snapped: boolean } {
    if (!s.snapping) return { frame, snapped: false };
    const reachFrames = (SNAP / s.zoom) * fps;
    const hit = nearest(s.timeAt(x) * fps, list, reachFrames);
    return hit === null ? { frame, snapped: false } : { frame: hit, snapped: true };
  }

  function local(e: PointerEvent) {
    const r = canvas!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  /** The clip edge within reach of pixel `x`, if any. */
  function edgeAt(x: number, y: number): Edge | null {
    if (y < VIDEO_Y - 2 || !s.clips.length) return null;
    const e = edges(s.clips);
    let best: Edge | null = null;
    let bestDistance = GRAB + 1;
    for (let i = 0; i < e.length; i++) {
      const d = x - s.xOf(e[i] / fps);
      // Just right of a cut grabs the start of the clip after it; just left, the end of the one before.
      if (d >= 0 && d <= GRAB && i < s.clips.length && d < bestDistance) {
        best = { index: i, side: 'start' };
        bestDistance = d;
      }
      if (d < 0 && -d <= GRAB && i > 0 && -d < bestDistance) {
        best = { index: i - 1, side: 'end' };
        bestDistance = -d;
      }
    }
    return best;
  }

  function onpointerdown(e: PointerEvent) {
    if (!s.source || e.button !== 0) return;
    const { x, y } = local(e);
    canvas!.setPointerCapture(e.pointerId);

    if (y < VIDEO_Y - 2) {
      drag = { kind: 'scrub' };
      scrubTo(x);
      return;
    }
    if (s.tool === 'blade') {
      s.splitAt(snapFrame(s.frameAt(x), x, targets()).frame);
      return;
    }
    const edge = edgeAt(x, y);
    if (edge) {
      const e2 = edges(s.clips);
      const from = edge.side === 'start' ? e2[edge.index] : e2[edge.index + 1];
      // Cuts after a dragged end move along with it, so only what stays put is worth snapping to.
      const list = targets(from).filter((f) => edge.side === 'start' || f < from || !e2.includes(f));
      const release = s.holdZoom();
      drag = { kind: 'trim', edge, before: s.snapshot(), from, clip: s.clips[edge.index], targets: list, release };
      trim(x);
      return;
    }
    const f = s.frameAt(x);
    if (s.clips.length && s.timeAt(x) < s.duration) {
      const clip = s.clips[clipIndexAt(s.clips, f)];
      s.select(clip.id, e.ctrlKey || e.metaKey ? 'toggle' : e.shiftKey ? 'extend' : 'only');
    } else {
      s.clearSelection();
    }
  }

  function onpointermove(e: PointerEvent) {
    if (!s.source) return;
    const { x, y } = local(e);
    if (drag?.kind === 'scrub') return scrubTo(x);
    if (drag?.kind === 'trim') return trim(x);
    hover = { x, y };
    const edge = s.tool === 'select' ? edgeAt(x, y) : null;
    if (edge?.index !== hoverEdge?.index || edge?.side !== hoverEdge?.side) hoverEdge = edge;
    snapLine = bladeFrame !== null && s.snapping ? snapGuide(x) : null;
  }

  function snapGuide(x: number) {
    const r = snapFrame(s.frameAt(x), x, targets());
    return r.snapped ? r.frame : null;
  }

  function onpointerup() {
    if (drag?.kind === 'trim') {
      s.commitFrom(drag.before);
      s.peek = null;
      drag.release();
    }
    drag = null;
    snapLine = null;
    trimNote = null;
  }

  function onpointerleave() {
    if (!drag) {
      hover = null;
      hoverEdge = null;
      snapLine = null;
    }
  }

  function scrubTo(x: number) {
    // The playhead snaps to cuts and marks, but not to itself.
    const { frame, snapped } = snapFrame(s.frameAt(x), x, targets(s.playheadFrame));
    snapLine = snapped ? frame : null;
    onseek(frame / fps);
  }

  /**
   * Moves the dragged edge by however far the pointer has moved from it. Dragging an end makes
   * the clip longer or shorter where the pointer is; dragging a start keeps the clip where it is
   * on the timeline and changes which frame it starts on, and everything after it moves along.
   */
  function trim(x: number) {
    if (drag?.kind !== 'trim') return;
    const { edge, before, from, clip, targets: list } = drag;
    const { frame, snapped } = snapFrame(s.frameAt(x), x, list);
    const delta = frame - from;
    const clips =
      edge.side === 'start'
        ? trimStart(before.clips, edge.index, clip.start + delta)
        : trimEnd(before.clips, edge.index, clip.end + delta, s.sourceFrames);
    s.showClips(clips);
    const now = clips[edge.index];
    const moved = edge.side === 'start' ? now.start - clip.start : now.end - clip.end;
    snapLine = snapped && edge.side === 'end' ? frame : null;
    // The viewer shows the frame at the edge: the clip's new first or last frame.
    s.peek = edge.side === 'start' ? now.start : now.end - 1;
    const sign = moved > 0 ? '+' : moved < 0 ? '−' : '±';
    trimNote = {
      x: clamp(x, 60, width - 60),
      text: `${sign}${timecode(Math.abs(moved), fps, true)} · ${clockTenths(clipLength(now) / fps)}`,
    };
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
    if (!s.source) return '';
    const n = s.clips.length;
    const removed = Math.max(0, s.sourceFrames - s.frames) / fps;
    const clips = `${n} clip${n === 1 ? '' : 's'}`;
    return removed >= 0.05 ? `${clips} · ${clockTenths(removed)} cut out` : clips;
  });
</script>

<section class="timeline" class:disabled={!s.source} aria-label="Timeline">
  <div class="toolbar">
    <div class="seg" role="group" aria-label="Tool">
      <button class:on={s.tool === 'select'} onclick={() => (s.tool = 'select')} title="Selection: click clips, drag their edges (A)" aria-pressed={s.tool === 'select'}>
        <Icon name="pointer" size={15} />
      </button>
      <button class:on={s.tool === 'blade'} onclick={() => (s.tool = 'blade')} title="Blade: click a clip to cut it there (B)" aria-pressed={s.tool === 'blade'}>
        <Icon name="scissors" size={15} />
      </button>
    </div>

    <span class="sep"></span>
    <button class="btn btn-sm" onclick={() => s.splitAtPlayhead()} disabled={!s.clips.length} title="Split the clip at the playhead (Ctrl+B)">
      <Icon name="scissors" size={14} /> Split
    </button>
    <button class="btn btn-sm" onclick={() => s.deleteSelected()} disabled={!s.canDelete} title="Delete the selected clips, or the range from In to Out. The gap closes. (Delete)">
      <Icon name="trash" size={14} /> Delete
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
        <div class="guide snap" style:transform="translateX({Math.round(s.xOf(snapLine / fps))}px)"></div>
      {/if}
      {#if trimNote}
        <span class="trim-note num" style:left="{trimNote.x}px">{trimNote.text}</span>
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
