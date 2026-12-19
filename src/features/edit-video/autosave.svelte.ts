// Saves the open project as it changes, so closing the app (or opening another project) never
// loses work. The screen says what changed (`touch`); a moment later, whatever differs from what
// was last saved goes to the projects' database in one write. The edit and the chat are saved
// within half a second of a change, even while it goes on (a long drag); the view (playhead,
// zoom), which changes all the time, a little later. A picture of the edit for the projects
// grid follows a few seconds after the edit settles.
import { errorMessage } from '$lib/core/errors';
import { saveProject, setProjectThumbnail, type ProjectChanges, type ProjectSummary } from '$lib/projects/api';

export type Part = 'edit' | 'view' | 'chat';

/** Where the project's parts come from, as saved text. */
export interface Sources {
  edit(): string;
  view(): string;
  chat(): string;
  /** The numbers the grid shows, saved with the edit. */
  stats(): NonNullable<ProjectChanges['stats']>;
  /** A picture of the edit for the grid, or null when there is nothing to show. */
  thumbnail(): Promise<Blob | null>;
}

/** How long after a change each part is saved, in milliseconds. */
const DELAY: Record<Part, number> = { edit: 500, chat: 300, view: 1500 };
/** How long after the edit settles its picture is made. */
const THUMBNAIL_DELAY = 2500;
/** The longest wait for a picture when closing. */
const THUMBNAIL_LIMIT = 2500;

export class Autosave {
  /** What the header shows. */
  state = $state<'saved' | 'saving' | 'failed'>('saved');
  /** Why the last save failed. */
  problem = $state<string | null>(null);

  readonly #id: number;
  readonly #src: Sources;
  readonly #onSaved: (p: ProjectSummary) => void;
  /** What was last saved of each part. */
  #last: Record<Part, string> = { edit: '', view: '', chat: '' };
  #dirty = new Set<Part>();
  #timer: ReturnType<typeof setTimeout> | undefined;
  #due = Infinity;
  /** The save going on, if any. Saves never overlap. */
  #saving: Promise<void> = Promise.resolve();
  /** Nothing is saved until the project has opened (`baseline`): an editor still opening, or
   * one that couldn't read the project, would save its empty state over it. */
  #ready = false;
  #stopped = false;
  /** The edit the grid's picture shows ('' before any). */
  #pictured = '';
  #thumbTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(id: number, sources: Sources, onSaved: (p: ProjectSummary) => void) {
    this.#id = id;
    this.#src = sources;
    this.#onSaved = onSaved;
  }

  /**
   * Takes what the project shows now as saved: called once it has opened, so opening a project
   * doesn't count as changing it. `pictured`: whether the grid has a picture of it already.
   */
  baseline(pictured: boolean) {
    this.#ready = true;
    this.#last = { edit: this.#src.edit(), view: this.#src.view(), chat: this.#src.chat() };
    this.#pictured = pictured ? this.#last.edit : '';
    if (!pictured) this.#schedulePicture();
  }

  /** Part `part` may have changed: it is saved within its delay, with anything else changed by then. */
  touch(part: Part) {
    if (this.#stopped || !this.#ready) return;
    this.#dirty.add(part);
    const due = Date.now() + DELAY[part];
    if (this.#timer !== undefined && this.#due <= due) return;
    clearTimeout(this.#timer);
    this.#due = due;
    this.#timer = setTimeout(() => void this.#save(), DELAY[part]);
  }

  /** Saves everything now, and the grid's picture if the edit changed since it was made. */
  async flush() {
    if (this.#stopped || !this.#ready) return;
    this.#dirty.add('edit').add('view').add('chat');
    await this.#save();
    if (this.#pictured !== this.#last.edit) {
      clearTimeout(this.#thumbTimer);
      await Promise.race([this.#picture(), new Promise((done) => setTimeout(done, THUMBNAIL_LIMIT))]);
    }
  }

  /** Stops saving, for good (the project was deleted). */
  stop() {
    this.#stopped = true;
    clearTimeout(this.#timer);
    clearTimeout(this.#thumbTimer);
  }

  #save(): Promise<void> {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#due = Infinity;
    this.#saving = this.#saving.then(() => this.#write());
    return this.#saving;
  }

  async #write() {
    if (this.#stopped || !this.#dirty.size) return;
    const parts = [...this.#dirty];
    this.#dirty.clear();
    const changes: ProjectChanges = {};
    const texts: Partial<Record<Part, string>> = {};
    for (const part of parts) {
      const text = this.#src[part]();
      if (text !== this.#last[part]) changes[part] = texts[part] = text;
    }
    if (changes.edit !== undefined) changes.stats = this.#src.stats();
    if (!Object.keys(changes).length) return;
    this.state = 'saving';
    try {
      const saved = await saveProject(this.#id, changes);
      Object.assign(this.#last, texts);
      this.state = 'saved';
      this.problem = null;
      this.#onSaved(saved);
      if (texts.edit !== undefined) this.#schedulePicture();
    } catch (e) {
      // Tried again with the next change, or when the project closes.
      for (const part of Object.keys(texts) as Part[]) this.#dirty.add(part);
      this.state = 'failed';
      this.problem = errorMessage(e);
    }
  }

  #schedulePicture() {
    clearTimeout(this.#thumbTimer);
    this.#thumbTimer = setTimeout(() => void this.#picture(), THUMBNAIL_DELAY);
  }

  async #picture() {
    if (this.#stopped) return;
    const edit = this.#last.edit;
    try {
      const jpeg = await this.#src.thumbnail();
      if (!jpeg || this.#stopped) return;
      this.#onSaved(await setProjectThumbnail(this.#id, jpeg));
      this.#pictured = edit;
    } catch {
      // The grid shows the older picture, or none; the next change tries again.
    }
  }
}
