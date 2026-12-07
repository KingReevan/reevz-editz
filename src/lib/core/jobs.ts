// Long-running Rust commands (exports now, YouTube uploads later) report progress on a channel
// and can be cancelled. See src-tauri/src/jobs.rs.
import { Channel, invoke } from '@tauri-apps/api/core';

export type JobEvent =
  | { type: 'stage'; label: string }
  | { type: 'progress'; value: number };

export interface RunningJob<T> {
  id: string;
  /** Resolves with the command's result; rejects with an AppError (kind 'cancelled' on cancel). */
  result: Promise<T>;
  cancel: () => Promise<boolean>;
}

/**
 * Starts a job command. The command must take `job_id: String` and
 * `on_event: Channel<JobEvent>` besides `args`.
 */
export function startJob<T>(
  command: string,
  args: Record<string, unknown>,
  onEvent: (event: JobEvent) => void,
): RunningJob<T> {
  const id = crypto.randomUUID();
  const channel = new Channel<JobEvent>();
  channel.onmessage = onEvent;
  const result = invoke<T>(command, { ...args, jobId: id, onEvent: channel });
  return { id, result, cancel: () => invoke<boolean>('cancel_job', { id }) };
}
