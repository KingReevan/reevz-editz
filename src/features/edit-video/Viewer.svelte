<script lang="ts">
  // Plays the edit: the video with the cut-out parts skipped.
  //
  // Two video elements take turns. While one plays a stretch of the video, the other waits,
  // already on the first frame of the next stretch, so a cut plays without a pause to seek. Clips
  // with nothing cut between them play as one stretch, so a split alone never jumps.
  import { untrack } from 'svelte';
  import { clamp, timecode } from '$lib/core/format';
  import { mediaUrl } from '$lib/core/media';
  import Icon from '$lib/ui/Icon.svelte';
  import { runIndexAt, runs as toRuns } from './timeline';
  import type { EditVideoState } from './state.svelte';

  let { s, onpick }: { s: EditVideoState; onpick: () => void } = $props();

  let videos = $state<HTMLVideoElement[]>([]);
  /** Which of the two is on screen. */
  let front = $state(0);
  let broken = $state(false);
  let raf = 0;
  /** The stretch playing now, and the one the hidden video waits at (-1 for none). */
  let current = -1;
  let parked = -1;
  /** A seek asked for while the video was still busy with the last one. */
  let pendingSeek: number | null = null;

  const url = $derived(s.source ? mediaUrl(s.source.path) : '');
  const runs = $derived(toRuns(s.clips));
  const canPlay = $derived(!!s.source && !broken && s.clips.length > 0);

  // A new video: stop and start over on the first video element.
  $effect(() => {
    url;
    untrack(() => {
      halt();
      front = 0;
      broken = false;
      current = parked = -1;
    });
  });

  // Stopped: show the frame under the playhead (or the edge being trimmed). Reading the
  // playhead here also re-runs this every frame while playing, which returns at once.
  $effect(() => {
    const frame = s.shownFrame;
    if (s.playing || frame === null) return;
    untrack(() => show(frame));
  });

  // The edit changed while playing: carry on from the playhead with the new clips.
  $effect(() => {
    s.clips;
    untrack(() => {
      if (s.playing) restart();
    });
  });

  /** Shows source frame `frame` on the front video. */
  function show(frame: number) {
    const v = videos[front];
    if (!v) return;
    // The middle of the frame, so rounding can't land on its neighbour.
    const t = (frame + 0.5) / s.fps;
    if (v.seeking) pendingSeek = t;
    else if (Math.abs(v.currentTime - t) > 1e-4) v.currentTime = t;
  }

  function onseeked(e: Event) {
    const v = e.currentTarget as HTMLVideoElement;
    if (v !== videos[front] || pendingSeek === null) return;
    const t = pendingSeek;
    pendingSeek = null;
    v.currentTime = t;
  }

  export async function play() {
    if (!canPlay || s.playing) return;
    const fps = s.fps;
    let f = s.playheadFrame;
    if (f >= s.frames - 1) f = 0;
    const i = runIndexAt(runs, f);
    const run = runs[i];
    const v = videos[front];
    if (!v || !run) return;
    s.playhead = f / fps;
    // Seek only when the frame on screen is not frame f already: a seek costs a moment before play starts.
    const at = (run.start + (f - run.at)) / fps;
    if (Math.floor(v.currentTime * fps + 0.001) !== run.start + (f - run.at) || v.seeking) v.currentTime = at + 0.001;
    current = i;
    s.playing = true;
    park(i + 1);
    try {
      await v.play();
    } catch {
      if (s.playing) halt();
      return;
    }
    if (s.playing) loop();
  }

  /** Stops, leaving the playhead on the frame on screen. */
  export function stop() {
    if (!s.playing) return;
    const f = s.playheadFrame;
    halt();
    s.playhead = f / s.fps;
  }

  export function toggle() {
    if (s.playing) stop();
    else play();
  }

  /** Moves the playhead to timeline second `t`; playback carries on from there. */
  export function seek(t: number) {
    s.playhead = clamp(t, 0, s.duration);
    if (s.playing) restart();
  }

  export function seekFrame(f: number) {
    seek(clamp(Math.round(f), 0, s.frames) / s.fps);
  }

  /** Steps `n` frames from the frame on screen, stopping first. */
  export function step(n: number) {
    stop();
    seekFrame(s.playheadFrame + n);
  }

  /** Jumps to the cut before (-1) or after (1) the playhead. */
  export function jumpToEdit(direction: -1 | 1) {
    const point = s.editPoint(direction);
    if (point !== null) seekFrame(point);
  }

  function halt() {
    s.playing = false;
    cancelAnimationFrame(raf);
    for (const v of videos) v?.pause();
  }

  function restart() {
    halt();
    play();
  }

  /** Puts the hidden video on the first frame of stretch `i`, ready to take over. */
  function park(i: number) {
    const back = videos[1 - front];
    parked = -1;
    if (!back || i >= runs.length) return;
    back.currentTime = runs[i].start / s.fps + 0.001;
    parked = i;
  }

  function loop() {
    cancelAnimationFrame(raf);
    const tick = () => {
      if (!s.playing) return;
      const v = videos[front];
      const run = runs[current];
      if (!v || !run) return halt();
      const fps = s.fps;
      // A quarter of a frame early, so no frame after the cut is shown.
      if (v.currentTime >= (run.end - 0.25) / fps || v.ended) {
        if (current + 1 >= runs.length) {
          halt();
          s.playhead = s.duration;
          return;
        }
        handOver();
      } else {
        s.playhead = (run.at + v.currentTime * fps - run.start) / fps;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
  }

  /** The hidden video takes over with the next stretch; the other one goes to wait at the one after. */
  function handOver() {
    const next = current + 1;
    const leaving = videos[front];
    const arriving = videos[1 - front];
    if (parked !== next) arriving.currentTime = runs[next].start / s.fps + 0.001;
    leaving.pause();
    front = 1 - front;
    current = next;
    s.playhead = runs[next].at / s.fps;
    arriving.play().catch(() => halt());
    park(next + 1);
  }

  const facts = $derived.by(() => {
    const v = s.source;
    if (!v) return '';
    return [v.width && v.height ? `${v.width}×${v.height}` : '', v.fps ? `${Math.round(v.fps * 100) / 100} fps` : '']
      .filter(Boolean)
      .join(' · ');
  });
</script>

<div class="viewer">
  <div class="stage">
    {#if url}
      {#each [0, 1] as i (i)}
        <!-- svelte-ignore a11y_media_has_caption -->
        <video
          bind:this={videos[i]}
          class:front={i === front}
          src={url}
          playsinline
          preload="auto"
          {onseeked}
          onerror={() => (broken = true)}
          onclick={toggle}
        ></video>
      {/each}
      {#if broken}
        <div class="overlay">
          <Icon name="info" size={22} />
          <p>This video can't be played here, but you can still cut it on the timeline and export it.</p>
        </div>
      {/if}
    {/if}

    {#if s.loading}
      <div class="overlay">
        <span class="spinner"></span>
        <p>Reading {s.loading}…</p>
      </div>
    {:else if !s.source}
      <div class="empty">
        <span class="empty-icon"><Icon name="scissors" size={24} /></span>
        <h2>Drop a video to start cutting</h2>
        <p>Drop it anywhere in this window, or choose it.</p>
        <button class="btn" onclick={onpick}><Icon name="video" size={16} /> Choose a video</button>
      </div>
    {/if}
  </div>

  <div class="transport">
    <div class="buttons">
      <button class="btn btn-ghost btn-sm icon-btn" onclick={() => jumpToEdit(-1)} disabled={!s.source} title="Previous cut (Up arrow)" aria-label="Previous cut">
        <Icon name="prevEdit" size={16} />
      </button>
      <button class="btn btn-ghost btn-sm icon-btn" onclick={() => step(-1)} disabled={!s.source} title="Back one frame (Left arrow)" aria-label="Back one frame">
        <Icon name="frameBack" size={16} />
      </button>
      <button class="play" onclick={toggle} disabled={!canPlay} aria-label={s.playing ? 'Pause' : 'Play'} title="Play or pause (Space)">
        <Icon name={s.playing ? 'pause' : 'play'} size={18} />
      </button>
      <button class="btn btn-ghost btn-sm icon-btn" onclick={() => step(1)} disabled={!s.source} title="Forward one frame (Right arrow)" aria-label="Forward one frame">
        <Icon name="frameForward" size={16} />
      </button>
      <button class="btn btn-ghost btn-sm icon-btn" onclick={() => jumpToEdit(1)} disabled={!s.source} title="Next cut (Down arrow)" aria-label="Next cut">
        <Icon name="nextEdit" size={16} />
      </button>
    </div>
    <span class="time num" title="Hours:minutes:seconds:frames">
      {timecode(s.playheadFrame, s.fps)}
      <span>/ {timecode(s.frames, s.fps)}</span>
    </span>
    {#if facts}<span class="facts num">{facts}</span>{/if}
  </div>
</div>

<style>
  .viewer {
    display: flex;
    flex-direction: column;
    gap: 10px;
    height: 100%;
    min-height: 0;
  }
  .stage {
    position: relative;
    flex: 1;
    min-height: 0;
    border-radius: var(--radius);
    background:
      radial-gradient(circle at 50% 40%, rgb(124 99 245 / 0.08), transparent 60%),
      var(--stage);
    border: 1px solid var(--line);
    overflow: hidden;
  }
  video {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: contain;
    display: block;
    cursor: pointer;
    visibility: hidden;
  }
  video.front {
    visibility: visible;
  }
  .overlay,
  .empty {
    position: absolute;
    inset: 0;
    display: grid;
    place-content: center;
    justify-items: center;
    gap: 10px;
    padding: 24px;
    text-align: center;
    color: #c9c6da;
  }
  .overlay {
    background: rgb(5 5 7 / 0.72);
  }
  .overlay p {
    max-width: 34ch;
    font-size: 14px;
  }
  .empty {
    margin: 18px;
    border: 1.5px dashed rgb(255 255 255 / 0.12);
    border-radius: 12px;
    gap: 8px;
  }
  .empty h2 {
    color: #f1effa;
    font-size: 19px;
    font-weight: 700;
    letter-spacing: -0.01em;
  }
  .empty p {
    color: #9d99b4;
    font-size: 14px;
  }
  .empty-icon {
    display: grid;
    place-items: center;
    width: 52px;
    height: 52px;
    margin-bottom: 6px;
    border-radius: 15px;
    background: rgb(156 135 255 / 0.16);
    color: #b5a6ff;
  }
  .empty .btn {
    margin-top: 10px;
    background: rgb(255 255 255 / 0.06);
    border-color: rgb(255 255 255 / 0.12);
    color: #f1effa;
  }
  .empty .btn:hover {
    background: rgb(255 255 255 / 0.1);
  }
  .spinner {
    width: 26px;
    height: 26px;
    border-radius: 50%;
    border: 3px solid rgb(255 255 255 / 0.15);
    border-top-color: var(--accent);
    animation: spin 0.8s linear infinite;
  }
  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }

  .transport {
    display: grid;
    grid-template-columns: 1fr auto 1fr;
    align-items: center;
    gap: 12px;
    flex: none;
  }
  .buttons {
    grid-column: 2;
    display: flex;
    align-items: center;
    gap: 4px;
  }
  .icon-btn {
    width: 32px;
    padding: 0;
  }
  .play {
    display: grid;
    place-items: center;
    flex: none;
    width: 42px;
    height: 42px;
    margin: 0 6px;
    border: 0;
    border-radius: 50%;
    background: linear-gradient(180deg, var(--accent), var(--accent-strong));
    color: var(--on-accent);
    cursor: pointer;
    box-shadow: 0 6px 16px rgb(124 99 245 / 0.3);
    transition: filter 0.12s;
  }
  .play:hover:not(:disabled) {
    filter: brightness(1.08);
  }
  .play:disabled {
    opacity: 0.4;
    cursor: default;
    box-shadow: none;
  }
  .time {
    grid-column: 1;
    grid-row: 1;
    font-size: 15px;
    font-weight: 700;
    letter-spacing: 0.01em;
  }
  .time span {
    color: var(--faint);
    font-weight: 500;
  }
  .facts {
    grid-column: 3;
    justify-self: end;
    font-size: 12.5px;
    color: var(--faint);
  }
</style>
