<script lang="ts">
  import { clockTenths, secondsShort } from '$lib/core/format';
  import Card from '$lib/ui/Card.svelte';
  import Waveform from './Waveform.svelte';
  import type { SongOverVideoState } from './state.svelte';

  let { s }: { s: SongOverVideoState } = $props();

  const songShorter = $derived(!s.isImage && !!s.visual && !!s.wave && s.songDuration < s.visual.duration);
</script>

<Card title="Part of the song" icon="wave" disabled={!s.wave && !s.loadingSong} class="song-part">
  {#snippet aside()}
    {#if s.wave}
      <span class="range num">
        {clockTenths(s.start)} <span class="arrow">→</span> {clockTenths(s.start + s.partSpan)}
        <span class="len">{secondsShort(s.partSpan)}</span>
      </span>
    {/if}
  {/snippet}

  <Waveform {s} />

  <div class="controls">
    <div class="group">
      <span class="lbl">Start</span>
      <button class="btn btn-sm" onclick={() => (s.isImage ? s.moveStartEdge(s.start - 1) : s.setStart(s.start - 1))} aria-label="Start one second earlier">−1s</button>
      <button class="btn btn-sm" onclick={() => (s.isImage ? s.moveStartEdge(s.start + 1) : s.setStart(s.start + 1))} aria-label="Start one second later">+1s</button>
      {#if !s.isImage}
        <button class="btn btn-sm" onclick={() => s.setStart(0)}>From the beginning</button>
      {/if}
    </div>
    {#if s.isImage}
      <div class="group">
        <span class="lbl">End</span>
        <button class="btn btn-sm" onclick={() => s.moveEndEdge(s.start + s.partLength - 1)} aria-label="End one second earlier">−1s</button>
        <button class="btn btn-sm" onclick={() => s.moveEndEdge(s.start + s.partLength + 1)} aria-label="End one second later">+1s</button>
        <button class="btn btn-sm" onclick={() => s.useWholeSong()}>Whole song</button>
      </div>
    {/if}
    <p class="hint">
      {#if s.isImage}
        Drag the part, or its edges, to choose where the song starts and ends. The video is as long as the part.
      {:else}
        Drag the part to choose where the song starts. It's as long as your video.
      {/if}
    </p>
  </div>

  {#if songShorter}
    <p class="note warn">
      The song is shorter than your video, so it plays from the beginning and the last
      {secondsShort(s.visual!.duration - s.songDuration)} of the video has no song.
    </p>
  {/if}
</Card>

<style>
  .range {
    display: flex;
    align-items: baseline;
    gap: 6px;
    font-size: 15px;
    font-weight: 700;
  }
  .arrow {
    color: var(--faint);
    font-weight: 500;
  }
  .len {
    margin-left: 4px;
    padding: 2px 8px;
    border-radius: 999px;
    background: var(--accent-soft);
    color: var(--accent);
    font-size: 12px;
    font-weight: 600;
  }
  .controls {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 10px 18px;
    margin-top: 12px;
  }
  .group {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .lbl {
    font-size: 12.5px;
    color: var(--faint);
    margin-right: 2px;
  }
  .hint {
    flex: 1;
    min-width: 220px;
    font-size: 12.5px;
    color: var(--faint);
    text-align: right;
  }
  .note {
    margin-top: 12px;
  }
</style>
