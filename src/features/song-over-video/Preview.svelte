<script lang="ts">
  // Plays the video (or shows the image) with the chosen part of the song, so you hear what
  // the export will sound like. For a video, the video is the clock and the song follows it;
  // for an image, the song is the clock.
  import { untrack } from 'svelte';
  import { mediaUrl } from '$lib/core/media';
  import { clamp, clock } from '$lib/core/format';
  import Icon from '$lib/ui/Icon.svelte';
  import type { SongOverVideoState } from './state.svelte';

  let { s, onPickVisual, onPickSong }: { s: SongOverVideoState; onPickVisual: () => void; onPickSong: () => void } =
    $props();

  let video = $state<HTMLVideoElement>();
  let audio = $state<HTMLAudioElement>();
  let videoBroken = $state(false);
  let raf = 0;

  const visualUrl = $derived(s.visual ? mediaUrl(s.visual.path) : '');
  const songUrl = $derived(s.song ? mediaUrl(s.song.path) : '');
  const canPlay = $derived(s.isImage ? s.ready : !!s.visual && !videoBroken);
  const seekFill = $derived(`${s.outputLength ? (s.position / s.outputLength) * 100 : 0}%`);

  // New files: stop and rewind.
  $effect(() => {
    visualUrl;
    untrack(() => {
      stop();
      videoBroken = false;
    });
  });
  $effect(() => {
    songUrl;
    untrack(stop);
  });

  // Volumes follow the sliders.
  $effect(() => {
    if (audio) audio.volume = Math.min(1, s.songVolume / 100);
    if (video) {
      video.muted = !(s.keepOriginal && s.canKeepOriginal);
      video.volume = Math.min(1, s.originalVolume / 100);
    }
  });

  // Moving the song part while playing: the song jumps to match.
  $effect(() => {
    s.start;
    s.partLength;
    untrack(() => {
      if (s.playing) syncSong(true);
    });
  });

  function currentPosition() {
    if (s.isImage) return s.playing && audio ? Math.max(0, audio.currentTime - s.start) : s.position;
    return video?.currentTime ?? 0;
  }

  function syncSong(force: boolean) {
    if (!audio || !s.wave) return;
    if (s.isImage) {
      if (force) audio.currentTime = s.start + s.position;
      return;
    }
    if (!video) return;
    const target = s.start + video.currentTime;
    if (target >= s.songDuration - 0.05) {
      if (!audio.paused) audio.pause();
      return;
    }
    if (force || Math.abs(audio.currentTime - target) > 0.12) audio.currentTime = target;
    if (s.playing && audio.paused) audio.play().catch(() => {});
  }

  export async function play() {
    const length = s.outputLength;
    if (!length || !canPlay) return;
    if (s.isImage) {
      if (!audio) return;
      if (s.position >= length - 0.05) s.position = 0;
      audio.currentTime = s.start + s.position;
      s.playing = true;
      try {
        await audio.play();
      } catch {
        s.playing = false;
        return;
      }
    } else {
      if (!video) return;
      if (video.ended || video.currentTime >= length - 0.05) video.currentTime = 0;
      s.playing = true;
      try {
        await video.play();
      } catch {
        s.playing = false;
        return;
      }
      syncSong(true);
    }
    tick();
  }

  export function stop() {
    if (s.isImage && s.playing && audio) s.position = clamp(audio.currentTime - s.start, 0, s.outputLength);
    s.playing = false;
    cancelAnimationFrame(raf);
    video?.pause();
    audio?.pause();
  }

  export function toggle() {
    if (s.playing) stop();
    else play();
  }

  function tick() {
    cancelAnimationFrame(raf);
    const step = () => {
      if (!s.playing) return;
      const p = currentPosition();
      if (s.isImage && (p >= s.outputLength || audio?.ended)) {
        stop();
        s.position = s.outputLength;
        return;
      }
      s.position = p;
      syncSong(false);
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
  }

  function seek(p: number) {
    p = clamp(p, 0, s.outputLength);
    s.position = p;
    if (s.isImage) {
      if (s.playing && audio) audio.currentTime = s.start + p;
    } else if (video) {
      video.currentTime = p;
      if (s.playing) syncSong(true);
    }
  }

  function toStart() {
    seek(0);
  }

  const facts = $derived.by(() => {
    const v = s.visual;
    if (!v) return '';
    const size = v.width && v.height ? `${v.width}×${v.height}` : '';
    const fps = !s.isImage && v.fps ? `${Math.round(v.fps * 100) / 100} fps` : '';
    return [size, fps].filter(Boolean).join(' · ');
  });
</script>

<div class="preview">
  <div class="stage">
    {#if s.visual && !s.isImage}
      <!-- svelte-ignore a11y_media_has_caption -->
      <video
        bind:this={video}
        src={visualUrl}
        playsinline
        preload="auto"
        onended={stop}
        onerror={() => (videoBroken = true)}
        onclick={toggle}
      ></video>
      {#if videoBroken}
        <div class="overlay">
          <Icon name="info" size={22} />
          <p>This video can't be previewed here, but it can still be exported.</p>
        </div>
      {/if}
    {:else if s.visual}
      <img src={visualUrl} alt="Your background" />
    {/if}

    {#if s.loadingVisual}
      <div class="overlay">
        <span class="spinner"></span>
        <p>Reading {s.loadingVisual}…</p>
      </div>
    {:else if !s.visual}
      <div class="empty">
        <div class="empty-icons">
          <span><Icon name="video" size={22} /></span>
          <span class="plus">+</span>
          <span><Icon name="music" size={22} /></span>
        </div>
        <h2>Drop a video or image and a song</h2>
        <p>Drop both files anywhere in this window, or choose them.</p>
        <div class="empty-actions">
          <button class="btn" onclick={onPickVisual}><Icon name="video" size={16} /> Video or image</button>
          <button class="btn" onclick={onPickSong}><Icon name="music" size={16} /> Song</button>
        </div>
      </div>
    {/if}
  </div>

  <div class="transport">
    <button class="play" onclick={toggle} disabled={!canPlay} aria-label={s.playing ? 'Pause' : 'Play'} title="Play or pause (Space)">
      <Icon name={s.playing ? 'pause' : 'play'} size={18} />
    </button>
    <button class="btn btn-ghost btn-sm to-start" onclick={toStart} disabled={!canPlay} aria-label="Back to the start">
      <Icon name="toStart" size={15} />
    </button>
    <span class="time num">{clock(s.position)} <span>/ {clock(s.outputLength)}</span></span>
    <input
      type="range"
      aria-label="Position"
      min="0"
      max={s.outputLength || 1}
      step="0.01"
      value={s.position}
      disabled={!canPlay}
      style:--fill={seekFill}
      oninput={(e) => seek(Number(e.currentTarget.value))}
    />
    {#if facts}<span class="facts num">{facts}</span>{/if}
  </div>

  <audio bind:this={audio} src={songUrl || undefined} preload="auto"></audio>
</div>

<style>
  .preview {
    display: flex;
    flex-direction: column;
    gap: 12px;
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
  video,
  img {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: contain;
    display: block;
  }
  video {
    cursor: pointer;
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
    max-width: 32ch;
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
  .empty-icons {
    display: flex;
    align-items: center;
    gap: 10px;
    margin-bottom: 6px;
  }
  .empty-icons span:not(.plus) {
    display: grid;
    place-items: center;
    width: 48px;
    height: 48px;
    border-radius: 14px;
    background: rgb(156 135 255 / 0.16);
    color: #b5a6ff;
  }
  .plus {
    color: #77738e;
    font-size: 20px;
    font-weight: 600;
  }
  .empty-actions {
    display: flex;
    gap: 8px;
    margin-top: 10px;
  }
  .empty-actions .btn {
    background: rgb(255 255 255 / 0.06);
    border-color: rgb(255 255 255 / 0.12);
    color: #f1effa;
  }
  .empty-actions .btn:hover {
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
    display: flex;
    align-items: center;
    gap: 10px;
    flex: none;
  }
  .play {
    display: grid;
    place-items: center;
    flex: none;
    width: 42px;
    height: 42px;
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
  .to-start {
    width: 30px;
    padding: 0;
  }
  .time {
    flex: none;
    min-width: 92px;
    font-size: 13.5px;
    font-weight: 600;
  }
  .time span {
    color: var(--faint);
    font-weight: 500;
  }
  .transport input {
    flex: 1;
  }
  .facts {
    flex: none;
    font-size: 12.5px;
    color: var(--faint);
  }
</style>
