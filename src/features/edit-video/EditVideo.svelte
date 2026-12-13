<script lang="ts">
  // Edit video: the screen. Layout, importing files and keyboard shortcuts; the rules live in
  // state.svelte.ts and timeline.ts.
  import AssistantPanel from '$lib/agent/AssistantPanel.svelte';
  import { AssistantSession } from '$lib/agent/session.svelte';
  import { AUDIO_EXTENSIONS, IMAGE_EXTENSIONS, VIDEO_EXTENSIONS, fileGroup, onFileDrop, pickFiles, type Point } from '$lib/core/files';
  import Icon from '$lib/ui/Icon.svelte';
  import { openSettings } from '../../settings/open';
  import type { FeatureProps } from '../types';
  import ExportPanel from './ExportPanel.svelte';
  import InspectorPanel from './InspectorPanel.svelte';
  import MediaPanel from './MediaPanel.svelte';
  import Timeline from './Timeline.svelte';
  import Viewer from './Viewer.svelte';
  import { EditVideoState } from './state.svelte';
  import { SYSTEM_PROMPT, contextText } from './assistant/prompt';
  import { editVideoTools, viewOf } from './assistant/tools';

  let { active }: FeatureProps = $props();

  const s = new EditVideoState();

  // The assistant edits this same state; everything it does for one request is one undo step.
  const assistant = new AssistantSession({
    system: SYSTEM_PROMPT,
    tools: editVideoTools(s),
    context: (askFirst) => contextText(viewOf(s), askFirst),
    begin: () => s.beginBatch(),
    end: () => {
      const before = s.endBatch();
      if (!before) return null;
      return {
        can: () => s.undoesTo(before),
        run: () => {
          if (s.undoesTo(before)) s.undo();
        },
      };
    },
  });
  // Lets automated UI checks drive this screen, and the assistant's tools, in development builds.
  if (import.meta.env.DEV) (window as any).__reevz = { ...(window as any).__reevz, editVideo: s, assistant, assistantTools: editVideoTools(s) };
  const SUGGESTIONS = [
    'Cut the long pauses',
    'Remove the ums and ahs',
    'Put my logo small in the top-right corner',
    'Add a big 10-second countdown in the corner',
    'Make a 30-second version with the best moments',
  ];
  /** What the side column shows: the editing panels, or the assistant. */
  let side = $state<'edit' | 'assistant'>('edit');

  let viewer = $state<ReturnType<typeof Viewer>>();
  let timeline = $state<ReturnType<typeof Timeline>>();
  /** Files being dragged over the window: onto a track of the timeline, or anywhere else. */
  let dropping = $state<'track' | 'pool' | null>(null);

  // Files dropped on a track go there; anywhere else on the window, into the media pool (and
  // onto an empty timeline).
  $effect(() => {
    if (!active) return;
    return onFileDrop({
      hover: (on, at) => (dropping = !on ? null : at && spotFor(['x.mp4'], at) ? 'track' : 'pool'),
      drop: (paths, at) => s.import(paths, at ? spotFor(paths, at) : null),
    });
  });

  /** Where files dropped at window point `at` would go on the timeline, if over it. */
  function spotFor(paths: string[], at: Point) {
    return timeline?.spotAt(at.x, at.y, fileGroup(paths[0]) === 'audio' ? 'audio' : 'video') ?? null;
  }

  // Leaving the screen pauses playback.
  $effect(() => {
    if (!active) viewer?.stop();
  });

  async function pick() {
    const paths = await pickFiles('Import videos, pictures and songs', [
      { name: 'Videos, pictures and songs', extensions: [...VIDEO_EXTENSIONS, ...IMAGE_EXTENSIONS, ...AUDIO_EXTENSIONS] },
      { name: 'Video', extensions: VIDEO_EXTENSIONS },
      { name: 'Picture', extensions: IMAGE_EXTENSIONS },
      { name: 'Sound', extensions: AUDIO_EXTENSIONS },
    ]);
    if (paths.length) s.import(paths);
  }

  /**
   * Whether the focused field uses key `e` itself: anything typed into a text box, and the arrows
   * and Home/End on a slider. Other keys still work after using a slider in the inspector.
   */
  function ownKey(e: KeyboardEvent) {
    const target = e.target as HTMLElement | null;
    if (!target) return false;
    if (target.isContentEditable || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT') return true;
    if (target.tagName !== 'INPUT') return false;
    const type = (target as HTMLInputElement).type;
    if (type === 'range') return /^(Arrow|Home$|End$|Page)/.test(e.key);
    return !['checkbox', 'radio', 'button'].includes(type);
  }

  /** Keyboard shortcuts, following DaVinci Resolve where it has one. Settings lists them from shortcuts.ts: change both together. */
  function onkeydown(e: KeyboardEvent) {
    if (!active || !s.hasMedia || !viewer || ownKey(e)) return;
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
        if (key === 'f') return () => v.toggleFullscreen();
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
        case 'f':
          return () => v.toggleFullscreen();
        case 'z':
          return e.shiftKey ? () => s.zoomToFit() : null;
        case '=':
        case '+':
          return () => s.zoomBy(1.6);
        case '-':
          return () => s.zoomBy(1 / 1.6);
        case 'Escape':
          return document.fullscreenElement ? () => v.toggleFullscreen() : () => s.clearSelection();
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
    <p>Cut, layer and mix videos, pictures and songs on tracks, then export one MP4.</p>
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
    <div class="tabs" role="tablist" aria-label="Side panel">
      <button class="tab" role="tab" aria-selected={side === 'edit'} class:on={side === 'edit'} onclick={() => (side = 'edit')}>
        <Icon name="sliders" size={14} /> Edit
      </button>
      <button class="tab" role="tab" aria-selected={side === 'assistant'} class:on={side === 'assistant'} onclick={() => (side = 'assistant')}>
        <Icon name="sparkles" size={14} /> Assistant
        {#if assistant.running}<span class="busy" title="Working"></span>{/if}
      </button>
    </div>
    <!-- Both stay mounted while hidden, so an export or a request keeps going. -->
    <div class="pane edit" hidden={side !== 'edit'}>
      <MediaPanel {s} onimport={pick} />
      <InspectorPanel {s} />
      <ExportPanel {s} onBeforeExport={() => viewer?.stop()} />
    </div>
    <div class="pane" hidden={side !== 'assistant'}>
      <AssistantPanel session={assistant} suggestions={SUGGESTIONS} onsettings={() => openSettings('assistant')} />
    </div>
  </aside>

  <div class="timeline-area">
    <Timeline bind:this={timeline} {s} onseek={(t) => viewer?.seek(t)} />
  </div>

  {#if dropping}
    <div class="drop {dropping}">
      <div class="drop-box">
        <Icon name="upload" size={dropping === 'track' ? 18 : 30} />
        {#if dropping === 'track'}
          <strong>Drop on a track</strong>
          <span>It goes where you let go, over what's there.</span>
        {:else}
          <strong>{s.clips.length ? 'Drop to add to your media' : 'Drop to start editing'}</strong>
          <span>{s.clips.length ? 'Then drag it onto a track, or press + to put it at the playhead.' : 'Videos and pictures go one after another; songs go under them.'}</span>
        {/if}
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
    gap: 12px;
    min-height: 0;
  }
  .tabs {
    display: flex;
    gap: 3px;
    padding: 3px;
    border: 1px solid var(--line);
    border-radius: 11px;
    background: var(--panel);
  }
  .tab {
    flex: 1;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 7px;
    height: 30px;
    border: 0;
    border-radius: 8px;
    background: transparent;
    color: var(--muted);
    font: 600 13px/1 var(--font);
    cursor: pointer;
  }
  .tab:hover {
    color: var(--ink);
  }
  .tab.on {
    background: var(--surface);
    color: var(--ink);
    box-shadow: inset 0 0 0 1px var(--line-strong);
  }
  .tab.on :global(.icon) {
    color: var(--accent);
  }
  .busy {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--accent);
    animation: pulse 1.2s ease-in-out infinite;
  }
  @keyframes pulse {
    50% {
      opacity: 0.3;
    }
  }
  .pane {
    flex: 1;
    display: flex;
    flex-direction: column;
    min-height: 0;
  }
  .pane[hidden] {
    display: none;
  }
  .pane.edit {
    gap: 14px;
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
  /* Over the viewer and the panels: into the media pool. */
  .drop.pool {
    grid-row: 1 / 3;
    grid-column: 1 / -1;
    inset: 0;
  }
  /* Over the timeline: the tracks stay in sight, to aim at one. */
  .drop.track {
    grid-row: 3;
    grid-column: 1 / -1;
    inset: 0;
    place-items: start center;
    padding-top: 8px;
    background: rgb(124 99 245 / 0.06);
    backdrop-filter: none;
  }
  .drop.track .drop-box {
    grid-auto-flow: column;
    align-items: center;
    gap: 10px;
    padding: 6px 14px;
    border-radius: 10px;
    background: rgb(13 12 18 / 0.86);
  }
  .drop.track .drop-box :global(.icon) {
    margin: 0;
  }
  .drop.track .drop-box strong {
    font-size: 14px;
  }
  .drop.track .drop-box span {
    font-size: 12.5px;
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
