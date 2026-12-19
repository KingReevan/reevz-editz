// Errors from Rust commands arrive as `{ kind, message }` (see src-tauri/src/error.rs).

export interface AppError {
  kind: 'user' | 'ffmpegMissing' | 'ffmpeg' | 'cancelled' | 'noCredentials' | 'io' | 'json' | 'db';
  message: string;
}

export function isAppError(e: unknown): e is AppError {
  return typeof e === 'object' && e !== null && 'kind' in e && 'message' in e;
}

export const isCancelled = (e: unknown) => isAppError(e) && e.kind === 'cancelled';

/** A message to show the person using the app, whatever was thrown. */
export function errorMessage(e: unknown): string {
  if (isAppError(e)) return e.message;
  if (e instanceof Error) return e.message;
  if (typeof e === 'string') return e;
  return 'Something went wrong.';
}
