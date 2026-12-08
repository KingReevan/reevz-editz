// The shared media engine in Rust (src-tauri/src/engine), as typed functions.
import { convertFileSrc, invoke } from '@tauri-apps/api/core';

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

/** A URL the webview can load a local file from. Call `probeMedia` on the file first. */
export const mediaUrl = (path: string) => convertFileSrc(path);
