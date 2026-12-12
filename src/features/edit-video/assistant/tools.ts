// The tools the assistant edits a video with. Each one does what a person could do on this
// screen, through the same rules (timeline.ts) and the same undo history (state.svelte.ts), and
// none of them touches a locked track.
//
// - Looking: get_timeline, look_at_file, look_at_timeline, find_moments, transcribe.
// - Editing: split_clips, delete_ranges, delete_clips, place_media, move_clips, trim_clip,
//   style_clips, set_track.
// - Other: show_user (playhead and selection), export_video (through the save window).
//
// Times in and out are seconds; clips and files are named by their numbers in get_timeline.
import { assistantSettings } from '$lib/agent/settings.svelte';
import type { AgentTool, ToolContext, ToolOutput } from '$lib/agent/types';
import { dirName, joinPath, pickSavePath, stem } from '$lib/core/files';
import { clamp, clock, fileSize } from '$lib/core/format';
import type { JobEvent, RunningJob } from '$lib/core/jobs';
import { findMoments, transcribeSpeech, type MomentKind, type Moments, type SpokenWord } from '$lib/core/media';
import { startExport } from '../api';
import type { EditVideoState, Media } from '../state.svelte';
import * as tl from '../timeline';
import type { Clip, Track } from '../timeline';
import { boxFor, cellSize, editFrame, frameOf, inTurn, onFrame, sheet, spread, type Cell } from './look';
import { describe, frameAt, layersAt, lookText, num, onTimeline, phrases, placementText, type EditView, type FileInfo } from './read';

type PathedFile = FileInfo & { path: string; url: string };

export function fileOf(m: Media): PathedFile {
  const i = m.info;
  return { id: m.id, name: i.name, kind: i.kind, duration: i.duration, width: i.width, height: i.height, fps: i.fps, hasAudio: i.hasAudio, path: i.path, url: m.url };
}

/** The edit as the assistant reads it. */
export function viewOf(s: EditVideoState): EditView {
  return {
    format: s.format,
    clips: s.clips,
    tracks: s.tracks,
    files: s.media.map(fileOf),
    playhead: s.playhead,
    selected: s.selected,
    markIn: s.markIn,
    markOut: s.markOut,
  };
}

/** Runs a Rust job, showing its progress on the step, and cancels it on Stop. */
async function runJob<T>(start: (onEvent: (e: JobEvent) => void) => RunningJob<T>, ctx: ToolContext, doing: string): Promise<T> {
  const job = start((e) => {
    if (e.type === 'progress') ctx.progress(`${doing}… ${Math.round(e.value * 100)}%`);
  });
  const onAbort = () => void job.cancel();
  ctx.signal.addEventListener('abort', onAbort, { once: true });
  try {
    return await job.result;
  } finally {
    ctx.signal.removeEventListener('abort', onAbort);
  }
}

const fail = (text: string): ToolOutput => ({ text, error: true });

const TRACK = /^[VA][1-9][0-9]?$/;

/** A list shortened to `most` lines, saying how many were left out. */
function capped(lines: string[], most = 150): string[] {
  return lines.length <= most ? lines : [...lines.slice(0, most), `  … and ${lines.length - most} more`];
}

