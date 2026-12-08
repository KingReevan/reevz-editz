<script lang="ts">
  import { clockTenths, fileSize } from '$lib/core/format';
  import Card from '$lib/ui/Card.svelte';
  import FileTile from '$lib/ui/FileTile.svelte';
  import type { EditVideoState } from './state.svelte';

  let { s, onpick }: { s: EditVideoState; onpick: () => void } = $props();

  const detail = $derived.by(() => {
    const v = s.source;
    if (!v) return 'MP4, MOV or MKV';
    return [`${v.width}×${v.height}`, v.hasAudio ? null : 'no sound', fileSize(v.sizeBytes)].filter(Boolean).join(' · ');
  });

  const original = $derived(s.sourceFrames / s.fps);
  const removed = $derived(Math.max(0, original - s.duration));
</script>

<Card title="Video" icon="video">
  <FileTile icon="video" label="File" name={s.source?.name} {detail} loading={s.loading} onpick={onpick} />
  {#if s.source}
    <dl class="facts num">
      <div><dt>Original</dt><dd>{clockTenths(original)}</dd></div>
      <div><dt>Cut out</dt><dd class:cut={removed >= 0.05}>{clockTenths(removed)}</dd></div>
      <div><dt>Edited</dt><dd class="edited">{clockTenths(s.duration)}</dd></div>
    </dl>
  {/if}
</Card>

<style>
  .facts {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 8px;
    margin: 12px 0 0;
  }
  .facts div {
    padding: 8px 10px;
    border-radius: 10px;
    background: var(--surface);
  }
  dt {
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    color: var(--faint);
  }
  dd {
    margin: 1px 0 0;
    font-size: 15px;
    font-weight: 700;
  }
  dd.cut {
    color: var(--danger);
  }
  dd.edited {
    color: var(--accent);
  }
</style>
