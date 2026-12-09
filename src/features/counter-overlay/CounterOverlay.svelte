<script lang="ts">
  // Counter overlay: the screen. Layout, keys and wiring; the rules live in state.svelte.ts and
  // counter.ts. The keys are listed in index.ts: change both together.
  import { untrack } from 'svelte';
  import { VIDEO_EXTENSIONS, onFileDrop, pickFile } from '$lib/core/files';
  import Card from '$lib/ui/Card.svelte';
  import FileTile from '$lib/ui/FileTile.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import { clock, fileSize } from '$lib/core/format';
  import type { FeatureProps } from '../types';
  import CountsPanel from './CountsPanel.svelte';
  import ExportPanel from './ExportPanel.svelte';
  import LookPanel from './LookPanel.svelte';
  import Stage from './Stage.svelte';
  import { CounterOverlayState } from './state.svelte';

  let { active }: FeatureProps = $props();

  const s = new CounterOverlayState();
  // Lets automated UI checks drive this screen in development builds.
  if (import.meta.env.DEV) (window as any).__reevz = { ...(window as any).__reevz, counterOverlay: s };

  let stage = $state<ReturnType<typeof Stage>>();
  let dropping = $state(false);

  // Files dropped anywhere on the window, while this screen is showing.
  $effect(() => {
    if (!active) return;
    return onFileDrop({
      hover: (on) => (dropping = on),
      drop: (paths) => s.openPaths(paths),
    });
  });

  // Leaving the screen pauses the video.
  $effect(() => {
    if (!active) stage?.stop();
  });

  // The look is kept for next time.
  $effect(() => {
    JSON.stringify(s.look);
    untrack(() => s.saveLook());
  });

  async function pick() {
    const path = await pickFile('Choose a video to count on', [{ name: 'Video', extensions: VIDEO_EXTENSIONS }]);
    if (path) s.openVideo(path);
  }

  const detail = $derived.by(() => {
    const v = s.video;
    if (!v) return 'MP4, MOV, MKV or WEBM';
    return [clock(v.duration), `${v.width}×${v.height}`, fileSize(v.sizeBytes)].join(' · ');
  });

  function onkeydown(e: KeyboardEvent) {
    if (!active || !s.video || !stage) return;
    const el = e.target as HTMLElement | null;
    const tag = el?.tagName ?? '';
    const type = tag === 'INPUT' ? (el as HTMLInputElement).type : '';
    // Typing in a box, or moving a slider with the arrow keys.
    if (tag === 'TEXTAREA' || el?.isContentEditable || (tag === 'INPUT' && type !== 'range')) return;
    if (type === 'range' && e.key.startsWith('Arrow')) return;
    const action = actionFor(e);
    if (!action) return;
    e.preventDefault();
    action();
  }

  function actionFor(e: KeyboardEvent): (() => void) | null {
    const v = stage!;
    const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if (e.ctrlKey || e.metaKey) {
      if (key === 'z') return e.shiftKey ? () => s.redo() : () => s.undo();
      if (key === 'y') return () => s.redo();
      return null;
    }
    if (e.altKey) return null;
    const second = Math.round(s.fps);
    switch (key) {
      case ' ':
        // Held down, it counts once.
        return e.repeat ? () => {} : () => v.countHere();
      case 'k':
        return () => v.toggle();
      case 'ArrowLeft':
        return () => v.step(e.shiftKey ? -second : -1);
      case 'ArrowRight':
        return () => v.step(e.shiftKey ? second : 1);
      case 'ArrowUp':
        return () => v.toMark(-1);
      case 'ArrowDown':
        return () => v.toMark(1);
      case 'Backspace':
      case 'Delete':
        return () => v.takeBack();
      case 'Home':
        return () => v.goTo(0);
      case 'End':
        return () => v.goTo(Math.max(0, s.duration - s.frame));
    }
    return null;
  }
</script>

<svelte:window {onkeydown} />

<div class="co">
  <header class="head">
    <h1>Counter overlay</h1>
    <p>
      Show a running count on a video: juggles, reps, goals, anything. Press Space each time it happens, place the counter, then
      export at the same size and frame rate.
    </p>
  </header>

  {#if s.notice}
    <div class="toast {s.notice.tone}" role="alert">
      <Icon name={s.notice.tone === 'error' ? 'alert' : 'info'} size={16} />
      <span>{s.notice.text}</span>
      <button class="btn btn-ghost btn-sm" onclick={() => (s.notice = null)} aria-label="Dismiss"><Icon name="x" size={14} /></button>
    </div>
  {/if}

  <div class="main">
    <Stage bind:this={stage} {s} onpick={pick} />
  </div>

  <aside class="side">
    <Card title="Video" icon="video">
      <FileTile icon="video" label="Video" name={s.video?.name} {detail} loading={s.loading} onpick={pick} />
    </Card>
    <LookPanel {s} />
    <CountsPanel {s} ongo={(t) => stage?.goTo(t)} />
    <ExportPanel {s} onBeforeExport={() => stage?.stop()} />
  </aside>

  {#if dropping}
    <div class="drop">
      <div class="drop-box">
        <Icon name="upload" size={30} />
        <strong>Drop to count on it</strong>
        <span>Its counts are kept, so you can come back to it.</span>
      </div>
    </div>
  {/if}
</div>

<style>
  .co {
    position: relative;
    display: grid;
    grid-template-columns: minmax(0, 1fr) 360px;
    grid-template-rows: auto minmax(0, 1fr);
    grid-template-areas:
      'head head'
      'main side';
    gap: 16px 18px;
    height: 100%;
    padding: 20px 24px 22px;
  }
  .head {
    grid-area: head;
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
  .main {
    grid-area: main;
    min-height: 0;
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
