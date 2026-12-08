<script lang="ts">
  // Plays the edit: the clips in their order, black over gaps in the picture, silence over gaps
  // in the sound.
  //
  // Two video elements take turns. While one plays a stretch of the video, the other waits,
  // already on the first frame of the next stretch, so a cut plays without a pause to seek. Clips
  // that follow on in the video play as one stretch, so a split alone never jumps.
  //
  // Sound in step with the picture (the usual case) plays from the video element itself, so it
  // can't drift. Sound that isn't (unlinked and moved, or under a gap in the picture) plays from
  // two audio elements that take turns the same way, kept in step with the picture's clock.
  import { untrack } from 'svelte';
  import { clamp, timecode } from '$lib/core/format';
  import { mediaUrl } from '$lib/core/media';
  import Icon from '$lib/ui/Icon.svelte';
  import { inStep, looseSound, runIndexAt, runs as toRuns, type Run } from './timeline';
  import type { EditVideoState } from './state.svelte';

  let { s, onpick }: { s: EditVideoState; onpick: () => void } = $props();

  /** A list of runs played by two media elements taking turns. */
  class Lane {
    els = $state<HTMLMediaElement[]>([]);
    /** Which element is in front (on screen, for the picture). */
    front = $state(0);
    /** The run playing now, and the one the other element waits at; -1 for none. */
    cur = -1;
    parked = -1;

    readonly #list: () => Run[];

    constructor(list: () => Run[]) {
      this.#list = list;
    }

    get runs() {
      return this.#list();
    }
    get el() {
      return this.els[this.front];
    }

    /** Timeline seconds, from where the playing element is. */
    time(fps: number) {
      const r = this.runs[this.cur];
      return (r.at + this.el.currentTime * fps - r.start) / fps;
    }

    /** True once the playing run has reached its end (a quarter of a frame early, so no frame after it shows). */
    ended(fps: number) {
      const r = this.runs[this.cur];
      return this.el.currentTime >= (r.end - 0.25) / fps || this.el.ended;
    }

    /** Plays run `i` from timeline frame `f` on the front element; the other waits at the next run. */
    start(i: number, f: number, fps: number): Promise<void> {
      const r = this.runs[i];
      const el = this.el;
      const frame = r.start + (f - r.at);
      // Seek only when the frame on screen is not that frame already: a seek costs a moment.
      if (Math.floor(el.currentTime * fps + 0.001) !== frame || el.seeking) el.currentTime = frame / fps + 0.001;
      this.cur = i;
      this.park(i + 1, fps);
      return el.play();
    }

    /** Puts the hidden element on the first frame of run `i`, ready to take over. */
    park(i: number, fps: number) {
      const back = this.els[1 - this.front];
      this.parked = -1;
      if (!back || i < 0 || i >= this.runs.length) return;
      back.currentTime = this.runs[i].start / fps + 0.001;
      this.parked = i;
    }

    /** The hidden element takes over with run `i`; the other one goes to wait at the run after. */
    handOver(i: number, fps: number, onfail: () => void) {
      const leaving = this.el;
      const arriving = this.els[1 - this.front];
      if (this.parked !== i) arriving.currentTime = this.runs[i].start / fps + 0.001;
      leaving.pause();
      this.front = 1 - this.front;
      this.cur = i;
      arriving.play().catch(onfail);
      this.park(i + 1, fps);
    }

    /** The playing run is over: hand over to the next if it follows straight on, otherwise go quiet. */
    finish(fps: number, onfail: () => void) {
      const r = this.runs[this.cur];
      const next = this.cur + 1;
      if (next < this.runs.length && this.runs[next].at === r.at + (r.end - r.start)) return this.handOver(next, fps, onfail);
      this.el.pause();
      this.cur = -1;
    }

    /** Starts the waiting run once the clock reaches it. */
    wake(t: number, fps: number, onfail: () => void) {
      if (this.cur < 0 && this.parked >= 0 && t * fps >= this.runs[this.parked].at - 0.25) this.handOver(this.parked, fps, onfail);
    }

    stop() {
      this.cur = -1;
      for (const el of this.els) el?.pause();
    }
  }

  const pictureRuns = $derived(toRuns(s.clips, 'video'));
  const soundRuns = $derived(looseSound(s.clips));
  const steps = $derived(inStep(s.clips));
  const picture = new Lane(() => pictureRuns);
  const sound = new Lane(() => soundRuns);

  /** False over a gap in the picture: the screen is black. */
  let showing = $state(true);
  let broken = $state(false);
  let raf = 0;
  /** The clock while neither lane plays (over a gap in both): timeline seconds at a moment. */
  let clockAt = 0;
  let clockNow = 0;
  /** A seek asked for while the video was still busy with the last one. */
  let pendingSeek: number | null = null;

  const url = $derived(s.source ? mediaUrl(s.source.path) : '');
  const canPlay = $derived(!!s.source && !broken && s.clips.length > 0);

  // A new video: stop and start over on the first elements.
  $effect(() => {
    url;
    untrack(() => {
      halt();
      picture.front = sound.front = 0;
      picture.parked = sound.parked = -1;
      broken = false;
    });
  });

  // Stopped: show the frame under the playhead (or the edge being trimmed), or black over a gap.
  // Reading the playhead here also re-runs this every frame while playing, which returns at once.
  $effect(() => {
    const frame = s.shownFrame;
    if (s.playing) return;
    untrack(() => {
      showing = frame !== null;
      if (frame !== null) show(frame);
    });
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
    const v = picture.el;
    if (!v) return;
    // The middle of the frame, so rounding can't land on its neighbour.
    const t = (frame + 0.5) / s.fps;
    if (v.seeking) pendingSeek = t;
    else if (Math.abs(v.currentTime - t) > 1e-4) v.currentTime = t;
  }

  function onseeked(e: Event) {
    const v = e.currentTarget as HTMLVideoElement;
    if (v !== picture.el || pendingSeek === null || s.playing) return;
    const t = pendingSeek;
    pendingSeek = null;
    v.currentTime = t;
  }

  export async function play() {
    if (!canPlay || s.playing) return;
    const fps = s.fps;
    let f = s.playheadFrame;
    if (f >= s.frames - 1) f = 0;
    s.playhead = f / fps;
    s.playing = true;
    clockAt = f / fps;
    clockNow = performance.now();
    pendingSeek = null;
    const starting: Promise<void>[] = [];
    for (const lane of [picture, sound]) {
      const i = runIndexAt(lane.runs, f);
      if (i >= 0 && lane.el) {
        starting.push(lane.start(i, f, fps));
      } else {
        lane.cur = -1;
        lane.park(lane.runs.findIndex((r) => r.at > f), fps);
      }
    }
    showing = picture.cur >= 0;
    mute(f / fps);
    try {
      await Promise.all(starting);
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
    picture.stop();
    sound.stop();
    for (const el of sound.els) if (el) el.playbackRate = 1;
  }

  function restart() {
    halt();
    play();
  }

  /** The video on screen has the sound only where its sound is in step with the edit's. */
  function mute(t: number) {
    const f = t * s.fps;
    const own = picture.cur >= 0 && steps.some(([a, b]) => f >= a && f < b);
    picture.els.forEach((el, i) => {
      const muted = !(own && i === picture.front);
      if (el && el.muted !== muted) el.muted = muted;
    });
  }

  function loop() {
    cancelAnimationFrame(raf);
    const fail = () => halt();
    const tick = (now: number) => {
      if (!s.playing) return;
      const fps = s.fps;
      // The clock: the picture while it plays, else the sound, else the time passed.
      let t =
        picture.cur >= 0 ? picture.time(fps) : sound.cur >= 0 ? sound.time(fps) : clockAt + (now - clockNow) / 1000;
      // Never backwards, as when the clock passes from the picture to sound that started a moment late.
      t = Math.max(t, clockAt);

      if (picture.cur >= 0 && picture.ended(fps)) {
        const r = picture.runs[picture.cur];
        t = Math.max(t, (r.at + r.end - r.start) / fps);
        picture.finish(fps, fail);
      }
      picture.wake(t, fps, fail);

      if (sound.cur >= 0 && sound.ended(fps)) sound.finish(fps, fail);
      sound.wake(t, fps, fail);
      if (sound.cur >= 0 && picture.cur >= 0) keepInStep(t, fps);

      showing = picture.cur >= 0;
      mute(t);
      clockAt = t;
      clockNow = now;

      // Nothing playing and nothing waiting: the end.
      if (picture.cur < 0 && sound.cur < 0 && picture.parked < 0 && sound.parked < 0) {
        halt();
        s.playhead = s.duration;
        return;
      }
      s.playhead = Math.min(t, s.duration);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
  }

  /**
   * Sound playing on its own follows the picture's clock. It starts a moment late (an audio
   * element takes a little while to get going), so it plays a little faster or slower until it
   * has caught up, or jumps if it's far off.
   */
  function keepInStep(t: number, fps: number) {
    const el = sound.el;
    const r = sound.runs[sound.cur];
    const drift = el.currentTime - (r.start + (t * fps - r.at)) / fps;
    if (Math.abs(drift) > 0.25) {
      el.currentTime = el.currentTime - drift;
      return;
    }
    const off = Math.abs(drift);
    const rate = off < 0.01 ? 1 : off > 0.06 ? 1 - Math.sign(drift) * 0.1 : off > 0.025 ? 1 - Math.sign(drift) * 0.04 : el.playbackRate;
    if (el.playbackRate !== rate) el.playbackRate = rate;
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
          bind:this={picture.els[i]}
          class:front={i === picture.front && showing}
          src={url}
          playsinline
          preload="auto"
          {onseeked}
          onerror={() => (broken = true)}
          onclick={toggle}
        ></video>
      {/each}
      {#if s.source?.hasAudio}
        {#each [0, 1] as i (i)}
          <audio bind:this={sound.els[i]} src={url} preload="auto"></audio>
        {/each}
      {/if}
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
