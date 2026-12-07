<script lang="ts">
  // The song's waveform with the chosen part highlighted. Drag the part to move it; for an
  // image, drag its edges to make it longer or shorter. Arrow keys move it too.
  import { clamp, clock, clockTenths } from '$lib/core/format';
  import type { SongOverVideoState } from './state.svelte';

  let { s }: { s: SongOverVideoState } = $props();

  const RULER = 20;
  const GRAB = 10;

  let canvas = $state<HTMLCanvasElement>();
  let width = $state(0);
  let height = $state(0);
  let theme = $state(0);
  let hoverT = $state<number | null>(null);
  let cursor = $state<'grab' | 'grabbing' | 'ew-resize' | 'default'>('default');
  let drag: { kind: 'move'; offset: number } | { kind: 'start' | 'end' } | null = null;

  // Redraw when Windows switches between light and dark.
  $effect(() => {
    const mq = matchMedia('(prefers-color-scheme: light)');
    const bump = () => theme++;
    mq.addEventListener('change', bump);
    return () => mq.removeEventListener('change', bump);
  });

  // Redraws whenever anything it reads changes.
  $effect(draw);

  function draw() {
    theme;
    const c = canvas;
    if (!c || !width || !height) return;
    const dpr = window.devicePixelRatio || 1;
    const [cw, ch] = [Math.round(width * dpr), Math.round(height * dpr)];
    if (c.width !== cw || c.height !== ch) {
      c.width = cw;
      c.height = ch;
    }
    const g = c.getContext('2d')!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, width, height);
    const css = getComputedStyle(c);
    const color = (name: string) => css.getPropertyValue(name).trim();
    const font = css.getPropertyValue('--font');

    const wave = s.wave;
    const h = height - RULER;
    if (!wave) {
      g.fillStyle = color('--faint');
      g.font = `500 14px ${font}`;
      g.textAlign = 'center';
      g.fillText(s.loadingSong ? `Reading ${s.loadingSong}…` : 'Add a song to see it here', width / 2, h / 2 + 5);
      return;
    }

    const D = wave.duration;
    const peaks = wave.peaks;
    const n = peaks.length;
    const bw = width / n;
    const mid = h / 2;
    const x0 = (s.start / D) * width;
    const x1 = ((s.start + s.partSpan) / D) * width;

    // The chosen part
    g.fillStyle = color('--accent-soft');
    g.beginPath();
    g.roundRect(x0, 0, Math.max(0, x1 - x0), h, 8);
    g.fill();

    // Bars, outside then inside the part
    for (const inside of [false, true]) {
      g.fillStyle = color(inside ? '--wave-in' : '--wave');
      g.beginPath();
      for (let i = 0; i < n; i++) {
        const x = i * bw;
        if ((x + bw >= x0 && x <= x1) !== inside) continue;
        const amp = Math.max(1, peaks[i] * h * 0.42);
        g.rect(x, mid - amp, Math.max(1, bw - 0.6), amp * 2);
      }
      g.fill();
    }

    // Outline and, for images, the edge grips
    const accent = color('--accent');
    g.strokeStyle = accent;
    g.lineWidth = 2;
    g.beginPath();
    g.roundRect(x0 + 1, 1, Math.max(0, x1 - x0 - 2), h - 2, 7);
    g.stroke();
    if (s.isImage) {
      g.fillStyle = accent;
      for (const x of [x0, x1]) {
        const gx = clamp(x, 4, width - 4);
        g.beginPath();
        g.roundRect(gx - 4, mid - 18, 8, 36, 4);
        g.fill();
      }
    }

    // Where the mouse is
    if (hoverT !== null && !drag) {
      const hx = (hoverT / D) * width;
      g.fillStyle = color('--muted');
      g.globalAlpha = 0.6;
      g.fillRect(hx - 0.5, 0, 1, h);
      g.globalAlpha = 1;
    }

    // Playhead
    if (s.visual && (s.playing || s.position > 0)) {
      const t = s.start + s.position;
      if (t <= D) {
        g.fillStyle = color('--head');
        g.fillRect((t / D) * width - 1, 0, 2, h);
      }
    }

    // Time ruler
    const steps = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800];
    const every = steps.find((st) => (width / D) * st >= 64) ?? 3600;
    g.fillStyle = color('--faint');
    g.font = `500 11px ${font}`;
    g.textBaseline = 'alphabetic';
    for (let t = 0; t <= D; t += every) {
      const x = (t / D) * width;
      g.fillRect(Math.round(x), h + 3, 1, 4);
      g.textAlign = t === 0 ? 'left' : x > width - 20 ? 'right' : 'center';
      g.fillText(clock(t), x, h + 17);
    }
  }

  function timeAt(clientX: number) {
    const r = canvas!.getBoundingClientRect();
    return clamp((clientX - r.left) / r.width, 0, 1) * s.songDuration;
  }

  function edgeAt(clientX: number): 'start' | 'end' | null {
    if (!s.isImage || !s.songDuration) return null;
    const r = canvas!.getBoundingClientRect();
    const D = s.songDuration;
    const d0 = Math.abs(clientX - (r.left + (s.start / D) * r.width));
    const d1 = Math.abs(clientX - (r.left + ((s.start + s.partSpan) / D) * r.width));
    if (d0 <= GRAB && d0 <= d1) return 'start';
    if (d1 <= GRAB) return 'end';
    return null;
  }

  function onpointerdown(e: PointerEvent) {
    if (!s.songDuration) return;
    canvas!.setPointerCapture(e.pointerId);
    const edge = edgeAt(e.clientX);
    if (edge) {
      drag = { kind: edge };
      cursor = 'ew-resize';
      return;
    }
    const t = timeAt(e.clientX);
    const span = s.partSpan;
    if (t >= s.start && t <= s.start + span) {
      drag = { kind: 'move', offset: t - s.start };
    } else {
      drag = { kind: 'move', offset: span / 2 };
      s.setStart(t - span / 2);
    }
    cursor = 'grabbing';
  }

  function onpointermove(e: PointerEvent) {
    if (!s.songDuration) return;
    const t = timeAt(e.clientX);
    hoverT = t;
    if (drag) {
      if (drag.kind === 'move') s.setStart(t - drag.offset);
      else if (drag.kind === 'start') s.moveStartEdge(t);
      else s.moveEndEdge(t);
      return;
    }
    cursor = edgeAt(e.clientX) ? 'ew-resize' : 'grab';
  }

  function endDrag() {
    drag = null;
    cursor = s.songDuration ? 'grab' : 'default';
  }

  function onkeydown(e: KeyboardEvent) {
    const step = e.shiftKey ? 5 : 0.5;
    if (e.key === 'ArrowLeft') s.setStart(s.start - step);
    else if (e.key === 'ArrowRight') s.setStart(s.start + step);
    else return;
    e.preventDefault();
  }

  const label = $derived(
    s.isImage
      ? 'Song waveform. Drag the highlighted part or its edges, or use the arrow keys, to choose the part of the song.'
      : 'Song waveform. Drag the highlighted part, or use the arrow keys, to choose where the song starts.',
  );
