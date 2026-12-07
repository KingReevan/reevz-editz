// This feature's Rust command: src-tauri/src/features/song_over_video.
import { startJob, type JobEvent, type RunningJob } from '$lib/core/jobs';

export interface ExportRequest {
  visualPath: string;
  songPath: string;
  outputPath: string;
  /** Seconds into the song. */
  songStart: number;
  /** Image only: seconds of the song to use. */
  partLength: number | null;
  /** 1 is the song as it is. */
  songVolume: number;
  keepOriginalSound: boolean;
  /** 1 is the video's own sound as it is. */
  originalVolume: number;
}

export interface ExportResult {
  outputPath: string;
  sizeBytes: number;
  duration: number;
  width: number;
  height: number;
  elapsedMs: number;
  videoCopied: boolean;
}

export function startExport(request: ExportRequest, onEvent: (e: JobEvent) => void): RunningJob<ExportResult> {
  return startJob<ExportResult>('song_over_video_export', { request }, onEvent);
}
