// Picking, dropping and naming files.
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { open, save } from '@tauri-apps/plugin-dialog';

export const VIDEO_EXTENSIONS = ['mp4', 'mov', 'm4v', 'mkv', 'webm', 'avi'];
export const IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'webp', 'bmp'];
export const AUDIO_EXTENSIONS = ['mp3', 'm4a', 'aac', 'wav', 'flac', 'ogg', 'opus'];

export type FileGroup = 'video' | 'image' | 'audio';

export function extension(path: string): string {
  const name = baseName(path);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

/** A guess from the file name. `probeMedia` gives the real answer. */
export function fileGroup(path: string): FileGroup | null {
  const ext = extension(path);
  if (VIDEO_EXTENSIONS.includes(ext)) return 'video';
  if (IMAGE_EXTENSIONS.includes(ext)) return 'image';
  if (AUDIO_EXTENSIONS.includes(ext)) return 'audio';
  return null;
}

export const baseName = (path: string) => path.split(/[\\/]/).pop() ?? path;

export function dirName(path: string): string {
  const cut = Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/'));
  return cut >= 0 ? path.slice(0, cut) : '';
}

/** The file name without its extension. */
export function stem(path: string): string {
  const name = baseName(path);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(0, dot) : name;
}

export function joinPath(dir: string, name: string): string {
  if (!dir) return name;
  const sep = dir.includes('\\') ? '\\' : '/';
  return dir.endsWith(sep) ? dir + name : dir + sep + name;
}

export interface Filter {
  name: string;
  extensions: string[];
}

export async function pickFile(title: string, filters: Filter[]): Promise<string | null> {
  const picked = await open({ title, multiple: false, directory: false, filters });
  return typeof picked === 'string' ? picked : null;
}

export async function pickSavePath(title: string, defaultPath: string, filters: Filter[]): Promise<string | null> {
  // Automated UI checks in development builds can answer the save dialog themselves.
  const w = window as { __reevzSavePath?: string };
  if (import.meta.env.DEV && w.__reevzSavePath) {
    const path = w.__reevzSavePath;
    delete w.__reevzSavePath;
    return path;
  }
  return (await save({ title, defaultPath, filters })) ?? null;
}

export interface DropHandlers {
  /** Files are being dragged over the window (true) or left it (false). */
  hover(active: boolean): void;
  drop(paths: string[]): void;
}

/** Listens for files dropped on the window. Returns a function that stops listening. */
export function onFileDrop(handlers: DropHandlers): () => void {
  let stopped = false;
  let unlisten: (() => void) | undefined;
  getCurrentWebview()
    .onDragDropEvent(({ payload }) => {
      if (payload.type === 'enter' || payload.type === 'over') handlers.hover(true);
      else if (payload.type === 'leave') handlers.hover(false);
      else if (payload.type === 'drop') {
        handlers.hover(false);
        if (payload.paths.length) handlers.drop(payload.paths);
      }
    })
    .then((fn) => (stopped ? fn() : (unlisten = fn)))
    .catch(() => {});
  return () => {
    stopped = true;
    unlisten?.();
  };
}