</script>

<div class="wave" bind:clientWidth={width} bind:clientHeight={height}>
  <canvas
    bind:this={canvas}
    tabindex={s.wave ? 0 : -1}
    role="slider"
    aria-label={label}
    aria-valuemin={0}
    aria-valuemax={Math.round(s.songDuration)}
    aria-valuenow={Math.round(s.start)}
    aria-valuetext="Starts at {clockTenths(s.start)}"
    style:cursor
    {onpointerdown}
    {onpointermove}
    onpointerup={endDrag}
    onpointercancel={endDrag}
    onpointerleave={() => (hoverT = null)}
    {onkeydown}
  ></canvas>
  {#if hoverT !== null && s.wave}
    <span class="hover-time num" style:left="{(hoverT / s.songDuration) * 100}%">{clockTenths(hoverT)}</span>
  {/if}
</div>

<style>
  .wave {
    position: relative;
    height: 128px;
  }
  canvas {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    display: block;
    border-radius: 10px;
    touch-action: none;
  }
  canvas:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 3px;
  }
  .hover-time {
    position: absolute;
    top: 4px;
    transform: translateX(-50%);
    padding: 2px 6px;
    border-radius: 6px;
    background: var(--surface);
    border: 1px solid var(--line);
    font-size: 11px;
    color: var(--muted);
    pointer-events: none;
    white-space: nowrap;
  }
</style>
