<script lang="ts">
  // Draws the counter's pictures, then has Rust lay them over the video.
  import { openPath, revealItemInDir } from '@tauri-apps/plugin-opener';
  import { errorMessage, isCancelled } from '$lib/core/errors';
  import { baseName, dirName, joinPath, pickSavePath, stem } from '$lib/core/files';
  import { clock, fileSize, secondsShort } from '$lib/core/format';
  import type { RunningJob } from '$lib/core/jobs';
  import Card from '$lib/ui/Card.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import ProgressBar from '$lib/ui/ProgressBar.svelte';
  import { startExport, type ExportResult } from './api';
  import { drawPictures, loadFont } from './badge';
  import type { CounterOverlayState } from './state.svelte';

  let { s, onBeforeExport }: { s: CounterOverlayState; onBeforeExport: () => void } = $props();

  let busy = $state(false);
  let job = $state<RunningJob<ExportResult> | null>(null);
  let stopDrawing = false;
  let stage = $state('');
  let progress = $state(0);
  let result = $state<ExportResult | null>(null);
  let message = $state<{ text: string; tone: 'error' | 'info' } | null>(null);

  // A different video: the last result no longer describes it.
  $effect(() => {
    s.video;
    result = null;
    message = null;
  });

  const summary = $derived.by(() => {
    const v = s.video;
    if (!v) return '';
    const fps = v.fps ? `${Math.round(v.fps * 100) / 100} fps` : null;
    return [`${v.width}×${v.height}`, fps, clock(v.duration), 'MP4'].filter(Boolean).join(' · ');
  });

  async function exportVideo() {
    const video = s.video;
    if (!video || !s.badge || busy) return;
    onBeforeExport();
    const suggested = joinPath(dirName(video.path), `${stem(video.path)}_counted.mp4`);
    const picked = await pickSavePath('Export video', suggested, [{ name: 'MP4 video', extensions: ['mp4'] }]);
    if (!picked) return;
    const outputPath = /\.mp4$/i.test(picked) ? picked : `${picked}.mp4`;

    busy = true;
    stopDrawing = false;
    result = null;
    message = null;
    stage = 'Drawing the counter';
    progress = 0;
    try {
      await loadFont();
      const badge = s.badge;
      if (!badge) return;
      const marks = s.marks;
      const numbers = [s.look.startAt, ...marks.map((_, i) => s.look.startAt + i + 1)];
      const drawn = await drawPictures(badge, numbers, { x: s.look.x, y: s.look.y }, (p) => (progress = p), () => stopDrawing);
      if (!drawn) {
        message = { text: 'Export cancelled.', tone: 'info' };
        return;
      }
      progress = 0;
      const running = startExport(
        { videoPath: video.path, outputPath, pictures: drawn.pictures, changes: marks, x: drawn.left, y: drawn.top },
        (e) => {
          if (e.type === 'stage') stage = e.label;
          else progress = e.value;
        },
      );
      job = running;
      result = await running.result;
    } catch (e) {
      message = isCancelled(e) ? { text: 'Export cancelled.', tone: 'info' } : { text: errorMessage(e), tone: 'error' };
    } finally {
      job = null;
      busy = false;
    }
  }

  async function cancel() {
    stopDrawing = true;
    await job?.cancel();
  }

  async function reveal(path: string) {
    try {
      await revealItemInDir(path);
    } catch (e) {
      message = { text: errorMessage(e), tone: 'error' };
    }
  }

  async function play(path: string) {
    try {
      await openPath(path);
    } catch (e) {
      message = { text: errorMessage(e), tone: 'error' };
    }
  }
</script>

<Card title="Export" icon="export" disabled={!s.video}>
  <div class="export">
    {#if s.video}
      <div class="summary">
        <span class="num">{summary}</span>
        <span class="how">The same size and frame rate as your video. Only the counter is added, and the sound is kept.</span>
      </div>
      {#if !s.marks.length}
        <p class="note warn"><Icon name="info" size={15} /><span>No counts yet: the counter shows {s.look.startAt} the whole time.</span></p>
      {/if}
    {/if}

    {#if busy}
      <div class="running">
        <div class="running-head">
          <span>{stage}…</span>
          <span class="num">{Math.round(progress * 100)}%</span>
        </div>
        <ProgressBar value={progress} label="Export progress" />
        <button class="btn btn-sm btn-ghost cancel" onclick={cancel}><Icon name="x" size={14} /> Cancel</button>
      </div>
    {:else}
      <button class="btn btn-primary btn-lg btn-block" onclick={exportVideo} disabled={!s.video || !s.badge || s.broken}>
        <Icon name="export" size={18} /> Export video
      </button>
    {/if}

    {#if result}
      <div class="result">
        <span class="ok-icon"><Icon name="check" size={16} /></span>
        <div class="result-body">
          <strong title={result.outputPath}>{baseName(result.outputPath)}</strong>
          <span class="num">
            {result.width}×{result.height} · {fileSize(result.sizeBytes)} · made in {secondsShort(result.elapsedMs / 1000)}
          </span>
        </div>
        <div class="result-actions">
          <button class="btn btn-sm" onclick={() => play(result!.outputPath)}><Icon name="play" size={13} /> Play</button>
          <button class="btn btn-sm" onclick={() => reveal(result!.outputPath)}><Icon name="folder" size={14} /> Show</button>
        </div>
      </div>
    {/if}

    {#if message}
      <p class="note {message.tone}" role="status">
        <Icon name={message.tone === 'error' ? 'alert' : 'info'} size={15} /><span>{message.text}</span>
      </p>
    {/if}
  </div>
</Card>

<style>
  .export {
    display: grid;
    gap: 12px;
  }
  .summary {
    display: grid;
    gap: 3px;
  }
  .summary .num {
    font-weight: 600;
    font-size: 14px;
  }
  .how {
    font-size: 12.5px;
    color: var(--faint);
  }
  .running {
    display: grid;
    gap: 8px;
    padding: 12px;
    border-radius: 12px;
    background: var(--surface);
    border: 1px solid var(--line);
  }
  .running-head {
    display: flex;
    justify-content: space-between;
    font-size: 13.5px;
    font-weight: 600;
  }
  .running-head .num {
    color: var(--accent);
  }
  .cancel {
    justify-self: start;
    margin-left: -6px;
  }
  .result {
    display: grid;
    grid-template-columns: auto 1fr;
    gap: 10px 10px;
    align-items: center;
    padding: 12px;
    border-radius: 12px;
    background: var(--ok-soft);
  }
  .ok-icon {
    display: grid;
    place-items: center;
    width: 30px;
    height: 30px;
    border-radius: 50%;
    background: var(--ok);
    color: #08130e;
  }
  .result-body {
    display: grid;
    min-width: 0;
  }
  .result-body strong {
    font-size: 14px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .result-body span {
    font-size: 12.5px;
    color: var(--muted);
  }
  .result-actions {
    grid-column: 1 / -1;
    display: flex;
    gap: 6px;
  }
  .result-actions .btn {
    flex: 1;
  }
</style>
