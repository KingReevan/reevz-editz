<script lang="ts">
  // The video with the counter over it, drawn as the export draws it, and the controls to play
  // it and count.
  //
  // The frame on screen is followed with requestVideoFrameCallback, so a count lands on the exact
  // frame that was showing when Space was pressed, playing or paused.
  //
  // Drag the counter to move it; its centre snaps to the middle, across and down.
  import { untrack } from 'svelte';
  import { clamp, timecode } from '$lib/core/format';
  import { mediaUrl } from '$lib/core/media';
  import Icon from '$lib/ui/Icon.svelte';
  import { loadFont } from './badge';
  import { frameStart, markBeside, positionFor } from './counter';
  import CountStrip from './CountStrip.svelte';
  import type { CounterOverlayState } from './state.svelte';

  let { s, onpick }: { s: CounterOverlayState; onpick: () => void } = $props();

  const SPEEDS = [0.25, 0.5, 1];
  /** How near (in screen pixels) the counter's centre comes to the middle before it snaps there. */
  const SNAP = 8;

  let stageEl = $state<HTMLDivElement>();
  let video = $state<HTMLVideoElement>();
  let canvas = $state<HTMLCanvasElement>();
  let stageW = $state(0);
  let stageH = $state(0);
  let drag = $state<{ dx: number; dy: number; snapX: boolean; snapY: boolean } | null>(null);
  let bump = $state(false);
  let hint = $state('');
  let hintTimer: ReturnType<typeof setTimeout> | undefined;
  let bumpTimer: ReturnType<typeof setTimeout> | undefined;
  let raf = 0;

  loadFont().finally(() => (s.fontReady = true));

  const url = $derived(s.video ? mediaUrl(s.video.path) : '');
  const vw = $derived(s.video?.width || 16);
  const vh = $derived(s.video?.height || 9);
  const canPlay = $derived(!!s.video && !s.broken);

  /** Where the picture shows in the stage, in CSS pixels; `k` is CSS pixels to a video pixel. */
  const view = $derived.by(() => {
    if (!stageW || !stageH) return null;
    const k = Math.min(stageW / vw, stageH / vh);
    return { left: (stageW - vw * k) / 2, top: (stageH - vh * k) / 2, width: vw * k, height: vh * k, k };
  });

  // The counter, redrawn whenever the number, its look or the stage size changes.
  $effect(() => {
    const c = canvas;
    const v = view;
    if (!c || !v) return;
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, Math.round(v.width * dpr));
    const h = Math.max(1, Math.round(v.height * dpr));
    if (c.width !== w) c.width = w;
    if (c.height !== h) c.height = h;
    const ctx = c.getContext('2d')!;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const badge = s.badge;
    const box = s.box;
    if (!badge || !box) return;
    const k = w / vw;
    ctx.setTransform(k, 0, 0, k, 0, 0);
    badge.draw(ctx, s.count, box.left, box.top, k);
  });

  // Follows the frame on screen.
  $effect(() => {
    const el = video;
    if (!el || !url) return;
    let handle = el.requestVideoFrameCallback(function onFrame(_now, meta) {
      // Stepping quickly, a frame from an earlier step can show after the next step has begun:
      // while paused, only the frame of the last seek counts.
      if (s.playing || !el.seeking) s.frameTime = meta.mediaTime;
      handle = el.requestVideoFrameCallback(onFrame);
    });
    return () => el.cancelVideoFrameCallback(handle);
  });

  // A new video: stop.
  $effect(() => {
    url;
    untrack(stop);
  });

  $effect(() => {
    if (!video) return;
    video.defaultPlaybackRate = s.rate;
    video.playbackRate = s.rate;
  });

  export async function play() {
    const el = video;
    if (!el || !canPlay) return;
    if (el.ended || el.currentTime >= s.duration - 0.02) el.currentTime = 0;
    s.playing = true;
    try {
      await el.play();
    } catch {
      s.playing = false;
      return;
    }
    tick();
  }

  export function stop() {
    s.playing = false;
    cancelAnimationFrame(raf);
    video?.pause();
    if (video && s.video) s.time = video.currentTime;
  }

  export function toggle() {
    if (s.playing) stop();
    else play();
  }

  function tick() {
    cancelAnimationFrame(raf);
    const step = () => {
      if (!s.playing || !video) return;
      s.time = video.currentTime;
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
  }

  /** Shows the frame at `t` seconds. */
  export function seek(t: number) {
    const el = video;
    if (!el || !canPlay) return;
    t = clamp(t, 0, s.duration);
    el.currentTime = t;
    s.time = t;
    // The exact frame time follows once the frame shows.
    if (!s.playing) s.frameTime = frameStart(t, s.fps);
  }

  /** Moves `n` frames (back for negative `n`), and pauses. */
  export function step(n: number) {
    if (!canPlay) return;
    if (s.playing) stop();
    const target = clamp(s.frameTime + n * s.frame, 0, s.duration - s.frame / 2);
    // The middle of a frame, so rounding can't show its neighbour.
    seek(target + s.frame / 2);
  }

  /** Shows the frame of the count at `t`, paused. */
  export function goTo(t: number) {
    if (s.playing) stop();
    seek(t + s.frame / 2);
  }

  /** Goes to the next count after this frame (`dir` 1) or the one before it (-1). */
  export function toMark(dir: 1 | -1) {
    const t = markBeside(s.marks, s.frameTime, s.frame, dir);
    if (t !== null) goTo(t);
  }

  export function countHere() {
    if (!canPlay) return;
    if (s.countHere()) {
      bump = false;
      requestAnimationFrame(() => (bump = true));
      clearTimeout(bumpTimer);
      bumpTimer = setTimeout(() => (bump = false), 260);
    } else {
      say('This frame is already counted');
    }
  }

  export function takeBack() {
    if (!s.takeBack()) say('No count before here to take back');
  }

  function say(text: string) {
    hint = text;
    clearTimeout(hintTimer);
    hintTimer = setTimeout(() => (hint = ''), 1600);
  }

  // Dragging the counter

  function toVideo(e: PointerEvent) {
    const r = stageEl!.getBoundingClientRect();
    return { x: (e.clientX - r.left - view!.left) / view!.k, y: (e.clientY - r.top - view!.top) / view!.k };
  }

  function ondown(e: PointerEvent) {
    const box = s.box;
    if (!box || !view || e.button !== 0) return;
    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    const p = toVideo(e);
    drag = { dx: p.x - box.left, dy: p.y - box.top, snapX: false, snapY: false };
  }

  function onmove(e: PointerEvent) {
    const box = s.box;
    if (!drag || !box || !view) return;
    const p = toVideo(e);
    const left = p.x - drag.dx;
    const top = p.y - drag.dy;
    let { x, y } = positionFor(left, top, box.width, box.height, vw, vh);
    const near = SNAP / view.k;
    const snapX = Math.abs(left + box.width / 2 - vw / 2) < near;
    const snapY = Math.abs(top + box.height / 2 - vh / 2) < near;
    if (snapX) x = 0.5;
    if (snapY) y = 0.5;
    s.look.x = x;
    s.look.y = y;
    drag = { ...drag, snapX, snapY };
  }

  function onup() {
    drag = null;
  }

  const handle = $derived.by(() => {
    const box = s.box;
    if (!box || !view) return null;
    const pad = 4;
    return {
      left: view.left + box.left * view.k - pad,
      top: view.top + box.top * view.k - pad,
      width: box.width * view.k + pad * 2,
      height: box.height * view.k + pad * 2,
    };
  });

  const frameNow = $derived(Math.round(s.frameTime * s.fps));
  const frameEnd = $derived(Math.round(s.duration * s.fps));
  const facts = $derived.by(() => {
    const v = s.video;
    if (!v) return '';
    return [`${v.width}×${v.height}`, v.fps ? `${Math.round(v.fps * 100) / 100} fps` : ''].filter(Boolean).join(' · ');
  });
</script>

<div class="stage-wrap">
  <div class="stage" bind:this={stageEl} bind:clientWidth={stageW} bind:clientHeight={stageH}>
    {#if s.video}
      <!-- svelte-ignore a11y_media_has_caption -->
      <video
        bind:this={video}
        src={url}
        playsinline
        preload="auto"
        onended={stop}
        onerror={() => (s.broken = true)}
        onclick={toggle}
        style:left="{view?.left ?? 0}px"
        style:top="{view?.top ?? 0}px"
        style:width="{view?.width ?? 0}px"
        style:height="{view?.height ?? 0}px"
      ></video>
      <canvas
        bind:this={canvas}
        style:left="{view?.left ?? 0}px"
        style:top="{view?.top ?? 0}px"
        style:width="{view?.width ?? 0}px"
        style:height="{view?.height ?? 0}px"
      ></canvas>
      {#if drag?.snapX && view}
        <span class="guide across" style:left="{view.left + view.width / 2}px" style:top="{view.top}px" style:height="{view.height}px"></span>
      {/if}
      {#if drag?.snapY && view}
        <span class="guide down" style:top="{view.top + view.height / 2}px" style:left="{view.left}px" style:width="{view.width}px"></span>
      {/if}
      {#if handle && !s.broken}
        <button
          class="handle"
          class:dragging={!!drag}
          style:left="{handle.left}px"
          style:top="{handle.top}px"
          style:width="{handle.width}px"
          style:height="{handle.height}px"
          aria-label="The counter: drag it to move it"
          title="Drag to move the counter"
          onpointerdown={ondown}
          onpointermove={onmove}
          onpointerup={onup}
          onpointercancel={onup}
        ></button>
      {/if}
      {#if s.broken}
        <div class="overlay">
          <Icon name="info" size={22} />
          <p>
            This video can't be played here, so it can't be counted. iPhone videos (HEVC) play once the free
            “HEVC Video Extensions” are installed from the Microsoft Store.
          </p>
        </div>
      {/if}
    {/if}

    {#if s.loading}
      <div class="overlay">
        <span class="spinner"></span>
        <p>Reading {s.loading}…</p>
      </div>
    {:else if !s.video}
      <div class="empty">
        <span class="empty-icon"><Icon name="counter" size={24} /></span>
        <h2>Drop a video to count on</h2>
        <p>Juggles, reps, goals, laps: anything you can see happen.</p>
        <button class="btn" onclick={onpick}><Icon name="video" size={16} /> Choose a video</button>
      </div>
    {/if}
  </div>

  <div class="transport">
    <button class="play" onclick={toggle} disabled={!canPlay} aria-label={s.playing ? 'Pause' : 'Play'} title="Play or pause (K)">
      <Icon name={s.playing ? 'pause' : 'play'} size={18} />
    </button>
    <button class="btn btn-ghost btn-sm icon-btn" onclick={() => step(-1)} disabled={!canPlay} aria-label="Back one frame" title="Back one frame (←)">
      <Icon name="frameBack" size={16} />
    </button>
    <button class="btn btn-ghost btn-sm icon-btn" onclick={() => step(1)} disabled={!canPlay} aria-label="Forward one frame" title="Forward one frame (→)">
      <Icon name="frameForward" size={16} />
    </button>
    <span class="time num">{timecode(frameNow, s.fps, true)} <span>/ {timecode(frameEnd, s.fps, true)}</span></span>
    <div class="speeds" role="radiogroup" aria-label="Speed">
      {#each SPEEDS as speed (speed)}
        <button
          role="radio"
          aria-checked={s.rate === speed}
          class:on={s.rate === speed}
          disabled={!canPlay}
          onclick={(e) => {
            s.rate = speed;
            e.currentTarget.blur();
          }}
          title={speed < 1 ? 'Slower, to count fast moves' : 'Normal speed'}>{speed}×</button
        >
      {/each}
    </div>
    <span class="spacer"></span>
    {#if hint}<span class="hint" role="status">{hint}</span>{/if}
    {#if facts}<span class="facts num">{facts}</span>{/if}
    <button class="count-btn" class:bump onclick={countHere} disabled={!canPlay} title="Count one on the frame on screen (Space)">
      <span class="plus num">+1</span>
      <span>Count</span>
      <kbd>Space</kbd>
    </button>
  </div>

  <CountStrip {s} onseek={seek} />
</div>

<style>
  .stage-wrap {
    display: flex;
    flex-direction: column;
    gap: 12px;
    height: 100%;
    min-height: 0;
  }
  .stage {
    position: relative;
    flex: 1;
    min-height: 0;
    border-radius: var(--radius);
    background:
      radial-gradient(circle at 50% 40%, rgb(124 99 245 / 0.08), transparent 60%),
      var(--stage);
    border: 1px solid var(--line);
    overflow: hidden;
  }
  video,
  canvas {
    position: absolute;
    display: block;
  }
  video {
    object-fit: fill;
    cursor: pointer;
  }
  canvas {
    pointer-events: none;
  }
  .handle {
    all: unset;
    position: absolute;
    box-sizing: border-box;
    border: 1.5px dashed transparent;
    border-radius: 10px;
    cursor: grab;
    touch-action: none;
    transition: border-color 0.12s;
  }
  .stage:hover .handle {
    border-color: rgb(255 255 255 / 0.35);
  }
  .handle:hover,
  .handle:focus-visible,
  .handle.dragging {
    border-color: var(--select);
  }
  .handle.dragging {
    cursor: grabbing;
  }
  .guide {
    position: absolute;
    pointer-events: none;
    background: var(--select);
    opacity: 0.8;
  }
  .guide.across {
    width: 1px;
  }
  .guide.down {
    height: 1px;
  }

  .overlay,
  .empty {
    position: absolute;
    inset: 0;
    display: grid;
    place-content: center;
    justify-items: center;
    gap: 10px;
    padding: 24px;
    text-align: center;
    color: #c9c6da;
  }
  .overlay {
    background: rgb(5 5 7 / 0.78);
  }
  .overlay p {
    max-width: 44ch;
    font-size: 14px;
  }
  .empty {
    margin: 18px;
    border: 1.5px dashed rgb(255 255 255 / 0.12);
    border-radius: 12px;
    gap: 8px;
  }
  .empty-icon {
    display: grid;
    place-items: center;
    width: 52px;
    height: 52px;
    margin-bottom: 6px;
    border-radius: 14px;
    background: rgb(156 135 255 / 0.16);
    color: #b5a6ff;
  }
  .empty h2 {
    color: #f1effa;
    font-size: 19px;
    font-weight: 700;
    letter-spacing: -0.01em;
  }
  .empty p {
    color: #9d99b4;
    font-size: 14px;
  }
  .empty .btn {
    margin-top: 10px;
    background: rgb(255 255 255 / 0.06);
    border-color: rgb(255 255 255 / 0.12);
    color: #f1effa;
  }
  .empty .btn:hover {
    background: rgb(255 255 255 / 0.1);
  }
  .spinner {
    width: 26px;
    height: 26px;
    border-radius: 50%;
    border: 3px solid rgb(255 255 255 / 0.15);
    border-top-color: var(--accent);
    animation: spin 0.8s linear infinite;
  }
  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }

  .transport {
    display: flex;
    align-items: center;
    gap: 8px;
    flex: none;
  }
  .play {
    display: grid;
    place-items: center;
    flex: none;
    width: 42px;
    height: 42px;
    border: 0;
    border-radius: 50%;
    background: linear-gradient(180deg, var(--accent), var(--accent-strong));
    color: var(--on-accent);
    cursor: pointer;
    box-shadow: 0 6px 16px rgb(124 99 245 / 0.3);
  }
  .play:disabled {
    opacity: 0.4;
    cursor: default;
    box-shadow: none;
  }
  .icon-btn {
    width: 32px;
    padding: 0;
  }
  .time {
    flex: none;
    min-width: 132px;
    margin-left: 4px;
    font-size: 13.5px;
    font-weight: 600;
  }
  .time span {
    color: var(--faint);
    font-weight: 500;
  }
  .speeds {
    display: flex;
    padding: 2px;
    border-radius: 9px;
    background: var(--surface);
    border: 1px solid var(--line);
  }
  .speeds button {
    border: 0;
    padding: 3px 8px;
    border-radius: 7px;
    background: none;
    color: var(--muted);
    font-size: 12.5px;
    font-weight: 600;
    cursor: pointer;
  }
  .speeds button.on {
    background: var(--accent-soft);
    color: var(--accent);
  }
  .speeds button:disabled {
    cursor: default;
    opacity: 0.5;
  }
  .spacer {
    flex: 1;
  }
  .hint {
    font-size: 12.5px;
    color: var(--warn);
  }
  .facts {
    flex: none;
    font-size: 12.5px;
    color: var(--faint);
  }
  .count-btn {
    display: flex;
    align-items: center;
    gap: 9px;
    flex: none;
    height: 42px;
    padding: 0 12px 0 8px;
    border: 0;
    border-radius: 12px;
    background: linear-gradient(180deg, var(--accent), var(--accent-strong));
    color: var(--on-accent);
    font-weight: 700;
    font-size: 15px;
    cursor: pointer;
    box-shadow: 0 6px 16px rgb(124 99 245 / 0.3);
    transition:
      transform 0.12s,
      filter 0.12s;
  }
  .count-btn:hover:not(:disabled) {
    filter: brightness(1.08);
  }
  .count-btn:disabled {
    opacity: 0.4;
    cursor: default;
    box-shadow: none;
  }
  .count-btn.bump {
    transform: scale(1.07);
  }
  .plus {
    display: grid;
    place-items: center;
    min-width: 30px;
    height: 28px;
    padding: 0 4px;
    border-radius: 8px;
    background: rgb(0 0 0 / 0.16);
    font-size: 14px;
    font-weight: 800;
  }
  kbd {
    padding: 1px 6px;
    border-radius: 5px;
    background: rgb(0 0 0 / 0.16);
    font: inherit;
    font-size: 11.5px;
    font-weight: 600;
  }
</style>
