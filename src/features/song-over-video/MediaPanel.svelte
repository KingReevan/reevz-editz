<script lang="ts">
  import { clock, fileSize } from '$lib/core/format';
  import Card from '$lib/ui/Card.svelte';
  import FileTile from '$lib/ui/FileTile.svelte';
  import type { SongOverVideoState } from './state.svelte';

  let { s, onPickVisual, onPickSong }: { s: SongOverVideoState; onPickVisual: () => void; onPickSong: () => void } =
    $props();

  const visualDetail = $derived.by(() => {
    const v = s.visual;
    if (!v) return 'MP4, MOV, JPG or PNG';
    const size = `${v.width}×${v.height}`;
    if (v.kind === 'image') return `Image · ${size}`;
    return [clock(v.duration), size, v.hasAudio ? null : 'no sound', fileSize(v.sizeBytes)].filter(Boolean).join(' · ');
  });

  const songDetail = $derived(
    s.song && s.wave ? `${clock(s.wave.duration)} · ${fileSize(s.song.sizeBytes)}` : 'MP3, M4A, WAV or FLAC',
  );
</script>

<Card title="Files" icon="folder">
  <div class="tiles">
    <FileTile
      icon={s.visual?.kind === 'image' ? 'image' : 'video'}
      label="Video or image"
      name={s.visual?.name}
      detail={visualDetail}
      loading={s.loadingVisual}
      onpick={onPickVisual}
    />
    <FileTile
      icon="music"
      label="Song"
      name={s.song?.name}
      detail={songDetail}
      loading={s.loadingSong}
      onpick={onPickSong}
    />
  </div>
</Card>

<style>
  .tiles {
    display: grid;
    gap: 10px;
  }
</style>
