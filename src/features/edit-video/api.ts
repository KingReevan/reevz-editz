// This feature's Rust command: src-tauri/src/features/edit_video.
import { startJob, type JobEvent, type RunningJob } from '$lib/core/jobs';

export interface ExportRequest {
  outputPath: string;
  /** The files the edit uses; each clip names its file by its place in this list. */
  sources: string[];
  /**
   * Text clips' pictures: PNG files in base64, drawn at the finished video's size. They count as
   * sources after `sources` (the first is number `sources.length`).
   */
  texts: string[];
  /** The finished video's frame. */
  width: number;
  height: number;
  fps: number;
  /** Seconds: the length of the timeline. */
  duration: number;
  /** Picture tracks, the bottom one (V1) first; each is drawn over those before it. */
  video: Piece[][];
  /** Sound tracks, all heard together. */
  audio: Piece[][];
}

/** A clip, in seconds. */
export interface Piece {
  /** Which of `sources` it comes from. */
  source: number;
  /** Seconds into the edited video where it starts. */
  at: number;
  /** Seconds of its file it shows (for a still picture, only `end - start` counts). */
  start: number;
  end: number;
  /** Where a picture's centre sits, moved from the frame's centre by fractions of its width and height. */
  x: number;
  y: number;
  /** 1 fits the whole picture inside the frame. */
  scale: number;
  opacity: number;
  /** How loud a sound clip is, 0–1. */
  volume: number;
  /** Seconds a picture takes to fade in at its start and out at its end (text clips). */
  fadeIn: number;
  fadeOut: number;
}

export interface ExportResult {
  outputPath: string;
  sizeBytes: number;
  duration: number;
  width: number;
  height: number;
  elapsedMs: number;
}

export function startExport(request: ExportRequest, onEvent: (e: JobEvent) => void): RunningJob<ExportResult> {
  return startJob<ExportResult>('edit_video_export', { request }, onEvent);
}
