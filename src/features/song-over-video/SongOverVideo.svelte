<script lang="ts">
  // Song over video: the screen. Layout and wiring only; the rules live in state.svelte.ts.
  import { AUDIO_EXTENSIONS, IMAGE_EXTENSIONS, VIDEO_EXTENSIONS, onFileDrop, pickFile } from '$lib/core/files';
  import Icon from '$lib/ui/Icon.svelte';
  import Toggle from '$lib/ui/Toggle.svelte';
  import type { FeatureProps } from '../types';
  import ExportPanel from './ExportPanel.svelte';
  import MediaPanel from './MediaPanel.svelte';
  import Preview from './Preview.svelte';
  import SongPart from './SongPart.svelte';
  import SoundPanel from './SoundPanel.svelte';
  import { SongOverVideoState } from './state.svelte';

  let { active }: FeatureProps = $props();

  const s = new SongOverVideoState();
  // Lets automated UI checks drive this screen in development builds.
  if (import.meta.env.DEV) (window as any).__reevz = { ...(window as any).__reevz, songOverVideo: s };

  let preview = $state<ReturnType<typeof Preview>>();
  let dropping = $state(false);

  // Files dropped anywhere on the window, while this screen is showing.
  $effect(() => {
    if (!active) return;
    return onFileDrop({
      hover: (on) => (dropping = on),
      drop: (paths) => s.openPaths(paths),
    });
  });

  // Leaving the screen pauses the preview.
  $effect(() => {
    if (!active) preview?.stop();
  });

  async function pickVisual() {
    const path = await pickFile('Choose a video or an image', [
      { name: 'Video or image', extensions: [...VIDEO_EXTENSIONS, ...IMAGE_EXTENSIONS] },
    ]);
    if (path) s.openVisual(path);
  }

  async function pickSong() {
    const path = await pickFile('Choose a song', [{ name: 'Song', extensions: AUDIO_EXTENSIONS }]);
    if (path) s.openSong(path);
  }

  function onkeydown(e: KeyboardEvent) {
    if (!active || e.code !== 'Space' || e.repeat) return;
    const tag = (e.target as HTMLElement | null)?.tagName ?? '';
    if (['INPUT', 'BUTTON', 'TEXTAREA', 'SELECT', 'CANVAS'].includes(tag)) return;
    e.preventDefault();
    preview?.toggle();
  }
</script>

<svelte:window {onkeydown} />

<div class="sov">
  <header class="head">
    <div>
      <h1>Song over video</h1>
      <p>Add a song to a video, or turn one image into a music video. Pick the part of the song, then export an MP4.</p>
    </div>
    <div class="shorts">
      <Toggle label="Making a YouTube Short" hint="Checks the 3-minute limit and shape" bind:checked={s.makingShort}>
        <Icon name="phone" size={15} />
      </Toggle>
    </div>
  </header>

  {#if s.notice}
    <div class="toast {s.notice.tone}" role="alert">
      <Icon name={s.notice.tone === 'error' ? 'alert' : 'info'} size={16} />
      <span>{s.notice.text}</span>
      <button class="btn btn-ghost btn-sm" onclick={() => (s.notice = null)} aria-label="Dismiss"><Icon name="x" size={14} /></button>
    </div>
  {/if}

  <div class="stage-area">
    <Preview bind:this={preview} {s} onPickVisual={pickVisual} onPickSong={pickSong} />
  </div>

  <div class="timeline">
    <SongPart {s} />
  </div>

  <aside class="side">
    <MediaPanel {s} onPickVisual={pickVisual} onPickSong={pickSong} />
    <SoundPanel {s} />
    <ExportPanel {s} onBeforeExport={() => preview?.stop()} />
  </aside>

  {#if dropping}
    <div class="drop">
      <div class="drop-box">
        <Icon name="upload" size={30} />
        <strong>Drop to add</strong>
        <span>Videos and images go in the picture; songs go in the sound.</span>
      </div>
    </div>
  {/if}
</div>

<style>
  .sov {
    position: relative;
    display: grid;
    grid-template-columns: minmax(0, 1fr) 360px;
    grid-template-rows: auto minmax(220px, 1fr) auto;
    grid-template-areas:
      'head head'
      'stage side'
      'timeline side';
    gap: 16px 18px;
    height: 100%;
    padding: 20px 24px 22px;
  }

  .head {
    grid-area: head;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 24px;
  }
  h1 {
    font-size: 24px;
    font-weight: 800;
    letter-spacing: -0.02em;
    line-height: 1.15;
  }
  .head p {
    margin-top: 3px;
    color: var(--muted);
    font-size: 14px;
  }
  .shorts {
    flex: none;
    padding: 10px 14px;
    border-radius: 12px;
    background: var(--panel);
    border: 1px solid var(--line);
  }

  .toast {
    position: absolute;
    z-index: 5;
    top: 112px;
    left: 40px;
    right: 418px;
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 10px 10px 10px 14px;
    border: 1px solid var(--line-strong);
    border-left: 3px solid var(--accent);
    border-radius: 12px;
    background: var(--panel);
    box-shadow: 0 12px 32px rgb(0 0 0 / 0.35);
    font-size: 13.5px;
  }
  .toast.error {
    border-left-color: var(--danger);
  }
  .toast.error > :global(.icon) {
    color: var(--danger);
  }
  .toast span {
    flex: 1;
  }

  .stage-area {
    grid-area: stage;
    min-height: 0;
  }
  .timeline {
    grid-area: timeline;
    min-width: 0;
  }
  .side {
    grid-area: side;
    display: flex;
    flex-direction: column;
    gap: 14px;
    min-height: 0;
    overflow-y: auto;
    margin-right: -8px;
    padding-right: 8px;
  }

  .drop {
    position: absolute;
    inset: 10px;
    z-index: 10;
    display: grid;
    place-items: center;
    border: 2px dashed var(--accent);
    border-radius: 18px;
    background: rgb(13 12 18 / 0.78);
    backdrop-filter: blur(3px);
    pointer-events: none;
  }
  .drop-box {
    display: grid;
    justify-items: center;
    gap: 6px;
    color: #f1effa;
    text-align: center;
  }
  .drop-box :global(.icon) {
    color: var(--accent);
    margin-bottom: 4px;
  }
  .drop-box strong {
    font-size: 20px;
  }
  .drop-box span {
    color: #b3afc7;
    font-size: 14px;
  }
</style>
