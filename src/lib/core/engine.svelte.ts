// Whether FFmpeg was found. Read anywhere; checked once at start.
import { engineStatus, type EngineStatus } from './media';

export const engine = $state<{ status: EngineStatus | null }>({ status: null });

export async function refreshEngine() {
  try {
    engine.status = await engineStatus();
  } catch (e) {
    engine.status = { ready: false, ffmpegVersion: null, message: String(e) };
  }
}
