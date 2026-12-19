<script lang="ts">
  // Plays the edit as it will be exported: every video track is a layer, V1 at the bottom and each
  // one above drawn over it, with each clip placed in the frame as its look says (moved, scaled,
  // faded); every sound track is heard at once.
  //
  // Each video track has two video elements that take turns. While one plays a stretch, the
  // other waits, already loaded and on the first frame of the next stretch (of the same file or
  // another), so a cut plays without a pause. Clips that follow on in a file play as one stretch,
  // so a split alone never jumps. Still pictures show in an image element.
  //
  // Sound that is a picture's own, in step with it (the usual case), plays from that video
  // element itself, so it can't drift. Other sound (moved away from its picture, a song, or under a hidden
  // track) plays from two audio elements per sound track that take turns the same way. The
  // lowest playing layer is the clock; everything else is kept in step with it.
  //
  // With a picture clip selected, a box with corner handles shows where it is: drag it to move
  // the picture, drag a corner to make it bigger or smaller.
  //
  // Text clips show as pictures drawn by textArt.ts (the same the export lays in), faded in and
  // out at their ends. Double-click a selected text to type on it; Esc or clicking away finishes.
  //
  // The button at the bottom right shows the stage full screen (the window goes full screen
  // with it); there the pointer and the button hide while the mouse is still during playback.
  import { untrack } from 'svelte';
  import { clamp, timecode } from '$lib/core/format';
  import Icon from '$lib/ui/Icon.svelte';
  import { textAt } from './graphic';
  import { graphicUrl } from './graphicDraw';
  import type { TextStyle } from './text';
  import { familyOf, pixelsOf, textPicture, type TextPicture } from './textArt';
  import * as tl from './timeline';
  import type { Clip, Look, Run, Track } from './timeline';
  import type { EditVideoState } from './state.svelte';

  let { s, onpick }: { s: EditVideoState; onpick: () => void } = $props();

  /** A list of runs played by two media elements taking turns. */
  class Lane {
    els = $state<HTMLMediaElement[]>([]);
    /** Which element is in front (on screen, for pictures). */
    front = $state(0);
    /** The run playing now, and the one the other element waits at; -1 for none. */
    cur = -1;
    parked = -1;
    /** The file each element has loaded. */
    loaded = [-1, -1];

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

    /** Playing, and its time can be trusted as a clock. */
    get ready() {
      const el = this.el;
      return this.cur >= 0 && !!el && !el.paused && !el.seeking && el.readyState >= 2;
    }

    /** Loads file `source` into element `i`, unless it has it already. */
    load(i: number, source: number) {
      const el = this.els[i];
      if (!el || this.loaded[i] === source) return;
      const m = s.mediaOf(source);
      // A missing file plays as black and silence.
      if (!m || m.missing) return;
      this.loaded[i] = source;
      el.src = m.url;
    }

    /** Timeline seconds, from where the playing element is. */
    time(fps: number) {
      const r = this.runs[this.cur];
      return (r.at + this.el.currentTime * fps - r.start) / fps;
    }

    /** True once the playing run has reached its end (a quarter of a frame early, so no frame after it shows). */
    ended(fps: number) {
      const r = this.runs[this.cur];
      return !r || this.el.currentTime >= (r.end - 0.25) / fps || this.el.ended;
    }

    /** Gets run `i` ready on the front element at timeline frame `f`; the other waits at the next run. */
    cue(i: number, f: number, fps: number) {
      const r = this.runs[i];
      this.load(this.front, r.source);
      const el = this.el;
      const frame = r.start + (f - r.at);
      // Seek only when the frame on screen is not that frame already: a seek costs a moment.
      if (Math.floor(el.currentTime * fps + 0.001) !== frame || el.seeking) el.currentTime = frame / fps + 0.001;
      this.cur = i;
      this.park(i + 1, fps);
    }

    /** Resolves once the front element can play on from where it is, or after `ms` regardless. */
    whenReady(ms: number): Promise<void> {
      const el = this.el;
      const can = () => !el.seeking && el.readyState >= 3;
      if (can()) return Promise.resolve();
      return new Promise((done) => {
        const events = ['canplay', 'seeked', 'error'];
        const check = () => (can() || el.error) && finish();
        const finish = () => {
          clearTimeout(timer);
          for (const name of events) el.removeEventListener(name, check);
          done();
        };
        const timer = setTimeout(finish, ms);
        for (const name of events) el.addEventListener(name, check);
      });
    }

    /** Puts the hidden element on the first frame of run `i` (loading its file), ready to take over. */
    park(i: number, fps: number) {
      const back = 1 - this.front;
      this.parked = -1;
      if (!this.els[back] || i < 0 || i >= this.runs.length) return;
      this.load(back, this.runs[i].source);
      this.els[back].currentTime = this.runs[i].start / fps + 0.001;
      this.parked = i;
    }

    /** The hidden element takes over with run `i`; the other one goes to wait at the run after. */
    handOver(i: number, fps: number, onfail: (e: unknown) => void) {
      const leaving = this.el;
      const back = 1 - this.front;
      const arriving = this.els[back];
      if (this.parked !== i) {
        this.load(back, this.runs[i].source);
        arriving.currentTime = this.runs[i].start / fps + 0.001;
      }
      leaving.pause();
      this.front = back;
      this.cur = i;
      arriving.play().catch(onfail);
      this.park(i + 1, fps);
    }

    /** The playing run is over: hand over to the next if it follows straight on, otherwise go quiet. */
    finish(fps: number, onfail: (e: unknown) => void) {
      const r = this.runs[this.cur];
      const next = this.cur + 1;
      if (r && next < this.runs.length && this.runs[next].at === r.at + (r.end - r.start)) return this.handOver(next, fps, onfail);
      this.el?.pause();
      this.cur = -1;
    }

    /** Starts the waiting run once the clock reaches it. */
    wake(t: number, fps: number, onfail: (e: unknown) => void) {
      if (this.cur < 0 && this.parked >= 0 && t * fps >= this.runs[this.parked].at - 0.25) this.handOver(this.parked, fps, onfail);
    }

    stop() {
      this.cur = -1;
      for (const el of this.els) {
        if (!el) continue;
        el.pause();
        el.playbackRate = 1;
      }
    }
  }

  /** A video track on screen. */
  class Layer {
    readonly track: Track;
    readonly lane: Lane;
    /** What shows: a video element, a still picture, text, or nothing (what's below shows through). */
    mode = $state<'none' | 'video' | 'still' | 'text'>('none');
    look = $state.raw<Look>(tl.PLAIN);
    still = $state('');
    /** The text showing, drawn. */
    text = $state.raw<TextPicture | null>(null);
    /** How far faded in, 0–1, where its clip fades in or out. */
    fade = $state(1);

    constructor(track: Track) {
      this.track = track;
      this.lane = new Lane(() => pictureRuns.get(track) ?? []);
    }
  }

  /** The clips that play: a missing file's are black and silent. */
  const playable = $derived(s.missing.length ? s.clips.filter((c) => !s.mediaOf(c.source)?.missing) : s.clips);
  const carried = $derived(tl.carries(playable, s.shownTracks, s.heardTracks));
  const pictureRuns = $derived(
    new Map(s.videoTracks.map((t) => [t, s.isOff(t) ? [] : tl.runs(playable, t, (c) => s.mediaOf(c.source)?.info.kind === 'video')])),
  );
  const soundRuns = $derived(new Map(s.audioTracks.map((t) => [t, s.isOff(t) ? [] : tl.looseSound(playable, t, carried)])));

  // One layer per video track and one lane per sound track, kept as tracks come and go.
  const layerCache = new Map<Track, Layer>();
  const soundCache = new Map<Track, Lane>();
  const layers = $derived(s.videoTracks.map((t) => cached(layerCache, t, () => new Layer(t))));
  const sounds = $derived(s.audioTracks.map((t) => cached(soundCache, t, () => new Lane(() => soundRuns.get(t) ?? []))));
  /** Every lane, the clock's first choice first: the bottom picture. */
  const lanes = $derived([...layers.map((l) => l.lane), ...sounds]);

  function cached<T>(cache: Map<Track, T>, track: Track, make: () => T): T {
    let item = cache.get(track);
    if (!item) cache.set(track, (item = make()));
    return item;
  }

  let stageW = $state(0);
  let stageH = $state(0);
  /** The frame, as big as fits the stage. */
  const box = $derived.by(() => {
    const { width, height } = s.format;
    const w = Math.max(0, Math.min(stageW, (stageH * width) / height));
    return { w, h: (w * height) / width };
  });

  let raf = 0;
  /** The clock while nothing plays (over gaps and stills): timeline seconds at a moment. */
  let clockAt = 0;
  let clockNow = 0;
  /** Counts presses of play, so a start that was stopped while loading doesn't carry on. */
  let starts = 0;
  /** Seeks asked for while an element was still busy with the last one. */
  const pendingSeeks = new Map<HTMLMediaElement, number>();
  /** Files that can't be played here. */
  let broken = $state.raw<number[]>([]);

  const canPlay = $derived(s.clips.length > 0);

  // Stopped: show every layer at the playhead (or the edge being trimmed).
  // Reading the playhead here also re-runs this every frame while playing, which returns at once.
  $effect(() => {
    const f = s.playheadFrame;
    s.clips;
    s.peek;
    s.tracks;
    s.media;
    s.fontsReady;
    layers;
    sounds;
    if (s.playing) return;
    untrack(() => showFrame(f));
  });

  // The edit changed while playing: carry on from the playhead. Only changes to what plays when;
  // a new look or loudness is picked up as it plays.
  const plays = $derived(JSON.stringify([[...pictureRuns], [...soundRuns], carried]));
  $effect(() => {
    plays;
    untrack(() => {
      if (s.playing) restart();
    });
  });

  /** Shows every layer at timeline frame `f`, while stopped. */
  function showFrame(f: number) {
    const fps = s.fps;
    const peeked = s.peek ? s.clips.find((c) => c.id === s.peek!.clip) : undefined;
    for (const layer of layers) {
      const peek = peeked?.track === layer.track ? peeked : null;
      const clip = peek ?? (s.isOff(layer.track) ? null : tl.clipAt(s.clips, layer.track, f));
      if (clip?.text) {
        showText(layer, clip, clip.text, peek ? clip.at + (s.peek!.frame - clip.start) : f);
        continue;
      }
      const m = clip ? s.mediaOf(clip.source) : undefined;
      if (!clip || !m || m.missing) {
        layer.mode = 'none';
        continue;
      }
      layer.look = tl.lookOf(clip);
      layer.fade = peek ? 1 : fadeAt(clip, f);
      if (m.info.kind === 'image') {
        layer.still = stillOf(clip, m.url, peek ? s.peek!.frame : clip.start + (f - clip.at));
        layer.mode = 'still';
        continue;
      }
      const lane = layer.lane;
      lane.load(lane.front, clip.source);
      const frame = peek ? s.peek!.frame : clip.start + (f - clip.at);
      // The middle of the frame, so rounding can't land on its neighbour.
      if (lane.el) seekTo(lane.el, (frame + 0.5) / fps);
      layer.mode = 'video';
    }
    // Have each sound track's file loaded before play is pressed, so it starts with the rest.
    for (const lane of sounds) {
      const i = tl.runIndexAt(lane.runs, f);
      const r = lane.runs[i >= 0 ? i : lane.runs.findIndex((x) => x.at > f)];
      if (r) lane.load(lane.front, r.source);
    }
  }

  /** Shows text clip `clip` on `layer` at timeline frame `f`, faded as it is there. */
  function showText(layer: Layer, clip: Clip, text: TextStyle, f: number) {
    const { width, height } = s.format;
    layer.text = textPicture(text, width, height);
    layer.look = tl.lookOf(clip);
    layer.fade = fadeAt(clip, f);
    layer.mode = 'text';
  }

  function seekTo(el: HTMLMediaElement, t: number) {
    if (el.seeking) pendingSeeks.set(el, t);
    else if (Math.abs(el.currentTime - t) > 1e-4) el.currentTime = t;
  }

  function onseeked(e: Event) {
    const el = e.currentTarget as HTMLMediaElement;
    const t = pendingSeeks.get(el);
    if (t === undefined) return;
    pendingSeeks.delete(el);
    if (!s.playing) el.currentTime = t;
  }

  /** An element couldn't load or play its file. */
  function onerror(lane: Lane, i: number) {
    const source = lane.loaded[i];
    if (source < 0 || broken.includes(source)) return;
    broken = [...broken, source];
    const name = s.mediaOf(source)?.info.name ?? 'A file';
    s.tell(`${name} can't be played here, but it will still be in the export.`, 'info');
  }

  export async function play() {
    if (!canPlay || s.playing) return;
    const fps = s.fps;
    let f = s.playheadFrame;
    if (f >= s.frames - 1) f = 0;
    s.playhead = f / fps;
    s.playing = true;
    const go = ++starts;
    pendingSeeks.clear();
    const cued: Lane[] = [];
    for (const lane of lanes) {
      const i = tl.runIndexAt(lane.runs, f);
      if (i >= 0 && lane.el && !broken.includes(lane.runs[i].source)) {
        lane.cue(i, f, fps);
        cued.push(lane);
      } else {
        lane.cur = -1;
        lane.park(lane.runs.findIndex((r) => r.at > f), fps);
      }
    }
    update(f);
    // Everything starts once each has its first moment loaded, or a slow one would begin behind
    // the rest. Pictures go first: a video takes a moment to get moving after play, and a song
    // started with it would run ahead.
    await Promise.all(cued.map((lane) => lane.whenReady(600)));
    if (!s.playing || go !== starts) return;
    const start = (lane: Lane) => lane.el.play().catch((e) => failed(lane, e));
    const pictures = cued.filter((lane) => !sounds.includes(lane));
    const loose = cued.filter((lane) => sounds.includes(lane));
    await Promise.all(pictures.map(start));
    if (pictures.length && loose.length) await moving(pictures[0].el, 400);
    if (!s.playing || go !== starts) return;
    clockAt = f / fps;
    clockNow = performance.now();
    await Promise.all(loose.map(start));
    if (s.playing && go === starts) loop();
  }

  /** Resolves once `el`'s time moves on from where it is now, or after `ms` regardless. */
  function moving(el: HTMLMediaElement, ms: number): Promise<void> {
    const from = el.currentTime;
    const until = performance.now() + ms;
    return new Promise((done) => {
      const check = () => (el.currentTime !== from || el.paused || performance.now() > until ? done() : requestAnimationFrame(check));
      check();
    });
  }

  /** A lane's element wouldn't play: it goes quiet; the rest plays on. */
  function failed(lane: Lane, e: unknown) {
    // A pause before playing got going (a cut, or stopping) isn't a failure.
    if (e instanceof DOMException && e.name === 'AbortError') return;
    lane.cur = -1;
    onerror(lane, lane.front);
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
    for (const lane of lanes) lane.stop();
  }

  function restart() {
    halt();
    play();
  }

  /**
   * While playing: what each layer shows at timeline frame `f`, where, and whether its video
   * plays its sound; and how loud each sound track is.
   */
  function update(f: number) {
    const frame = Math.floor(f + 0.001);
    for (const layer of layers) {
      const lane = layer.lane;
      const clip = s.isOff(layer.track) ? null : tl.clipAt(s.clips, layer.track, frame);
      const m = clip ? s.mediaOf(clip.source) : undefined;
      if (clip?.text) {
        // Between frames too, so a fade is smooth.
        showText(layer, clip, clip.text, f);
      } else if (clip && m?.missing) {
        layer.mode = 'none';
      } else if (clip && m?.info.kind === 'image') {
        const still = stillOf(clip, m.url, clip.start + (frame - clip.at));
        if (layer.still !== still) layer.still = still;
        layer.mode = 'still';
        layer.fade = 1;
      } else {
        layer.mode = clip && lane.cur >= 0 ? 'video' : 'none';
        layer.fade = 1;
      }
      if (clip) {
        layer.look = tl.lookOf(clip);
        layer.fade = fadeAt(clip, f);
      }

      const carry = carried.find((c) => c.video === layer.track && c.from <= frame && frame < c.to);
      const sound = carry && layer.mode === 'video' ? tl.clipAt(s.clips, carry.audio, frame) : null;
      lane.els.forEach((el, i) => {
        if (!el) return;
        const muted = !(sound && i === lane.front);
        if (el.muted !== muted) el.muted = muted;
        if (sound && i === lane.front) setVolume(el, tl.volumeOf(sound));
      });
    }
    sounds.forEach((lane, k) => {
      const clip = tl.clipAt(s.clips, s.audioTracks[k], frame);
      if (clip && lane.el) setVolume(lane.el, tl.volumeOf(clip));
    });
  }

  function setVolume(el: HTMLMediaElement, v: number) {
    const volume = clamp(v, 0, 1);
    if (Math.abs(el.volume - volume) > 0.001) el.volume = volume;
  }

  function loop() {
    cancelAnimationFrame(raf);
    const tick = (now: number) => {
      if (!s.playing) return;
      const fps = s.fps;
      // The clock: the lowest layer playing, else any sound playing, else the time passed.
      const clock = lanes.find((l) => l.ready);
      let t = clock ? clock.time(fps) : clockAt + (now - clockNow) / 1000;
      // Never backwards, as when the clock passes to a lane that started a moment late.
      t = Math.max(t, clockAt);

      for (const lane of lanes) {
        const fail = (e: unknown) => failed(lane, e);
        if (lane.cur >= 0 && lane.ended(fps)) {
          const r = lane.runs[lane.cur];
          if (lane === clock && r) t = Math.max(t, (r.at + r.end - r.start) / fps);
          lane.finish(fps, fail);
        }
        lane.wake(t, fps, fail);
        if (lane !== clock && lane.cur >= 0) keepInStep(lane, t, fps);
      }

      update(t * fps);
      clockAt = t;
      clockNow = now;
      if (t * fps >= s.frames - 0.25) {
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
   * A lane that isn't the clock follows it. It starts a moment late (an element takes a little
   * while to get going), so it plays a little faster or slower until it has caught up, or jumps
   * if it's far off.
   */
  function keepInStep(lane: Lane, t: number, fps: number) {
    const el = lane.el;
    const r = lane.runs[lane.cur];
    if (!el || !r || el.seeking || el.readyState < 2) return;
    const drift = el.currentTime - (r.start + (t * fps - r.at)) / fps;
    if (Math.abs(drift) > 0.25) {
      el.currentTime = el.currentTime - drift;
      return;
    }
    const off = Math.abs(drift);
    const rate = off < 0.01 ? 1 : off > 0.06 ? 1 - Math.sign(drift) * 0.1 : off > 0.025 ? 1 - Math.sign(drift) * 0.04 : el.playbackRate;
    if (el.playbackRate !== rate) el.playbackRate = rate;
  }

  /** What a still clip shows at its source frame `frame`: its picture, or its graphic then (a timer counts). */
  function stillOf(clip: Clip, url: string, frame: number): string {
    return clip.graphic ? graphicUrl(clip.graphic, textAt(clip.graphic, Math.max(0, frame), s.fps)) : url;
  }

  /** How far clip `clip` is faded in at timeline frame `f`. */
  function fadeAt(clip: Clip, f: number): number {
    return tl.fadeOf(clip, f, s.fps);
  }

  function placed(look: Look) {
    return `translate(${look.x * 100}%, ${look.y * 100}%) scale(${look.scale})`;
  }

  // Moving and sizing the selected picture

  /** The selected picture under the playhead, and where it is in the frame box (pixels). */
  const handle = $derived.by(() => {
    if (s.playing || full || !box.w) return null;
    const f = s.playheadFrame;
    const clip = s.selectedPictures.findLast((c) => !s.isOff(c.track) && c.at <= f && f < tl.clipEnd(c));
    if (!clip || (!s.mediaOf(clip.source) && !clip.text)) return null;
    const look = tl.lookOf(clip);
    const { width } = s.format;
    // A text drawn before its font had loaded is measured again once it has.
    s.fontsReady;
    const [sw, sh] = s.shownSize(clip);
    const fit = look.scale * (box.w / width);
    const [w, h] = [sw * fit, sh * fit];
    const cx = box.w / 2 + look.x * box.w;
    const cy = box.h / 2 + look.y * box.h;
    return { id: clip.id, track: clip.track, text: clip.text ?? null, look, left: cx - w / 2, top: cy - h / 2, w, h };
  });

  // Typing on a text in the viewer

  /** The text clip being typed on, and the words as it was before. */
  let editing = $state.raw<{ id: number; track: Track } | null>(null);

  /** Double-clicking the selected text starts typing on it. */
  function ondblclick(e: MouseEvent) {
    e.stopPropagation();
    const h = handle;
    if (!h?.text || s.isLocked(h.track)) return;
    editing = { id: h.id, track: h.track };
  }

  /** Puts the caret at the end of the words, all selected, ready to type over or add to. */
  function focusField(node: HTMLTextAreaElement) {
    node.focus();
    node.select();
  }

  function ontype(e: Event) {
    if (!editing) return;
    s.adjust({ text: { content: (e.currentTarget as HTMLTextAreaElement).value } }, false, [editing.id]);
  }

  /** Done typing: one undo step for all of it. */
  function endTyping() {
    if (!editing) return;
    s.adjust({}, true, [editing.id]);
    editing = null;
  }

  function onfieldkey(e: KeyboardEvent) {
    if (e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey))) {
      e.preventDefault();
      e.stopPropagation();
      endTyping();
    }
  }

  // The clip being typed on went away, or another was selected: stop typing on it.
  $effect(() => {
    const id = editing?.id;
    const h = handle;
    if (id !== undefined && (!h || h.id !== id || !h.text)) untrack(endTyping);
  });

  /** The words field's look: the text's own font and colour, at the size it shows. */
  function fieldStyle(t: TextStyle, scale: number) {
    const px = pixelsOf(t, s.format.width, s.format.height) * scale * (box.w / s.format.width);
    const back = t.box ? `color-mix(in srgb, ${t.boxColor} ${Math.round(t.boxOpacity * 100)}%, transparent)` : 'rgb(0 0 0 / 0.3)';
    return [
      `font: ${t.italic ? 'italic ' : ''}${t.bold ? 700 : 500} ${px}px/1.22 ${familyOf(t.font)}`,
      `color: ${t.color}`,
      `text-align: ${t.align}`,
      `background: ${back}`,
      `padding: ${t.box ? `${px * 0.28}px ${px * 0.55}px` : '0 2px'}`,
      `border-radius: ${t.box ? Math.min(t.boxRadius * (px / t.size), px) : 2}px`,
    ].join(';');
  }

  type Grab = { kind: 'move' | 'size'; x: number; y: number; look: Look; id: number; cx: number; cy: number; reach: number };
  let grab = $state.raw<Grab | null>(null);

  /** Pressing the box moves the picture; pressing a corner resizes it. */
  function ongrab(e: PointerEvent) {
    const h = handle;
    if (!h || e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    // Stopping the press keeps the focus where it was (often a slider), which would hold the keys.
    (document.activeElement as HTMLElement | null)?.blur();
    const kind: Grab['kind'] = (e.target as Element).classList.contains('corner') ? 'size' : 'move';
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    const frame = el.parentElement!.getBoundingClientRect();
    const cx = frame.left + h.left + h.w / 2;
    const cy = frame.top + h.top + h.h / 2;
    grab = { kind, x: e.clientX, y: e.clientY, look: h.look, id: h.id, cx, cy, reach: Math.hypot(e.clientX - cx, e.clientY - cy) };
  }

  function ondrag(e: PointerEvent) {
    const g = grab;
    if (!g) return;
    if (g.kind === 'move') {
      let x = g.look.x + (e.clientX - g.x) / box.w;
      let y = g.look.y + (e.clientY - g.y) / box.h;
      // The middle of the frame holds it, as a guide would.
      if (Math.abs(x * box.w) < 6) x = 0;
      if (Math.abs(y * box.h) < 6) y = 0;
      s.adjust({ look: { x: round(x, 4), y: round(y, 4) } }, false, [g.id]);
    } else {
      const reach = Math.hypot(e.clientX - g.cx, e.clientY - g.cy);
      const scale = clamp((g.look.scale * reach) / Math.max(4, g.reach), 0.05, 10);
      s.adjust({ look: { scale: Math.abs(scale - 1) < 0.015 ? 1 : round(scale, 3) } }, false, [g.id]);
    }
  }

  function ondrop() {
    if (!grab) return;
    s.adjust({}, true, [grab.id]);
    grab = null;
  }

  const round = (v: number, places: number) => Math.round(v * 10 ** places) / 10 ** places;

  // Full screen

  let stage = $state<HTMLDivElement>();
  let full = $state(false);
  /** The mouse hasn't moved for a moment (in full screen). */
  let idle = $state(false);
  let idleTimer: ReturnType<typeof setTimeout> | undefined;

  export function toggleFullscreen() {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else stage?.requestFullscreen().catch(() => {});
  }

  function onfullscreenchange() {
    full = !!stage && document.fullscreenElement === stage;
    wake();
  }

  /** Shows the pointer and the button again, until the mouse rests. */
  function wake() {
    idle = false;
    clearTimeout(idleTimer);
    if (full) idleTimer = setTimeout(() => (idle = true), 2000);
  }

  function onfullbutton(e: MouseEvent) {
    // Space must play, not press this button again.
    (e.currentTarget as HTMLElement).blur();
    toggleFullscreen();
  }

  const facts = $derived(s.hasMedia ? `${s.format.width}×${s.format.height} · ${Math.round(s.fps * 100) / 100} fps` : '');
</script>

<svelte:document {onfullscreenchange} />

<div class="viewer">
  <!-- svelte-ignore a11y_no_static_element_interactions (the mouse moving only shows the pointer again) -->
  <div
    class="stage"
    class:full
    class:idle={full && idle && s.playing}
    bind:this={stage}
    bind:clientWidth={stageW}
    bind:clientHeight={stageH}
    onpointermove={wake}
  >
    {#if s.hasMedia}
      <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
      <div class="frame" style:width="{box.w}px" style:height="{box.h}px" onclick={toggle}>
        {#each layers as layer (layer)}
          <div
            class="layer"
            style:transform={placed(layer.look)}
            style:opacity={layer.look.opacity * layer.fade}
            style:visibility={editing?.track === layer.track && layer.mode === 'text' ? 'hidden' : null}
          >
            {#each [0, 1] as i (i)}
              <!-- svelte-ignore a11y_media_has_caption -->
              <video
                bind:this={layer.lane.els[i]}
                class:front={i === layer.lane.front && layer.mode === 'video'}
                playsinline
                preload="auto"
                muted
                {onseeked}
                onerror={() => onerror(layer.lane, i)}
              ></video>
            {/each}
            {#if layer.mode === 'still'}
              <img src={layer.still} alt="" draggable="false" />
            {:else if layer.mode === 'text' && layer.text}
              <!-- At its own size in the frame, around the frame's middle (the layer moves and scales it). -->
              <img
                class="text-art"
                src={layer.text.url}
                alt=""
                draggable="false"
                style:width="{(layer.text.width / s.format.width) * 100}%"
                style:height="{(layer.text.height / s.format.height) * 100}%"
              />
            {/if}
          </div>
        {/each}
        {#each sounds as lane (lane)}
          {#each [0, 1] as i (i)}
            <audio bind:this={lane.els[i]} preload="auto" {onseeked} onerror={() => onerror(lane, i)}></audio>
          {/each}
        {/each}

        {#if handle}
          <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
          <div
            class="box"
            class:moving={grab?.kind === 'move'}
            style:left="{handle.left}px"
            style:top="{handle.top}px"
            style:width="{handle.w}px"
            style:height="{handle.h}px"
            onpointerdown={ongrab}
            onpointermove={ondrag}
            onpointerup={ondrop}
            onpointercancel={ondrop}
            onclick={(e) => e.stopPropagation()}
            {ondblclick}
            class:typing={!!editing}
            title={handle.text ? 'Drag to move it; drag a corner to resize it; double-click to type' : 'Drag to move it; drag a corner to resize it'}
          >
            {#each ['nw', 'ne', 'sw', 'se'] as corner (corner)}
              <span class="corner {corner}"></span>
            {/each}
          </div>
          {#if editing && handle.text}
            <textarea
              class="type-on"
              style="{fieldStyle(handle.text, handle.look.scale)};left:{handle.left + handle.w / 2}px;top:{handle.top + handle.h / 2}px"
              value={handle.text.content}
              use:focusField
              oninput={ontype}
              onkeydown={onfieldkey}
              onblur={endTyping}
              onclick={(e) => e.stopPropagation()}
              onpointerdown={(e) => e.stopPropagation()}
              spellcheck="false"
              aria-label="Text"
            ></textarea>
          {/if}
        {/if}
      </div>

      <button
        class="full-btn"
        onclick={onfullbutton}
        title={full ? 'Exit full screen (F or Esc)' : 'Full screen (F)'}
        aria-label={full ? 'Exit full screen' : 'Full screen'}
      >
        <Icon name={full ? 'exitFullscreen' : 'fullscreen'} size={16} />
      </button>
    {/if}

    {#if s.loading && !s.clips.length}
      <div class="overlay">
        <span class="spinner"></span>
        <p>Reading {s.loading}…</p>
      </div>
    {:else if !s.hasMedia}
      <div class="empty">
        <span class="empty-icon"><Icon name="scissors" size={24} /></span>
        <h2>Drop videos, pictures or songs to start</h2>
        <p>Drop them anywhere in this window, or choose them. Put more on tracks above to lay them over the video.</p>
        <button class="btn" onclick={onpick}><Icon name="upload" size={16} /> Import media</button>
      </div>
    {/if}
  </div>

  <div class="transport">
    <div class="buttons">
      <button class="btn btn-ghost btn-sm icon-btn" onclick={() => jumpToEdit(-1)} disabled={!canPlay} title="Previous cut (Up arrow)" aria-label="Previous cut">
        <Icon name="prevEdit" size={16} />
      </button>
      <button class="btn btn-ghost btn-sm icon-btn" onclick={() => step(-1)} disabled={!canPlay} title="Back one frame (Left arrow)" aria-label="Back one frame">
        <Icon name="frameBack" size={16} />
      </button>
      <button class="play" onclick={toggle} disabled={!canPlay} aria-label={s.playing ? 'Pause' : 'Play'} title="Play or pause (Space)">
        <Icon name={s.playing ? 'pause' : 'play'} size={18} />
      </button>
      <button class="btn btn-ghost btn-sm icon-btn" onclick={() => step(1)} disabled={!canPlay} title="Forward one frame (Right arrow)" aria-label="Forward one frame">
        <Icon name="frameForward" size={16} />
      </button>
      <button class="btn btn-ghost btn-sm icon-btn" onclick={() => jumpToEdit(1)} disabled={!canPlay} title="Next cut (Down arrow)" aria-label="Next cut">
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
    display: grid;
    place-items: center;
    flex: 1;
    min-height: 0;
    border-radius: var(--radius);
    background:
      radial-gradient(circle at 50% 40%, rgb(124 99 245 / 0.08), transparent 60%),
      var(--stage);
    border: 1px solid var(--line);
    overflow: hidden;
  }
  .frame {
    position: relative;
    background: #000;
    overflow: hidden;
    cursor: pointer;
  }
  .stage.full {
    border: 0;
    border-radius: 0;
    background: #000;
  }
  .stage.idle,
  .stage.idle .frame {
    cursor: none;
  }

  .full-btn {
    position: absolute;
    right: 10px;
    bottom: 10px;
    display: grid;
    place-items: center;
    width: 34px;
    height: 34px;
    padding: 0;
    border: 1px solid rgb(255 255 255 / 0.14);
    border-radius: 9px;
    background: rgb(10 10 14 / 0.6);
    color: #f1effa;
    cursor: pointer;
    opacity: 0.8;
    transition:
      opacity 0.2s,
      background 0.12s;
  }
  .full-btn:hover {
    opacity: 1;
    background: rgb(10 10 14 / 0.85);
  }
  .full-btn:focus-visible {
    opacity: 1;
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .stage.full .full-btn {
    right: 18px;
    bottom: 18px;
  }
  .stage.idle .full-btn {
    opacity: 0;
    pointer-events: none;
  }
  .layer {
    position: absolute;
    inset: 0;
    pointer-events: none;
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
  img.text-art {
    inset: auto;
    left: 50%;
    top: 50%;
    transform: translate(-50%, -50%);
    object-fit: fill;
  }
  video {
    visibility: hidden;
  }
  .box.typing {
    display: none;
  }
  /* Typing on a text: the words in their own font and colour, where they show. */
  .type-on {
    position: absolute;
    transform: translate(-50%, -50%);
    min-width: 2ch;
    max-width: 96%;
    margin: 0;
    border: 0;
    outline: 1.5px dashed var(--select);
    outline-offset: 4px;
    resize: none;
    overflow: hidden;
    white-space: pre;
    field-sizing: content;
    caret-color: currentColor;
  }
  video.front {
    visibility: visible;
  }

  .box {
    position: absolute;
    border: 1.5px solid var(--select);
    box-shadow:
      0 0 0 1px rgb(0 0 0 / 0.35),
      inset 0 0 0 1px rgb(0 0 0 / 0.25);
    cursor: move;
    touch-action: none;
  }
  .box.moving {
    cursor: grabbing;
  }
  .corner {
    position: absolute;
    width: 11px;
    height: 11px;
    border: 1.5px solid var(--select);
    border-radius: 2px;
    background: #fff;
    box-shadow: 0 0 0 1px rgb(0 0 0 / 0.3);
  }
  .corner.nw {
    left: -6px;
    top: -6px;
    cursor: nwse-resize;
  }
  .corner.se {
    right: -6px;
    bottom: -6px;
    cursor: nwse-resize;
  }
  .corner.ne {
    right: -6px;
    top: -6px;
    cursor: nesw-resize;
  }
  .corner.sw {
    left: -6px;
    bottom: -6px;
    cursor: nesw-resize;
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
    max-width: 46ch;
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
