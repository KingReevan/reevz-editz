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

/** A URL the webview can load a local file from. Call `probeMedia` on the file first. */
export const mediaUrl = (path: string) => convertFileSrc(path);
