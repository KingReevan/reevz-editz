<script lang="ts">
  // The whole video as a bar with a tick at each count. Click or drag along it to move the playhead.
  import { clamp } from '$lib/core/format';
  import type { CounterOverlayState } from './state.svelte';

  let { s, onseek }: { s: CounterOverlayState; onseek: (t: number) => void } = $props();

  let bar = $state<HTMLDivElement>();
  let scrubbing = false;

  const pct = (t: number) => `${s.duration ? clamp(t / s.duration, 0, 1) * 100 : 0}%`;

  function timeAt(e: PointerEvent) {
    const r = bar!.getBoundingClientRect();
    return clamp((e.clientX - r.left) / r.width, 0, 1) * s.duration;
  }

  function ondown(e: PointerEvent) {
    if (!s.video || s.broken || e.button !== 0) return;
    scrubbing = true;
    bar!.setPointerCapture(e.pointerId);
    onseek(timeAt(e));
  }

  function onmove(e: PointerEvent) {
    if (scrubbing) onseek(timeAt(e));
  }
</script>

<div
  class="strip"
  class:off={!s.video || s.broken}
  bind:this={bar}
  role="slider"
  tabindex="-1"
  aria-label="Position, with a tick at each count"
  aria-valuemin={0}
  aria-valuemax={s.duration}
  aria-valuenow={s.time}
  onpointerdown={ondown}
  onpointermove={onmove}
  onpointerup={() => (scrubbing = false)}
  onpointercancel={() => (scrubbing = false)}
>
  <div class="track">
    <div class="played" style:width={pct(s.playing ? s.time : s.frameTime)}></div>
  </div>
  {#each s.marks as m, i (m)}
    <span class="tick" class:current={i === s.currentMark} style:left={pct(m)}></span>
  {/each}
  <span class="head" style:left={pct(s.playing ? s.time : s.frameTime)}></span>
</div>

<style>
  .strip {
    position: relative;
    flex: none;
    height: 34px;
    margin: 0 7px;
    cursor: pointer;
    touch-action: none;
  }
  .strip.off {
    cursor: default;
    opacity: 0.5;
  }
  .track {
    position: absolute;
    left: 0;
    right: 0;
    top: 50%;
    height: 6px;
    margin-top: -3px;
    border-radius: 3px;
    background: var(--line-strong);
    overflow: hidden;
  }
  .played {
    height: 100%;
    background: var(--accent-line);
  }
  .tick {
    position: absolute;
    top: 6px;
    bottom: 6px;
    width: 2px;
    margin-left: -1px;
    border-radius: 1px;
    background: var(--ok);
    opacity: 0.85;
    pointer-events: none;
  }
  .tick.current {
    background: var(--select);
    opacity: 1;
  }
  .head {
    position: absolute;
    top: 2px;
    bottom: 2px;
    width: 3px;
    margin-left: -1.5px;
    border-radius: 2px;
    background: var(--head);
    box-shadow: 0 0 0 2px rgb(0 0 0 / 0.25);
    pointer-events: none;
  }
</style>
