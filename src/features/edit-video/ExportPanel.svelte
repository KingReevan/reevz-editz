<script lang="ts">
  import { openPath, revealItemInDir } from '@tauri-apps/plugin-opener';
  import { errorMessage, isCancelled } from '$lib/core/errors';
  import { baseName, dirName, joinPath, pickSavePath, stem } from '$lib/core/files';
  import { clock, fileSize, secondsShort } from '$lib/core/format';
  import type { RunningJob } from '$lib/core/jobs';
  import Card from '$lib/ui/Card.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import ProgressBar from '$lib/ui/ProgressBar.svelte';
  import { startExport, type ExportResult } from './api';
  import type { EditVideoState } from './state.svelte';

  let { s, onBeforeExport }: { s: EditVideoState; onBeforeExport: () => void } = $props();

  /** The export under way: drawing its graphics, then the export itself. */
  let job = $state<{ cancel: () => unknown } | null>(null);
  let stage = $state('');
  let progress = $state(0);
  let result = $state<ExportResult | null>(null);
  let message = $state<{ text: string; tone: 'error' | 'info' } | null>(null);

  const summary = $derived(s.clips.length ? [`${s.format.width}×${s.format.height}`, clock(s.duration), 'MP4'].join(' · ') : '');

  /** Named after the first video in the edit (or the first file), beside it. */
  function suggestedPath() {
    const files = s.media.filter((m) => !m.graphic && s.clips.some((c) => c.source === m.id));
    const first = files.find((m) => m.info.kind === 'video') ?? files[0];
    return first ? joinPath(dirName(first.info.path), `${stem(first.info.path)}_edited.mp4`) : 'edited.mp4';
  }

  async function exportVideo() {
    if (!s.canExport || job) return;
    onBeforeExport();
    const picked = await pickSavePath('Export video', suggestedPath(), [{ name: 'MP4 video', extensions: ['mp4'] }]);
    if (!picked) return;
    const outputPath = /\.mp4$/i.test(picked) ? picked : `${picked}.mp4`;

    result = null;
    message = null;
    stage = 'Starting';
    progress = 0;
    // Cancel works while the graphics are drawn too.
    let cancelled = false;
    job = { cancel: () => (cancelled = true) };
    s.exporting = true;
    try {
      const request = await s.exportRequest(outputPath, (done) => {
        stage = 'Drawing the graphics';
        progress = done;
        if (cancelled) throw new Error('cancelled');
      });
      if (cancelled) throw new Error('cancelled');
      progress = 0;
      const running: RunningJob<ExportResult> = startExport(request, (e) => {
        if (e.type === 'stage') stage = e.label;
        else progress = e.value;
      });
      job = running;
      result = await running.result;
    } catch (e) {
      message = cancelled || isCancelled(e) ? { text: 'Export cancelled.', tone: 'info' } : { text: errorMessage(e), tone: 'error' };
    } finally {
      job = null;
      s.exporting = false;
    }
  }

  async function open(action: (path: string) => Promise<void>, path: string) {
    try {
      await action(path);
    } catch (e) {
      message = { text: errorMessage(e), tone: 'error' };
    }
  }
</script>

<Card title="Export" icon="export" disabled={!s.canExport && !job}>
  <div class="export">
    {#if summary}
      <div class="summary">
        <span class="num">{summary}</span>
        <span class="how">Every cut lands exactly on its frame, and every track is laid in as you see it. The video is saved as high-quality H.264. Hidden and muted tracks are left out.</span>
      </div>
    {/if}

    {#if job}
      <div class="running">
        <div class="running-head">
          <span>{stage}…</span>
          <span class="num">{Math.round(progress * 100)}%</span>
        </div>
        <ProgressBar value={progress} label="Export progress" />
        <button class="btn btn-sm btn-ghost cancel" onclick={() => job?.cancel()}><Icon name="x" size={14} /> Cancel</button>
      </div>
    {:else}
      <button class="btn btn-primary btn-lg btn-block" onclick={exportVideo} disabled={!s.canExport}>
        <Icon name="export" size={18} /> Export video
      </button>
    {/if}

    {#if result}
      <div class="result">
        <span class="ok-icon"><Icon name="check" size={16} /></span>
        <div class="result-body">
          <strong title={result.outputPath}>{baseName(result.outputPath)}</strong>
          <span class="num">
            {fileSize(result.sizeBytes)} · {clock(result.duration)} · made in {secondsShort(result.elapsedMs / 1000)}
          </span>
        </div>
        <div class="result-actions">
          <button class="btn btn-sm" onclick={() => open(openPath, result!.outputPath)}><Icon name="play" size={13} /> Play</button>
          <button class="btn btn-sm" onclick={() => open(revealItemInDir, result!.outputPath)}><Icon name="folder" size={14} /> Show</button>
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
    gap: 10px;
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
