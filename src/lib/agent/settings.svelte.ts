// The assistant's settings, kept between runs of the app in this window's storage. No sign-in is
// here: Claude Code keeps its own, and an API key is in Windows Credential Manager (see
// src-tauri/src/assistant/credentials.rs).
import type { Effort } from './model';

/**
 * How the assistant reaches Claude:
 * - claudeCode: through Claude Code on this computer, on the person's Claude plan (Pro, Max, Team…).
 * - console: the Claude API, with a Claude Console sign-in or API key, billed to that Console account.
 */
export type Engine = 'claudeCode' | 'console';

const KEY = 'reevz.assistant';
/** Most notes kept in the assistant's memory, and longest note. */
export const MEMORY_LIMIT = 40;
export const NOTE_LENGTH = 300;

interface Saved {
  engine: Engine;
  /** For Claude Code: a model alias ("opus", "sonnet") or name; empty for its own choice. */
  codeModel: string;
  effort: Effort;
  askFirst: boolean;
  memory: string[];
  speechModel: string;
  speechLanguage: string;
  speechGpu: boolean;
}

const DEFAULTS: Saved = {
  engine: 'claudeCode',
  codeModel: '',
  // Claude Opus 5.5's own default. Higher thinks longer and costs more per request.
  effort: 'medium',
  askFirst: true,
  memory: [],
  speechModel: '',
  speechLanguage: 'auto',
  speechGpu: false,
};

function load(): Saved {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Saved>;
    return { ...DEFAULTS, ...raw, memory: Array.isArray(raw.memory) ? raw.memory.filter((x) => typeof x === 'string') : [] };
  } catch {
    return { ...DEFAULTS };
  }
}

class AssistantSettings {
  #saved = load();
  engine = $state<Engine>(this.#saved.engine === 'console' ? 'console' : 'claudeCode');
  codeModel = $state(this.#saved.codeModel);
  /** How hard Claude thinks before each step. */
  effort = $state<Effort>(this.#saved.effort);
  /** Show a plan and wait for approval before changing the edit. */
  askFirst = $state(this.#saved.askFirst);
  /** Lasting preferences the person told the assistant to keep. */
  memory = $state<string[]>(this.#saved.memory);
  /** A whisper.cpp model file, for hearing speech. Empty: no speech. */
  speechModel = $state(this.#saved.speechModel);
  speechLanguage = $state(this.#saved.speechLanguage);
  speechGpu = $state(this.#saved.speechGpu);

  constructor() {
    $effect.root(() => {
      $effect(() => {
        const saved: Saved = {
          engine: this.engine,
          codeModel: this.codeModel,
          effort: this.effort,
          askFirst: this.askFirst,
          memory: this.memory,
          speechModel: this.speechModel,
          speechLanguage: this.speechLanguage,
          speechGpu: this.speechGpu,
        };
        try {
          localStorage.setItem(KEY, JSON.stringify(saved));
        } catch {
          // Storage blocked: the settings last until the app closes.
        }
      });
    });
  }

  /** Adds a note to the memory. Returns false when it is full. */
  remember(note: string): boolean {
    const text = note.trim().slice(0, NOTE_LENGTH);
    if (!text) return true;
    if (this.memory.includes(text)) return true;
    if (this.memory.length >= MEMORY_LIMIT) return false;
    this.memory = [...this.memory, text];
    return true;
  }

  forget(index: number) {
    this.memory = this.memory.filter((_, i) => i !== index);
  }
}

export const assistantSettings = new AssistantSettings();
