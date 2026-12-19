// The shared media engine in Rust (src-tauri/src/engine), as typed functions.
import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import { startJob, type JobEvent } from './jobs';

export type MediaKind = 'video' | 'image' | 'audio';

export interface MediaInfo {
  path: string;
  name: string;
  kind: MediaKind;
  /** Seconds. 0 for images. */
  duration: number;
  /** Size as shown on screen, with any phone rotation applied. */
  width: number;
  height: number;
  rotation: number;
  fps: number | null;
  videoCodec: string | null;
  hasAudio: boolean;
  sizeBytes: number;
}

export interface Waveform {
  /** Seconds, counted from the decoded sound (more exact than MediaInfo.duration for MP3s). */
  duration: number;
  /** Loudness of each slice of the sound, 0–1. */
  peaks: number[];
}

export interface EngineStatus {
  ready: boolean;
  ffmpegVersion: string | null;
  message: string | null;
}

/** Reads a file's details. Also lets the UI preview the file with `mediaUrl`. */
export const probeMedia = (path: string) => invoke<MediaInfo>('probe_media', { path });

export const audioWaveform = (path: string, bins = 1600) =>
  invoke<Waveform>('audio_waveform', { path, bins });

/** How loud a file's sound is every few milliseconds, finely enough for a timeline zoomed in to single frames. */
export interface Loudness {
  /** Seconds, counted from the decoded sound. */
  duration: number;
  /** Values per second. */
  perSecond: number;
  /** Loudness of each slice of the sound, 0–255, scaled as `Waveform.peaks` are. */
  values: Uint8Array;
}

export async function audioLoudness(path: string): Promise<Loudness> {
  const bytes = await invoke<ArrayBuffer>('audio_loudness', { path });
  const head = new DataView(bytes, 0, 16);
  return { duration: head.getFloat64(0, true), perSecond: head.getFloat64(8, true), values: new Uint8Array(bytes, 16) };
}

export const engineStatus = () => invoke<EngineStatus>('engine_status');

/** Pictures along a video, for drawing its clips on a timeline. */
export interface Filmstrip {
  /** All the pictures, tiled left to right, then top to bottom. */
  image: ImageBitmap;
  /** Seconds of video between pictures: picture `n` is for `n * interval`. */
  interval: number;
  count: number;
  columns: number;
  /** Size of one picture in the image, in pixels. */
  cellWidth: number;
  cellHeight: number;
}

/** Reads a filmstrip: about one picture every 2 seconds (at most 240), `height` pixels tall. */
export async function videoFilmstrip(path: string, duration: number, height = 90): Promise<Filmstrip> {
  const count = Math.max(1, Math.min(240, Math.ceil(duration / 2)));
  const intervalMs = Math.max(40, Math.ceil((duration * 1000) / count));
  const columns = Math.min(count, 16);
  const bytes = await invoke<ArrayBuffer>('video_thumbnails', { path, intervalMs, count, columns, height });
  const image = await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }));
  return {
    image,
    interval: intervalMs / 1000,
    count,
    columns,
    cellWidth: image.width / columns,
    cellHeight: image.height / Math.ceil(count / columns),
  };
}

/**
 * Exact frames of a video, side by side in one picture: the frames showing at `start`,
 * `start + step`, … (`count` of them, in seconds), each `height` pixels tall.
 */
export async function videoCloseups(path: string, start: number, step: number, count: number, height: number): Promise<ImageBitmap> {
  const bytes = await invoke<ArrayBuffer>('video_closeups', { path, start, step, count, height });
  return createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }));
}

/** A URL the webview can load a local file from. Call `probeMedia` on the file first. */
export const mediaUrl = (path: string) => convertFileSrc(path);

/** One exact frame of a video (or a picture) at `seconds`, at most `width` pixels wide. */
export async function videoFrame(path: string, seconds: number, width: number): Promise<ImageBitmap> {
  const bytes = await invoke<ArrayBuffer>('video_frame', { path, seconds, width });
  return createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }));
}

export type MomentKind = 'pauses' | 'cuts' | 'black' | 'frozen' | 'loud';

/** A stretch of a file, in seconds. */
export interface Span {
  start: number;
  end: number;
}

/** What `findMoments` finds, in seconds into the file. */
export interface Moments {
  pauses: Span[];
  /** Cuts between shots; `score` (0–100) is how different the shots are. */
  cuts: { at: number; score: number }[];
  black: Span[];
  frozen: Span[];
  /** The loudest seconds, loudest first, in LUFS. */
  loud: { at: number; loudness: number }[];
  /** The whole stretch's loudness, in LUFS. */
  loudness: number | null;
}

export interface MomentsRequest {
  path: string;
  from: number;
  to: number;
  kinds: MomentKind[];
  pauseDb?: number;
  minPause?: number;
}

/** Looks through part of a file for pauses, cuts, black or frozen picture and loud moments. */
export const findMoments = (request: MomentsRequest, onEvent: (e: JobEvent) => void) =>
  startJob<Moments>('find_moments', { request }, onEvent);

export interface SpokenWord {
  /** Seconds into the file. */
  start: number;
  end: number;
  text: string;
}

export interface SpeechRequest {
  path: string;
  from: number;
  to: number;
  /** A whisper.cpp model file. */
  model: string;
  language: string;
  gpu: boolean;
}

/** What is said in part of a file, word by word. */
export const transcribeSpeech = (request: SpeechRequest, onEvent: (e: JobEvent) => void) =>
  startJob<SpokenWord[]>('transcribe_speech', { request }, onEvent);
