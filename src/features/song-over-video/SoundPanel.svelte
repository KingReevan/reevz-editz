<script lang="ts">
  import Card from '$lib/ui/Card.svelte';
  import Slider from '$lib/ui/Slider.svelte';
  import Toggle from '$lib/ui/Toggle.svelte';
  import type { SongOverVideoState } from './state.svelte';

  let { s }: { s: SongOverVideoState } = $props();

  const keepHint = $derived(
    s.isImage ? undefined : s.visual && !s.visual.hasAudio ? 'This video has no sound of its own' : 'Mixed under the song',
  );
</script>

<Card title="Sound" icon="volume" disabled={!s.ready}>
  <div class="rows">
    <Slider label="Song volume" bind:value={s.songVolume} />
    {#if !s.isImage}
      <Toggle label="Keep the video's own sound" hint={keepHint} bind:checked={s.keepOriginal} disabled={!s.canKeepOriginal} />
      {#if s.keepOriginal && s.canKeepOriginal}
        <Slider label="Video's own sound" bind:value={s.originalVolume} />
      {/if}
    {/if}
  </div>
</Card>

<style>
  .rows {
    display: grid;
    gap: 16px;
  }
</style>