/** The tools for the Edit video screen `s`. */
export function editVideoTools(s: EditVideoState): AgentTool[] {
  const fps = () => s.fps;
  const media = (id: number) => s.mediaOf(id);
  const nameOf = (id: number) => media(id)?.info.name ?? `media ${id}`;
  const clipOf = (id: number) => s.clips.find((c) => c.id === id);
  /** The edit now, after a change, for Claude to carry on from. */
  const edited = (what: string, extra = ''): ToolOutput => ({
    text: `${what}${extra ? `\n${extra}` : ''}\n\nThe edit now:\n${describe(viewOf(s))}`,
    note: what,
  });
  /** Why clips `ids` can't be changed, if they can't: missing, or on a locked track. */
  const blocked = (ids: readonly number[]): string | null => {
    const missing = ids.filter((id) => !clipOf(id));
    if (missing.length) return `There is no clip ${missing.join(', ')}. Call get_timeline for the clip numbers now.`;
    const locked = [...new Set(ids.map((id) => clipOf(id)!.track).filter((t) => s.isLocked(t)))];
    if (locked.length) return `${locked.join(', ')} ${locked.length > 1 ? 'are' : 'is'} locked, so its clips can't be changed. Ask the user to unlock it if that's needed.`;
    return null;
  };
  /** Words for "where on the timeline" of file second `t`. */
  const whereText = (file: number, t: number, kind?: 'video' | 'audio') => placementText(onTimeline(viewOf(s), file, t, t, kind));
  const spanWhere = (file: number, a: number, b: number, kind: 'video' | 'audio') => {
    const v = viewOf(s);
    const p = onTimeline(v, file, a, b, kind);
    return placementText(p.length ? p : onTimeline(v, file, a, b));
  };
  const transcripts = new Map<string, SpokenWord[]>();

  const getTimeline: AgentTool<Record<string, never>> = {
    name: 'get_timeline',
    kind: 'look',
    description:
      'Read the edit as it is now: every track and its clips (clip number, timeline seconds, the file and the part of it shown, ' +
      'placement and volume), the files you can use, the playhead, selection and In/Out marks. Each message from the user starts ' +
      'with this; edit tools also return it after each change.',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
    label: () => 'Read the timeline',
    run: async () => ({ text: describe(viewOf(s)) }),
  };

  interface LookInput {
    media_id: number;
    times?: number[];
    from?: number;
    to?: number;
    count?: number;
  }
  const lookAtFile: AgentTool<LookInput> = {
    name: 'look_at_file',
    kind: 'look',
    description:
      'See frames of a video or picture from the media pool, as one image: numbered frames, each labelled with its time in the ' +
      'file. Give `times` (file seconds) for exact moments, or `from`/`to` with `count` (default 12) for evenly spread frames; ' +
      'leave them out for the whole file. Look wide first (12–16 frames of a long stretch), then closer (a few frames of a ' +
      'second or two) to find an exact moment. One frame alone comes large, for reading detail. Also says where each frame ' +
      'is on the timeline. Sound-only files have no picture.',
    input_schema: {
      type: 'object',
      properties: {
        media_id: { type: 'integer' },
        times: { type: 'array', items: { type: 'number', minimum: 0 }, minItems: 1, maxItems: 24 },
        from: { type: 'number', minimum: 0 },
        to: { type: 'number', minimum: 0 },
        count: { type: 'integer', minimum: 1, maximum: 24 },
      },
      required: ['media_id'],
      additionalProperties: false,
    },
    label: (i) => `Looked at ${nameOf(i.media_id)}${i.from !== undefined || i.to !== undefined ? ` ${num(i.from ?? 0)}–${i.to !== undefined ? num(i.to) : 'end'} s` : ''}`,
    async run(i, ctx) {
      const m = media(i.media_id);
      if (!m) return fail(`There is no media ${i.media_id}.`);
      const f = fileOf(m);
      if (f.kind === 'audio') return fail(`"${f.name}" is sound only. Use find_moments or transcribe to learn about it.`);
      let times: number[];
      if (f.kind === 'image') times = [0];
      else if (i.times?.length) times = [...new Set(i.times.map((t) => onFrame(f, t)))];
      else {
        const from = clamp(i.from ?? 0, 0, f.duration);
        const to = clamp(i.to ?? f.duration, from, f.duration);
        times = [...new Set(spread(from, to, i.count ?? 12).map((t) => onFrame(f, t)))];
      }
      const aspect = f.width && f.height ? f.width / f.height : 16 / 9;
      const { w } = cellSize(aspect, boxFor(times.length));
      const images = await inTurn(times, (t) => frameOf(f, t, w), ctx.signal);
      const cells: Cell[] = images.map((image, n) => ({ image, label: f.kind === 'image' ? f.name : `${n + 1} · ${num(times[n])} s` }));
      const pic = sheet(cells, aspect);
      if (f.kind === 'image') return { text: `The picture "${f.name}" (media ${f.id}), ${f.width}×${f.height}.`, images: [pic] };
      const list = times.map((t, n) => `${n + 1}: ${num(t)} s, ${whereText(f.id, t, 'video')}`);
      return {
        text: `${times.length} frame${times.length > 1 ? 's' : ''} of "${f.name}" (media ${f.id}), numbered left to right, then down. File seconds, and where each is in the edit:\n${list.join('\n')}`,
        images: [pic],
      };
    },
  };

  interface TimelineLookInput {
    times?: number[];
    from?: number;
    to?: number;
    count?: number;
  }
  const lookAtTimeline: AgentTool<TimelineLookInput> = {
    name: 'look_at_timeline',
    kind: 'look',
    description:
      'See the edited video as it will export: frames of the timeline with every showing track laid over the ones below ' +
      '(overlays placed as set), numbered and labelled with their timeline time. Give `times` (timeline seconds), or ' +
      '`from`/`to` with `count` (default 12); leave them out for the whole edit. Use it to check your work, such as where an ' +
      'overlay sits or what is on either side of a cut.',
    input_schema: {
      type: 'object',
      properties: {
        times: { type: 'array', items: { type: 'number', minimum: 0 }, minItems: 1, maxItems: 24 },
        from: { type: 'number', minimum: 0 },
        to: { type: 'number', minimum: 0 },
        count: { type: 'integer', minimum: 1, maximum: 24 },
      },
      additionalProperties: false,
    },
    label: (i) => `Looked at the edit${i.from !== undefined || i.to !== undefined ? ` ${num(i.from ?? 0)}–${i.to !== undefined ? num(i.to) : 'end'} s` : ''}`,
    async run(i, ctx) {
      if (!s.clips.length) return fail('The timeline is empty.');
      const v = viewOf(s);
      const total = s.duration;
      const times = i.times?.length
        ? i.times.map((t) => clamp(t, 0, total))
        : spread(clamp(i.from ?? 0, 0, total), clamp(i.to ?? total, i.from ?? 0, total), i.count ?? 12);
      const frames = times.map((t) => clamp(Math.floor(t * fps() + 0.001), 0, Math.max(0, s.frames - 1)));
      const aspect = s.format.width / s.format.height;
      const { w } = cellSize(aspect, boxFor(frames.length));
      const files = new Map(s.media.map((m) => [m.id, fileOf(m)]));
      const canvases = await inTurn(frames, (f) => editFrame(v, f, w, (id) => files.get(id)), ctx.signal);
      const pic = sheet(
        canvases.map((image, n) => ({ image, label: `${n + 1} · ${num(frames[n] / fps())} s` })),
        aspect,
      );
      const list = frames.map((f, n) => {
        const layers = layersAt(v, f);
        const what = layers.length
          ? layers.map((l) => `clip ${l.clip.id} (${l.clip.track}, "${l.file.name}"${l.file.kind === 'video' ? ` at ${num(l.seconds)} s` : ''})`).join(' under ')
          : 'nothing (black)';
        return `${n + 1}: ${num(f / fps())} s shows ${what}`;
      });
      return { text: `${frames.length} frame${frames.length > 1 ? 's' : ''} of the edit, numbered left to right, then down:\n${list.join('\n')}`, images: [pic] };
    },
  };

  interface MomentsInput {
    media_id: number;
    look_for: MomentKind[];
    from?: number;
    to?: number;
    pause_db?: number;
    min_pause?: number;
  }
  const findMomentsTool: AgentTool<MomentsInput> = {
    name: 'find_moments',
    kind: 'look',
    description:
      'Search a file for moments without looking at every frame. look_for: "pauses" (quiet stretches of sound, for cutting ' +
      'dead air), "cuts" (changes of shot), "black" (black picture), "frozen" (picture not moving), "loud" (the loudest ' +
      'seconds, with the overall loudness to compare). Searches the whole file, or `from`–`to` (file seconds). Each moment is ' +
      'given in file seconds and where it is on the timeline now. A pause is sound below `pause_db` (default -35 dB) for at ' +
      'least `min_pause` seconds (default 0.4); try -30 for a noisy recording. Takes a few seconds per minute of video.',
    input_schema: {
      type: 'object',
      properties: {
        media_id: { type: 'integer' },
        look_for: { type: 'array', items: { type: 'string', enum: ['pauses', 'cuts', 'black', 'frozen', 'loud'] }, minItems: 1, maxItems: 5 },
        from: { type: 'number', minimum: 0 },
        to: { type: 'number', minimum: 0 },
        pause_db: { type: 'number', minimum: -80, maximum: -10 },
        min_pause: { type: 'number', minimum: 0.1, maximum: 10 },
      },
      required: ['media_id', 'look_for'],
      additionalProperties: false,
    },
    label: (i) => `Searched ${nameOf(i.media_id)} for ${i.look_for.join(', ')}`,
    async run(i, ctx) {
      const m = media(i.media_id);
      if (!m) return fail(`There is no media ${i.media_id}.`);
      const f = fileOf(m);
      if (f.kind === 'image') return fail(`"${f.name}" is a still picture: there is nothing to search.`);
      const sound = f.hasAudio;
      const picture = f.kind === 'video';
      const kinds = [...new Set(i.look_for)].filter((k) => (k === 'pauses' || k === 'loud' ? sound : picture));
      const skipped = i.look_for.filter((k) => !kinds.includes(k));
      if (!kinds.length) return fail(`"${f.name}" has no ${sound ? 'picture' : 'sound'} to search for ${i.look_for.join(', ')}.`);
      const from = clamp(i.from ?? 0, 0, f.duration);
      const to = clamp(i.to ?? f.duration, from, f.duration);
      const found: Moments = await runJob(
        (onEvent) => findMoments({ path: f.path, from, to, kinds, pauseDb: i.pause_db, minPause: i.min_pause }, onEvent),
        ctx,
        'Searching',
      );
      const out = [`Searched "${f.name}" (media ${f.id}) from ${num(from)} to ${num(to)} s (file seconds).`];
      if (skipped.length) out.push(`Not searched (the file has no ${sound ? 'picture' : 'sound'}): ${skipped.join(', ')}.`);
      const spans = (title: string, list: { start: number; end: number }[], kind: 'video' | 'audio') => {
        out.push('', `${title}: ${list.length ? list.length : 'none found'}`);
        out.push(...capped(list.map((x) => `  ${num(x.start)}–${num(x.end)} s (${num(x.end - x.start)} s) → ${spanWhere(f.id, x.start, x.end, kind)}`)));
      };
      if (kinds.includes('pauses')) spans(`Pauses (sound below ${i.pause_db ?? -35} dB for ${i.min_pause ?? 0.4} s or more)`, found.pauses, 'audio');
      if (kinds.includes('cuts')) {
        out.push('', `Cuts between shots: ${found.cuts.length || 'none found'}`);
        out.push(...capped(found.cuts.map((c) => `  ${num(c.at)} s (difference ${Math.round(c.score)}/100) → ${whereText(f.id, c.at, 'video')}`)));
      }
      if (kinds.includes('black')) spans('Black picture', found.black, 'video');
      if (kinds.includes('frozen')) spans('Frozen picture', found.frozen, 'video');
      if (kinds.includes('loud')) {
        const whole = found.loudness !== null ? ` (the whole stretch measures ${num(found.loudness)} LUFS)` : '';
        out.push('', `Loudest seconds${whole}:${found.loud.length ? '' : ' none (silent)'}`);
        out.push(...found.loud.map((p) => `  around ${num(p.at)} s: ${num(p.loudness)} LUFS → ${whereText(f.id, p.at, 'audio')}`));
      }
      const count = found.pauses.length + found.cuts.length + found.black.length + found.frozen.length + found.loud.length;
      return { text: out.join('\n'), note: `${count} moment${count === 1 ? '' : 's'} found` };
    },
  };

  interface HearInput {
    media_id: number;
    from?: number;
    to?: number;
    detail?: 'phrases' | 'words';
  }
  const transcribe: AgentTool<HearInput> = {
    name: 'transcribe',
    kind: 'look',
    description:
      'Hear what is said in a file: its speech as text with times, from a speech model on this computer. Gives phrases with ' +
      'their file seconds and where each is on the timeline; detail "words" adds the start of every word, for cutting between ' +
      'words. Use it for anything about speech (cut the ums, find where they mention X, remove a retake). Long files take a ' +
      'while: give `from`/`to` (file seconds) when you only need part. Works once the user has chosen a speech model in Settings.',
    input_schema: {
      type: 'object',
      properties: {
        media_id: { type: 'integer' },
        from: { type: 'number', minimum: 0 },
        to: { type: 'number', minimum: 0 },
        detail: { type: 'string', enum: ['phrases', 'words'] },
      },
      required: ['media_id'],
      additionalProperties: false,
    },
    label: (i) => `Listened to ${nameOf(i.media_id)}`,
    async run(i, ctx) {
      const model = assistantSettings.speechModel.trim();
      if (!model) {
        return fail(
          'No speech model is set up, so speech can\'t be heard. Tell the user: download a whisper.cpp model (for example ' +
            'ggml-base.en.bin from huggingface.co/ggerganov/whisper.cpp) and choose it in Settings › AI assistant. Pauses can still be found with find_moments.',
        );
      }
      const m = media(i.media_id);
      if (!m) return fail(`There is no media ${i.media_id}.`);
      const f = fileOf(m);
      if (!f.hasAudio) return fail(`"${f.name}" has no sound.`);
      const from = clamp(i.from ?? 0, 0, f.duration);
      const to = clamp(i.to ?? f.duration, from, f.duration);
      const language = assistantSettings.speechLanguage || 'auto';
      const key = [f.path, from, to, model, language].join('|');
      let words = transcripts.get(key);
      if (!words) {
        words = await runJob(
          (onEvent) => transcribeSpeech({ path: f.path, from, to, model, language, gpu: assistantSettings.speechGpu }, onEvent),
          ctx,
          'Listening',
        );
        transcripts.set(key, words);
      }
      if (!words.length) return { text: `No speech was heard in "${f.name}" from ${num(from)} to ${num(to)} s.`, note: 'No speech heard' };
      const lines = phrases(words).map((p) => {
        let line = `[${num(p.start)}–${num(p.end)} s → ${spanWhere(f.id, p.start, p.end, 'audio')}] ${p.text}`;
        if (i.detail === 'words') {
          line += `\n    words: ${p.words.map((w) => `${num(w.start)} ${w.text}`).join(' · ')}`;
        }
        return line;
      });
      return {
        text: `What is said in "${f.name}" (media ${f.id}), ${num(from)}–${num(to)} s, in file seconds. Speech recognition can mishear words; times are close but not exact, so look at or around a cut point when it matters.\n${capped(lines, 600).join('\n')}`,
        note: `${words.length} words heard`,
      };
    },
  };

  const split: AgentTool<{ at: number[]; clip_ids?: number[] }> = {
    name: 'split_clips',
    kind: 'edit',
    description:
      'Cut clips in two at one or more timeline seconds `at`. Cuts every clip under each time on every unlocked track, or ' +
      'only `clip_ids` (and the pieces they are cut into). Nothing you can see or hear changes: it makes separate clips to ' +
      'move, delete or restyle. To remove a stretch, delete_ranges is simpler.',
    input_schema: {
      type: 'object',
      properties: {
        at: { type: 'array', items: { type: 'number', minimum: 0 }, minItems: 1, maxItems: 200 },
        clip_ids: { type: 'array', items: { type: 'integer' }, minItems: 1 },
      },
      required: ['at'],
      additionalProperties: false,
    },
    label: (i) => `Split at ${i.at.map(num).join(', ')} s`,
    async run(i) {
      if (i.clip_ids) {
        const why = blocked(i.clip_ids);
        if (why) return fail(why);
      }
      // From the last time to the first: a split keeps the clip's number on its first piece,
      // so the chosen clips keep their numbers for the earlier cuts.
      const frames = [...new Set(i.at.map((t) => frameAt(t, fps())))].sort((a, b) => b - a);
      let clips = s.clips;
      let made = 0;
      for (const f of frames) {
        const open = clips.filter((c) => !s.isLocked(c.track) && (!i.clip_ids || i.clip_ids.includes(c.id))).map((c) => c.id);
        const next = tl.splitAt(clips, f, open, s.ids);
        if (next) {
          made += next.length - clips.length;
          clips = next;
        }
      }
      if (!made) return fail('Nothing was cut: no clip (on an unlocked track) is under those times, or there is already a cut there.');
      s.change({ clips });
      return edited(`Made ${made} cut${made > 1 ? 's' : ''}.`);
    },
  };

  const deleteRanges: AgentTool<{ ranges: { from: number; to: number }[]; close_gaps: boolean; tracks?: string[] }> = {
    name: 'delete_ranges',
    kind: 'edit',
    description:
      'Remove stretches of the timeline, given in timeline seconds as the timeline is now. Give every stretch in one call: they ' +
      'are removed from the last to the first, so the times you give stay right. Removes them from every unlocked track, or ' +
      'only `tracks` (such as ["V2"]). close_gaps true moves everything after each stretch back so no gap is left (a ripple ' +
      'delete, the usual choice for cutting pauses and mistakes); false leaves a gap (black and silence on those tracks).',
    input_schema: {
      type: 'object',
      properties: {
        ranges: {
          type: 'array',
          items: {
            type: 'object',
            properties: { from: { type: 'number', minimum: 0 }, to: { type: 'number', minimum: 0 } },
            required: ['from', 'to'],
            additionalProperties: false,
          },
          minItems: 1,
          maxItems: 300,
        },
        close_gaps: { type: 'boolean' },
        tracks: { type: 'array', items: { type: 'string', maxLength: 4 }, minItems: 1 },
      },
      required: ['ranges', 'close_gaps'],
      additionalProperties: false,
    },
    label: (i) =>
      i.ranges.length === 1 ? `Removed ${num(i.ranges[0].from)}–${num(i.ranges[0].to)} s` : `Removed ${i.ranges.length} stretches`,
    async run(i) {
      const all = [...s.videoTracks, ...s.audioTracks];
      const bad = (i.tracks ?? []).filter((t) => !all.includes(t));
      if (bad.length) return fail(`There is no track ${bad.join(', ')}. Tracks now: ${all.join(', ')}.`);
      const end = s.frames;
      // In frames, inside the timeline, overlapping stretches joined, last first.
      const spans = i.ranges
        .map((r) => [clamp(frameAt(Math.min(r.from, r.to), fps()), 0, end), clamp(frameAt(Math.max(r.from, r.to), fps()), 0, end)] as const)
        .filter(([a, b]) => b > a)
        .sort((x, y) => x[0] - y[0])
        .reduce<[number, number][]>((out, [a, b]) => {
          const last = out.at(-1);
          if (last && a <= last[1]) last[1] = Math.max(last[1], b);
          else out.push([a, b]);
          return out;
        }, [])
        .reverse();
      if (!spans.length) return fail('Those stretches are empty or past the end of the timeline.');
      const untouched = new Set<Track>(s.lockedTracks);
      if (i.tracks) for (const t of all) if (!i.tracks.includes(t)) untouched.add(t);
      if (all.every((t) => untouched.has(t))) return fail('Every track it would change is locked.');
      let clips: Clip[] = s.clips;
      for (const [a, b] of spans) clips = tl.removeRange(clips, a, b, i.close_gaps, s.ids, [...untouched]);
      const removed = spans.reduce((sum, [a, b]) => sum + (b - a), 0) / fps();
      s.change({ clips });
      const locked = s.lockedTracks;
      const lockedNote = locked.length ? `${locked.join(', ')} ${locked.length > 1 ? 'are' : 'is'} locked and stayed as ${locked.length > 1 ? 'they were' : 'it was'}.` : '';
      return edited(`Removed ${spans.length} stretch${spans.length > 1 ? 'es' : ''}, ${num(removed)} s in all${i.close_gaps ? ', closing the gaps' : ''}.`, lockedNote);
    },
  };

  const deleteClips: AgentTool<{ clip_ids: number[]; close_gaps: boolean }> = {
    name: 'delete_clips',
    kind: 'edit',
    description:
      'Remove whole clips by number. close_gaps true moves what comes after each on its track back to fill the gap. To ' +
      'remove a video with its sound, give both clip numbers.',
    input_schema: {
      type: 'object',
      properties: { clip_ids: { type: 'array', items: { type: 'integer' }, minItems: 1 }, close_gaps: { type: 'boolean' } },
      required: ['clip_ids', 'close_gaps'],
      additionalProperties: false,
    },
    label: (i) => `Deleted clip${i.clip_ids.length > 1 ? 's' : ''} ${i.clip_ids.join(', ')}`,
    async run(i) {
      const why = blocked(i.clip_ids);
      if (why) return fail(why);
      s.change({ clips: i.close_gaps ? tl.rippleRemove(s.clips, i.clip_ids) : tl.remove(s.clips, i.clip_ids) });
      return edited(`Deleted ${i.clip_ids.length} clip${i.clip_ids.length > 1 ? 's' : ''}.`);
    },
  };

  interface PlaceInput {
    media_id: number;
    at: number;
    track?: string;
    from?: number;
    to?: number;
    length?: number;
    with_sound?: boolean;
    mode?: 'cover' | 'insert';
  }
  const placeMedia: AgentTool<PlaceInput> = {
    name: 'place_media',
    kind: 'edit',
    description:
      'Put a file from the media pool on the timeline at timeline second `at`. A video puts its picture on V<n> and its sound ' +
      'on A<n>, n from `track` (default V1; A1 for sound-only files). with_sound false leaves a video\'s sound out (usual for ' +
      'cutaways and overlays). `from`/`to` pick part of a video or sound file (file seconds); a still picture shows for ' +
      '`length` seconds (default 5). mode "cover" (default) lays it over whatever is there, cutting that away; "insert" ' +
      'pushes everything from `at` on those tracks later to make room. For an overlay, use V2 or higher, then place and size ' +
      'it with style_clips.',
    input_schema: {
      type: 'object',
      properties: {
        media_id: { type: 'integer' },
        at: { type: 'number', minimum: 0 },
        track: { type: 'string', maxLength: 3 },
        from: { type: 'number', minimum: 0 },
        to: { type: 'number', minimum: 0 },
        length: { type: 'number', minimum: 0.05, maximum: 3600 },
        with_sound: { type: 'boolean' },
        mode: { type: 'string', enum: ['cover', 'insert'] },
      },
      required: ['media_id', 'at'],
      additionalProperties: false,
    },
    label: (i) => `Put ${nameOf(i.media_id)} at ${num(i.at)} s${i.track ? ` on ${i.track}` : ''}`,
    async run(i) {
      const m = media(i.media_id);
      if (!m) return fail(`There is no media ${i.media_id}.`);
      const f = fileOf(m);
      const main: 'V' | 'A' = f.kind === 'audio' ? 'A' : 'V';
      const track = i.track ?? `${main}1`;
      if (!TRACK.test(track)) return fail(`"${track}" isn't a track name: use V1, V2… or A1, A2….`);
      if (track[0] !== main) return fail(f.kind === 'audio' ? 'A sound file goes on a sound track (A1, A2…).' : 'Pictures go on a video track (V1, V2…); their sound follows on the A track of the same number.');
      const n = tl.trackNumber(track);
      const atF = frameAt(i.at, fps());
      let start = 0;
      let end: number;
      if (f.kind === 'image') {
        end = Math.max(1, frameAt(i.length ?? 5, fps()));
      } else {
        const last = s.lengthOf(m);
        start = clamp(frameAt(i.from ?? 0, fps()), 0, last - 1);
        end = clamp(frameAt(i.to ?? f.duration, fps()), start + 1, last);
      }
      const targets: Track[] = [];
      if (f.kind !== 'audio') targets.push(tl.trackName('video', n));
      if (f.kind === 'audio' || (f.kind === 'video' && f.hasAudio && i.with_sound !== false)) targets.push(tl.trackName('audio', n));
      const locked = targets.filter((t) => s.isLocked(t));
      if (locked.length) return fail(`${locked.join(' and ')} ${locked.length > 1 ? 'are' : 'is'} locked.${f.kind === 'video' ? ' Use another track number, or with_sound false if only the sound track is locked.' : ''}`);
      const adding: Clip[] = targets.map((t) => ({ id: s.ids.clip(), track: t, source: m.id, start, end, at: atF }));
      const clips = i.mode === 'insert' ? tl.insertAt(s.clips, adding, atF, s.ids) : tl.place(s.clips, adding, s.ids);
      s.change({ clips });
      const part = f.kind === 'image' ? `for ${num((end - start) / fps())} s` : `(${num(start / fps())}–${num(end / fps())} s of it)`;
      return edited(`Put "${f.name}" ${part} at ${num(atF / fps())} s on ${targets.join(' and ')}: clip${adding.length > 1 ? 's' : ''} ${adding.map((c) => c.id).join(', ')}.`);
    },
  };

  const moveClips: AgentTool<{ clip_ids: number[]; by?: number; to?: number; track?: string }> = {
    name: 'move_clips',
    kind: 'edit',
    description:
      'Move clips along the timeline by `by` seconds (negative is earlier), or so the first of them starts at `to`; `track` ' +
      'moves them onto another track of their kind (V2, A3…). They keep their spacing. Where they land they cover what was ' +
      'there (cutting it away); where they were is left empty. Move a video\'s picture and sound together by giving both.',
    input_schema: {
      type: 'object',
      properties: {
        clip_ids: { type: 'array', items: { type: 'integer' }, minItems: 1 },
        by: { type: 'number' },
        to: { type: 'number', minimum: 0 },
        track: { type: 'string', maxLength: 3 },
      },
      required: ['clip_ids'],
      additionalProperties: false,
    },
    label: (i) => `Moved clip${i.clip_ids.length > 1 ? 's' : ''} ${i.clip_ids.join(', ')}`,
    async run(i) {
      if (i.by === undefined && i.to === undefined && !i.track) return fail('Say where to: `by`, `to` or `track`.');
      const why = blocked(i.clip_ids);
      if (why) return fail(why);
      if (i.track && !TRACK.test(i.track)) return fail(`"${i.track}" isn't a track name.`);
      if (i.track && s.isLocked(i.track)) return fail(`${i.track} is locked.`);
      const moving = s.clips.filter((c) => i.clip_ids.includes(c.id));
      const first = Math.min(...moving.map((c) => c.at));
      const delta = i.by !== undefined ? frameAt(i.by, fps()) : i.to !== undefined ? frameAt(i.to, fps()) - first : 0;
      const kind = i.track ? tl.kindOf(i.track) : null;
      const onto = (c: Clip) => (i.track && tl.kindOf(c.track) === kind ? i.track : c.track);
      const result = tl.moveOver(s.clips, i.clip_ids, delta, s.ids, onto);
      s.change({ clips: result.clips });
      const moved = result.delta !== 0 ? `by ${num(result.delta / fps())} s` : '';
      const note = result.delta !== delta ? ` (they can't go before the start, so they moved ${num(result.delta / fps())} s)` : '';
      return edited(`Moved ${i.clip_ids.length} clip${i.clip_ids.length > 1 ? 's' : ''} ${[moved, i.track ? `onto ${i.track}` : ''].filter(Boolean).join(' ')}${note}.`);
    },
  };

  const trimClip: AgentTool<{ clip_id: number; edge: 'start' | 'end'; by: number; close_gap?: boolean; with_linked?: boolean }> = {
    name: 'trim_clip',
    kind: 'edit',
    description:
      'Move one edge of a clip by `by` seconds (positive is later). edge "start" or "end". close_gap false: the clip gets ' +
      'shorter or longer where it is, leaving or filling empty space. close_gap true (ripple): the rest of its track moves ' +
      'too, so no gap opens. A clip can\'t reach past its file\'s ends or over its neighbour. Its picture or sound partner ' +
      '(same file, lined up with it) is trimmed with it unless with_linked is false.',
    input_schema: {
      type: 'object',
      properties: {
        clip_id: { type: 'integer' },
        edge: { type: 'string', enum: ['start', 'end'] },
        by: { type: 'number' },
        close_gap: { type: 'boolean' },
        with_linked: { type: 'boolean' },
      },
      required: ['clip_id', 'edge', 'by'],
      additionalProperties: false,
    },
    label: (i) => `Trimmed the ${i.edge} of clip ${i.clip_id}`,
    async run(i) {
      const why = blocked([i.clip_id]);
      if (why) return fail(why);
      const c = clipOf(i.clip_id)!;
      const partners =
        i.with_linked === false
          ? []
          : s.clips.filter(
              (o) => o.id !== c.id && o.source === c.source && tl.kindOf(o.track) !== tl.kindOf(c.track) && o.at === c.at && o.start === c.start && o.end === c.end && !s.isLocked(o.track),
            );
      const edges = tl.edgesWith(s.clips, { id: c.id, side: i.edge }, [c.id, ...partners.map((p) => p.id)]);
      const want = frameAt(i.by, fps());
      const result = tl.trim(s.clips, edges, want, !!i.close_gap, s.bounds);
      if (result.delta === 0) return fail("That edge can't move that way: it is at the file's end, against its neighbour, or the clip would be empty.");
      s.change({ clips: result.clips });
      const got = result.delta !== want ? ` (asked ${num(want / fps())} s; that is as far as it goes)` : '';
      const along = partners.length ? ` with clip ${partners.map((p) => p.id).join(', ')}` : '';
      return edited(`Moved the ${i.edge} of clip ${c.id}${along} by ${num(result.delta / fps())} s${got}.`);
    },
  };

  const styleClips: AgentTool<{ clip_ids: number[]; x?: number; y?: number; scale?: number; opacity?: number; volume?: number }> = {
    name: 'style_clips',
    kind: 'edit',
    description:
      'Change where pictures sit in the frame, or how loud sound clips are. Pictures (V tracks): x and y move the centre by ' +
      'fractions of the frame\'s width and height (0, 0 is centred; x 0.25 is a quarter of the width to the right; y grows ' +
      'downwards), scale 1 fits the whole picture inside the frame (0.25 makes a small corner picture), opacity 0–1. Sound ' +
      '(A tracks): volume 0–1, where 1 is as recorded. Only the values you give change.',
    input_schema: {
      type: 'object',
      properties: {
        clip_ids: { type: 'array', items: { type: 'integer' }, minItems: 1 },
        x: { type: 'number', minimum: -2, maximum: 2 },
        y: { type: 'number', minimum: -2, maximum: 2 },
        scale: { type: 'number', minimum: 0.05, maximum: 3 },
        opacity: { type: 'number', minimum: 0, maximum: 1 },
        volume: { type: 'number', minimum: 0, maximum: 1 },
      },
      required: ['clip_ids'],
      additionalProperties: false,
    },
    label: (i) => `Restyled clip${i.clip_ids.length > 1 ? 's' : ''} ${i.clip_ids.join(', ')}`,
    async run(i) {
      const why = blocked(i.clip_ids);
      if (why) return fail(why);
      const look = Object.fromEntries((['x', 'y', 'scale', 'opacity'] as const).filter((k) => i[k] !== undefined).map((k) => [k, i[k]]));
      const hasLook = Object.keys(look).length > 0;
      if (!hasLook && i.volume === undefined) return fail('Give at least one of x, y, scale, opacity or volume.');
      const chosen = s.clips.filter((c) => i.clip_ids.includes(c.id));
      const pictures = chosen.filter((c) => tl.kindOf(c.track) === 'video');
      const sounds = chosen.filter((c) => tl.kindOf(c.track) === 'audio');
      if (hasLook && !pictures.length) return fail('Those are sound clips: x, y, scale and opacity are for pictures.');
      if (i.volume !== undefined && !sounds.length) return fail('Those are pictures: volume is for sound clips (on A tracks).');
      s.change({ clips: tl.restyle(s.clips, i.clip_ids, { look: hasLook ? look : undefined, volume: i.volume }) });
      const after = pictures.map((c) => `clip ${c.id}: ${lookText(tl.lookOf(clipOf(c.id)!))}`).concat(sounds.map((c) => `clip ${c.id}: volume ${num(tl.volumeOf(clipOf(c.id)!))}`));
      return { text: `Done.\n${after.join('\n')}`, note: 'Restyled' };
    },
  };

  const setTrack: AgentTool<{ track: string; off: boolean }> = {
    name: 'set_track',
    kind: 'edit',
    description:
      'Hide or show a picture track, or mute or unmute a sound track (off true hides or mutes). Hidden and muted tracks are ' +
      'left out of playback and of the export. Locking is the user\'s: you can\'t lock or unlock tracks.',
    input_schema: {
      type: 'object',
      properties: { track: { type: 'string', maxLength: 3 }, off: { type: 'boolean' } },
      required: ['track', 'off'],
      additionalProperties: false,
    },
    label: (i) => `${i.off ? (i.track[0] === 'A' ? 'Muted' : 'Hid') : i.track[0] === 'A' ? 'Unmuted' : 'Showed'} ${i.track}`,
    async run(i) {
      if (![...s.videoTracks, ...s.audioTracks].includes(i.track)) return fail(`There is no track ${i.track}.`);
      if (s.isOff(i.track) !== i.off) s.toggleTrack(i.track);
      return { text: `${i.track} is ${i.off ? (i.track[0] === 'A' ? 'muted' : 'hidden') : 'on'}.` };
    },
  };

  const showUser: AgentTool<{ at?: number; clip_ids?: number[] }> = {
    name: 'show_user',
    kind: 'other',
    description:
      'Move the playhead to timeline second `at` and/or select clips, to show the user what you are talking about. Changes ' +
      'nothing in the edit.',
    input_schema: {
      type: 'object',
      properties: { at: { type: 'number', minimum: 0 }, clip_ids: { type: 'array', items: { type: 'integer' } } },
      additionalProperties: false,
    },
    label: (i) => (i.at !== undefined ? `Moved the playhead to ${num(i.at)} s` : 'Selected clips'),
    async run(i) {
      s.showAt(i.at ?? null, i.clip_ids ?? null);
      return { text: 'Shown.' };
    },
  };

  const exportVideo: AgentTool<Record<string, never>> = {
    name: 'export_video',
    kind: 'other',
    description:
      'Export the edit as an MP4. Opens the save window, where the user chooses the name and folder or cancels. Only call it ' +
      'when the user asked for an export.',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
    label: () => 'Export the video',
    async run(_i, ctx) {
      if (!s.canExport) return fail('The timeline is empty: there is nothing to export.');
      ctx.progress('Waiting for you to choose where to save it…');
      const picked = await pickSavePath('Export video', exportPath(s), [{ name: 'MP4 video', extensions: ['mp4'] }]);
      if (!picked) return { text: 'The user closed the save window: nothing was exported.', note: 'Not exported' };
      const path = /\.mp4$/i.test(picked) ? picked : `${picked}.mp4`;
      const result = await runJob((onEvent) => startExport(s.exportRequest(path), onEvent), ctx, 'Exporting');
      return {
        text: `Exported to ${result.outputPath} (${fileSize(result.sizeBytes)}, ${clock(result.duration)}).`,
        note: `Saved ${result.outputPath}`,
      };
    },
  };

  return [
    getTimeline,
    lookAtFile,
    lookAtTimeline,
    findMomentsTool,
    transcribe,
    split,
    deleteRanges,
    deleteClips,
    placeMedia,
    moveClips,
    trimClip,
    styleClips,
    setTrack,
    showUser,
    exportVideo,
  ];
}

/** Where an export goes: beside the first video in the edit, named after it (as the Export card suggests). */
function exportPath(s: EditVideoState): string {
  const used = s.media.filter((m) => s.clips.some((c) => c.source === m.id));
  const first = used.find((m) => m.info.kind === 'video') ?? used[0];
  return first ? joinPath(dirName(first.info.path), `${stem(first.info.path)}_edited.mp4`) : 'edited.mp4';
}
