// This feature's Rust command: src-tauri/src/features/edit_video.
import { startJob, type JobEvent, type RunningJob } from '$lib/core/jobs';

export interface ExportRequest {
  sourcePath: string;
  outputPath: string;
  /** Each track's clips, in seconds: where they come from in the video and where they sit on the timeline. */
  video: Piece[];
  audio: Piece[];
}

export interface Piece {
  /** Seconds into the edited video where it starts. */
  at: number;
  /** Seconds of the original video it shows. */
  start: number;
  end: number;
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
