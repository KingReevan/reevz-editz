// How numbers are shown.

const pad = (n: number) => String(n).padStart(2, '0');

/** 75.4 → "1:15", 3725 → "1:02:05" */
export function clock(seconds: number): string {
  const t = Math.max(0, Math.floor(seconds || 0));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = t % 60;
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

/** 75.43 → "1:15.4" */
export function clockTenths(seconds: number): string {
  const tenths = Math.max(0, Math.round((seconds || 0) * 10));
  const m = Math.floor(tenths / 600);
  const s = (tenths % 600) / 10;
  return `${m}:${s < 10 ? '0' : ''}${s.toFixed(1)}`;
}

/**
 * A frame's time as hours, minutes, seconds and the frame within that second.
 * Frame 1815 at 30 fps → "00:01:00:15"; `short` leaves out empty hours: "1:00:15".
 * Counted in real time, so at 29.97 fps it matches the clock of the finished video.
 */
export function timecode(frame: number, fps: number, short = false): string {
  const f = Math.max(0, Math.round(frame || 0));
  const secs = Math.floor(f / fps + 1e-9);
  const ff = f - Math.ceil(secs * fps - 1e-9);
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const s = secs % 60;
  if (short) return h ? `${h}:${pad(m)}:${pad(s)}:${pad(ff)}` : `${m}:${pad(s)}:${pad(ff)}`;
  return `${pad(h)}:${pad(m)}:${pad(s)}:${pad(ff)}`;
}

/** 12.34 → "12.3 s" */
export const secondsShort = (seconds: number) => `${(seconds || 0).toFixed(1)} s`;

export function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB'];
  let v = bytes / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${units[i]}`;
}

export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
