<script lang="ts">
  // Edit video: the screen. Layout, file opening and keyboard shortcuts; the rules live in
  // state.svelte.ts and timeline.ts.
  import { VIDEO_EXTENSIONS, fileGroup, onFileDrop, pickFile } from '$lib/core/files';
  import Icon from '$lib/ui/Icon.svelte';
  import type { FeatureProps } from '../types';
  import ExportPanel from './ExportPanel.svelte';
  import KeysPanel from './KeysPanel.svelte';
  import SourcePanel from './SourcePanel.svelte';
  import Timeline from './Timeline.svelte';
  import Viewer from './Viewer.svelte';
  import { EditVideoState } from './state.svelte';

  let { active }: FeatureProps = $props();

  const s = new EditVideoState();
  // Lets automated UI checks drive this screen in development builds.
  if (import.meta.env.DEV) (window as any).__reevz = { ...(window as any).__reevz, editVideo: s };

  let viewer = $state<ReturnType<typeof Viewer>>();
  let dropping = $state(false);

  // Files dropped anywhere on the window, while this screen is showing.
  $effect(() => {
    if (!active) return;
    return onFileDrop({
      hover: (on) => (dropping = on),
      drop: (paths) => s.open(paths.find((p) => fileGroup(p) === 'video') ?? paths[0]),
    });
  });

  // Leaving the screen pauses playback.
  $effect(() => {
    if (!active) viewer?.stop();
  });

  async function pick() {
    const path = await pickFile('Choose a video to edit', [{ name: 'Video', extensions: VIDEO_EXTENSIONS }]);
    if (path) s.open(path);
  }

  /** Keyboard shortcuts, following DaVinci Resolve where it has one. */
  function onkeydown(e: KeyboardEvent) {
    if (!active || !s.source || !viewer) return;
    const target = e.target as HTMLElement | null;
    if (target?.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target?.tagName ?? '')) return;
    const v = viewer;
    const ctrl = e.ctrlKey || e.metaKey;
    const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;

    const action = ((): (() => void) | null => {
      if (ctrl) {
        if (key === 'z') return e.shiftKey ? () => s.redo() : () => s.undo();
        if (key === 'y') return () => s.redo();
        if (key === 'b' || key === '\\' || key === 'k') return () => s.splitAtPlayhead();
        if (key === '=' || key === '+') return () => s.zoomBy(1.6);
        if (key === '-') return () => s.zoomBy(1 / 1.6);
        if (key === 'a') return () => s.selectAll();
        if (e.altKey && key === 'l') return () => s.toggleLink();
        // Ctrl+Shift+, and Ctrl+Shift+. (as in Resolve): swap the selected clips with their neighbour.
        if (key === '<' || (e.shiftKey && key === ',')) return () => s.swap(-1);
        if (key === '>' || (e.shiftKey && key === '.')) return () => s.swap(1);
        return null;
      }
      if (e.altKey) {
        if (key === 'x') return () => s.clearMarks();
        if (key === 'i') return () => s.clearMarks('in');
        if (key === 'o') return () => s.clearMarks('out');
        if (key === 'ArrowLeft') return () => s.swap(-1);
        if (key === 'ArrowRight') return () => s.swap(1);
        return null;
      }
      switch (key) {
        case ' ':
        case 'Spacebar':
          return e.repeat ? () => {} : () => v.toggle();
        case 'k':
          return () => v.stop();
        case 'l':
          return () => v.play();
        case 'ArrowLeft':
          return () => v.step(e.shiftKey ? -Math.round(s.fps) : -1);
        case 'ArrowRight':
          return () => v.step(e.shiftKey ? Math.round(s.fps) : 1);
        case 'ArrowUp':
          return () => v.jumpToEdit(-1);
        case 'ArrowDown':
          return () => v.jumpToEdit(1);
        case 'Home':
          return () => v.seek(0);
        case 'End':
          return () => v.seek(s.duration);
        case 'i':
          return () => s.setMarkIn();
        case 'o':
          return () => s.setMarkOut();
        // As in Resolve: Backspace leaves a gap, Delete closes it up (so does Shift+Backspace).
        case 'Backspace':
          return () => s.deleteSelected(e.shiftKey);
        case 'Delete':
          return () => s.deleteSelected(true);
        case ',':
          return () => s.nudge(-1);
        case '.':
          return () => s.nudge(1);
        case 'a':
          return () => (s.tool = 'select');
        case 't':
          return () => (s.tool = 'trim');
        case 'b':
          return () => (s.tool = 'blade');
        case 'n':
          return () => (s.snapping = !s.snapping);
        case 'z':
          return e.shiftKey ? () => s.zoomToFit() : null;
        case '=':
        case '+':
          return () => s.zoomBy(1.6);
        case '-':
          return () => s.zoomBy(1 / 1.6);
        case 'Escape':
          return () => s.clearSelection();
        default:
          return null;
      }
    })();
    if (!action) return;
    e.preventDefault();
    action();
  }
</script>

<svelte:window {onkeydown} />

<div class="ev">
  <header class="head">
    <h1>Edit video</h1>
    <p>Cut out the parts you don't want, then export the rest as one MP4.</p>
  </header>

  {#if s.notice}
    <div class="toast {s.notice.tone}" role={s.notice.tone === 'error' ? 'alert' : 'status'}>
      <Icon name={s.notice.tone === 'error' ? 'alert' : 'info'} size={16} />
      <span>{s.notice.text}</span>
      <button class="btn btn-ghost btn-sm" onclick={() => (s.notice = null)} aria-label="Dismiss"><Icon name="x" size={14} /></button>
    </div>
  {/if}

  <div class="viewer-area">
    <Viewer bind:this={viewer} {s} onpick={pick} />
  </div>

  <aside class="side">
    <SourcePanel {s} onpick={pick} />
    <ExportPanel {s} onBeforeExport={() => viewer?.stop()} />
    <KeysPanel />
  </aside>

  <div class="timeline-area">
    <Timeline {s} onseek={(t) => viewer?.seek(t)} />
  </div>

  {#if dropping}
    <div class="drop">
      <div class="drop-box">
        <Icon name="upload" size={30} />
        <strong>Drop to edit</strong>
        <span>A new video replaces the one on the timeline.</span>
      </div>
    </div>
  {/if}
</div>

<style>
  .ev {
    position: relative;
    display: grid;
    grid-template-columns: minmax(0, 1fr) 340px;
    grid-template-rows: auto minmax(180px, 1fr) auto;
    grid-template-areas:
      'head head'
      'viewer side'
      'timeline timeline';
    gap: 14px 18px;
    height: 100%;
    padding: 20px 24px 18px;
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
    top: 84px;
    left: 40px;
    right: 398px;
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

  .viewer-area {
    grid-area: viewer;
    min-height: 0;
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
  .timeline-area {
    grid-area: timeline;
    min-width: 0;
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
