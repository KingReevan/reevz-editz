<script lang="ts">
  import { openPath, revealItemInDir } from '@tauri-apps/plugin-opener';
  import { errorMessage, isCancelled } from '$lib/core/errors';
  import { baseName, dirName, joinPath, pickSavePath, stem } from '$lib/core/files';
  import { clock, fileSize, secondsShort } from '$lib/core/format';
  import type { RunningJob } from '$lib/core/jobs';
  import Card from '$lib/ui/Card.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import ProgressBar from '$lib/ui/ProgressBar.svelte';
  import Toggle from '$lib/ui/Toggle.svelte';
  import { startExport, type ExportResult } from './api';
  import type { SongOverVideoState } from './state.svelte';

  let { s, onBeforeExport }: { s: SongOverVideoState; onBeforeExport: () => void } = $props();

  let job = $state<RunningJob<ExportResult> | null>(null);
  let stage = $state('');
  let progress = $state(0);
  let result = $state<ExportResult | null>(null);
  let message = $state<{ text: string; tone: 'error' | 'info' } | null>(null);

  // Something changed since the last export: its result no longer describes what's on screen.
  $effect(() => {
    s.visual;
    s.song;
    result = null;
    message = null;
  });

  const summary = $derived.by(() => {
    const size = s.outputSize;
    return [size ? `${size[0]}×${size[1]}` : null, clock(s.outputLength), 'MP4'].filter(Boolean).join(' · ');
  });

  async function exportVideo() {
    if (!s.ready || job) return;
    onBeforeExport();
    const visual = s.visual!;
    const song = s.song!;
    const suggested = joinPath(dirName(visual.path), `${stem(visual.path)}_with_song.mp4`);
    const picked = await pickSavePath('Export video', suggested, [{ name: 'MP4 video', extensions: ['mp4'] }]);
    if (!picked) return;
    const outputPath = /\.mp4$/i.test(picked) ? picked : `${picked}.mp4`;

    result = null;
    message = null;
    stage = 'Starting';
    progress = 0;
    const running = startExport(
      {
        visualPath: visual.path,
        songPath: song.path,
        outputPath,
        songStart: s.start,
        partLength: s.isImage ? s.partLength : null,
        songVolume: s.songVolume / 100,
        keepOriginalSound: s.keepOriginal && s.canKeepOriginal,
        originalVolume: s.originalVolume / 100,
      },
      (e) => {
        if (e.type === 'stage') stage = e.label;
        else progress = e.value;
      },
    );
    job = running;
    try {
      result = await running.result;
    } catch (e) {
      message = isCancelled(e) ? { text: 'Export cancelled.', tone: 'info' } : { text: errorMessage(e), tone: 'error' };
    } finally {
      job = null;
    }
  }

  async function cancel() {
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

<Card title="Export" icon="export" disabled={!s.ready}>
  <div class="export">
    {#if s.ready}
      <div class="summary">
        <span class="num">{summary}</span>
        <span class="how">
          {#if s.isImage}
            The image stays on screen for the whole part of the song.
          {:else if s.copiesPicture}
            The picture is copied exactly, so it keeps full quality and saves in seconds.
          {:else}
            This video's format is converted to H.264 so it plays everywhere.
          {/if}
        </span>
      </div>
    {/if}

    <div class="short">
      <Toggle label="Making a YouTube Short" hint="Checks the 3-minute limit and shape" bind:checked={s.makingShort}>
        <Icon name="phone" size={15} />
      </Toggle>
    </div>

    {#each s.shortsProblems as problem (problem)}
      <p class="note warn"><Icon name="phone" size={15} /><span>{problem}</span></p>
    {/each}

    {#if job}
      <div class="running">
        <div class="running-head">
          <span>{stage}…</span>
          <span class="num">{Math.round(progress * 100)}%</span>
        </div>
        <ProgressBar value={progress} label="Export progress" />
        <button class="btn btn-sm btn-ghost cancel" onclick={cancel}><Icon name="x" size={14} /> Cancel</button>
      </div>
    {:else}
      <button class="btn btn-primary btn-lg btn-block" onclick={exportVideo} disabled={!s.ready}>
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
  .short {
    padding: 10px 12px;
    border-radius: 12px;
    background: var(--surface);
    border: 1px solid var(--line);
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
