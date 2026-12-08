// This feature's Rust command: src-tauri/src/features/edit_video.
import { startJob, type JobEvent, type RunningJob } from '$lib/core/jobs';

export interface ExportRequest {
  sourcePath: string;
  outputPath: string;
  /** The parts of the video to keep, in timeline order, in seconds of the original. */
  clips: { start: number; end: number }[];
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
