// This feature's Rust command: src-tauri/src/features/counter_overlay.
import { startJob, type JobEvent, type RunningJob } from '$lib/core/jobs';

export interface ExportRequest {
  videoPath: string;
  outputPath: string;
  /** The counter as PNG files in base64, one for each number, all the same size. */
  pictures: string[];
  /** For each picture after the first, the time of the frame it first shows on, in seconds. */
  changes: number[];
  /** Where the pictures' top left goes, in pixels of the video as shown. */
  x: number;
  y: number;
}

export interface ExportResult {
  outputPath: string;
  sizeBytes: number;
  duration: number;
  width: number;
  height: number;
  elapsedMs: number;
  audioCopied: boolean;
}

export function startExport(request: ExportRequest, onEvent: (e: JobEvent) => void): RunningJob<ExportResult> {
  return startJob<ExportResult>('counter_overlay_export', { request }, onEvent);
}
