// The person's projects, for the whole app: the list the projects grid shows (the latest first),
// and the one open in the editor. The editor saves its project as it changes (see
// src/features/edit-video/autosave.svelte.ts) and tells this list, so the grid is always current.
import { errorMessage } from '$lib/core/errors';
import {
  createProject,
  deleteProject,
  duplicateProject,
  listProjects,
  openProject,
  projectThumbnail,
  renameProject,
  type ProjectData,
  type ProjectSummary,
} from './api';

/** What the app needs from the editor that has a project open. */
export interface OpenEditor {
  /** Saves whatever isn't saved yet. */
  flush(): Promise<void>;
  /** Why it shouldn't be closed now (an export, the assistant at work), or null. */
  busy(): string | null;
  /** Stops saving: its project was deleted. */
  discard(): void;
}

export type Screen = 'home' | 'editor';

class Projects {
  /** Every project, the latest first. */
  list = $state.raw<ProjectSummary[]>([]);
  /** False until the list has been read once. */
  loaded = $state(false);
  /** Why the list couldn't be read. */
  error = $state<string | null>(null);
  /** The project open in the editor, as it was opened. */
  open = $state.raw<ProjectData | null>(null);
  /** Shows a screen of the app; the app shell sets this. */
  show: (screen: Screen) => void = () => {};

  #editor: OpenEditor | null = null;
  /** Files to import into the project being opened (dropped on the projects grid). */
  #pending: string[] = [];
  /** Pictures for the grid, by project: when each was made, and its address once read. */
  #thumbs = new Map<number, { at: number; url: Promise<string | null> }>();

  async refresh() {
    try {
      this.list = await listProjects();
      this.error = null;
    } catch (e) {
      this.error = errorMessage(e);
    }
    this.loaded = true;
  }

  summary(id: number): ProjectSummary | undefined {
    return this.list.find((p) => p.id === id);
  }

  /** Puts `p` in the list as it is now, keeping the latest first. */
  upsert(p: ProjectSummary) {
    const rest = this.list.filter((x) => x.id !== p.id);
    this.list = [...rest, p].sort((a, b) => b.updatedAt - a.updatedAt || b.id - a.id);
  }

  /** The editor showing the open project registers here. Returns the way to let go. */
  attach(editor: OpenEditor): () => void {
    this.#editor = editor;
    return () => {
      if (this.#editor === editor) this.#editor = null;
    };
  }

  /** The files to import into the project just opened (once). */
  takePending(): string[] {
    const files = this.#pending;
    this.#pending = [];
    return files;
  }

  /** Starts a new project and opens it, with `files` in it. Returns a problem to show, or null. */
  async create(files: string[] = []): Promise<string | null> {
    const busy = this.#busy();
    if (busy) return busy;
    try {
      const p = await createProject();
      this.upsert(p);
      return await this.#open(p.id, files);
    } catch (e) {
      return errorMessage(e);
    }
  }

  /** Opens project `id` in the editor (or shows it, when it's already open). Returns a problem to show, or null. */
  async openById(id: number): Promise<string | null> {
    if (this.open?.id === id) {
      this.show('editor');
      return null;
    }
    const busy = this.#busy();
    if (busy) return busy;
    try {
      return await this.#open(id, []);
    } catch (e) {
      return errorMessage(e);
    }
  }

  async #open(id: number, files: string[]): Promise<null> {
    await this.flush();
    const data = await openProject(id);
    this.#pending = files;
    this.open = data;
    this.show('editor');
    return null;
  }

  /** Why the open project can't be closed for another one now, or null. */
  #busy(): string | null {
    const why = this.#editor?.busy();
    return why && this.open ? `${this.open.name}: ${why}` : null;
  }

  /** Saves the open project now. */
  async flush() {
    await this.#editor?.flush();
  }

  async rename(id: number, name: string): Promise<string | null> {
    try {
      this.upsert(await renameProject(id, name));
      return null;
    } catch (e) {
      return errorMessage(e);
    }
  }

  async duplicate(id: number): Promise<string | null> {
    try {
      // A copy of the open project has what's on screen now.
      if (this.open?.id === id) await this.flush();
      this.upsert(await duplicateProject(id));
      return null;
    } catch (e) {
      return errorMessage(e);
    }
  }

  async remove(id: number): Promise<string | null> {
    if (this.open?.id === id) {
      const busy = this.#busy();
      if (busy) return busy;
      this.#editor?.discard();
      this.open = null;
    }
    try {
      await deleteProject(id);
      this.list = this.list.filter((p) => p.id !== id);
      this.#forgetThumb(id);
      return null;
    } catch (e) {
      return errorMessage(e);
    }
  }

  /** The address of project `p`'s picture, or null when it has none. Read once per picture. */
  thumbnail(p: ProjectSummary): Promise<string | null> {
    if (!p.thumbnailAt) return Promise.resolve(null);
    const known = this.#thumbs.get(p.id);
    if (known && known.at === p.thumbnailAt) return known.url;
    this.#forgetThumb(p.id);
    const url = projectThumbnail(p.id)
      .then((blob) => (blob ? URL.createObjectURL(blob) : null))
      .catch(() => null);
    this.#thumbs.set(p.id, { at: p.thumbnailAt, url });
    return url;
  }

  #forgetThumb(id: number) {
    const known = this.#thumbs.get(id);
    this.#thumbs.delete(id);
    // Later, so a picture still on screen finishes drawing first.
    known?.url.then((url) => url && setTimeout(() => URL.revokeObjectURL(url), 5000));
  }
}

export const projects = new Projects();
