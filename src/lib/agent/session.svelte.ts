// One conversation with the assistant, as the panel shows it: the person's messages, Claude's
// words, the steps it takes (with the frames it looked at), its questions and plans, and a line
// at the end of each piece of work with Undo. Runs on one of two engines, which send the same
// events: Claude Code on the person's plan (claudeCode.ts), or the Claude API (loop.ts).
//
// A project keeps its chat (`saved`, `restore`): what the panel showed, and Claude's side of the
// conversation, so reopening it carries on where it was.
import type { BetaMessageParam } from '@anthropic-ai/sdk/resources/beta/messages/messages';
import { builtinTools } from './builtins';
import { ClaudeCodeAgent, claudeCodeStatus, type ClaudeCodeStatus } from './claudeCode';
import type { Usage } from './history';
import { Agent, type AgentEvent, type StepStatus } from './loop';
import { claudeModel } from './model';
import { assistantSettings, type Engine } from './settings.svelte';
import { signInStatus, type SignInStatus } from './transport';
import type { AgentTool, Answer, Question } from './types';

export type Item =
  | { kind: 'user'; id: string; text: string }
  | { kind: 'text'; id: string; text: string }
  | { kind: 'update'; id: string; text: string }
  | { kind: 'step'; id: string; tool: string; label: string; status: StepStatus; note?: string; progress?: string; images?: string[] }
  | { kind: 'ask'; id: string; question: Question; answer: string | null; open: boolean }
  | { kind: 'notice'; id: string; tone: 'info' | 'error'; text: string }
  | { kind: 'done'; id: string; changed: boolean; stopped: boolean; usage: Usage; plan?: string; undo: Undo | null };

/**
 * A chat as a project saves it. The panel's items leave out the pictures of frames Claude looked
 * at (they are big) and Undo (the edit's history isn't saved).
 */
export interface SavedChat {
  readonly engine: Engine;
  readonly items: Item[];
  /** Claude Code's conversation, carried on with `--resume`. */
  readonly session?: string | null;
  /** The Claude API's conversation, as sent. */
  readonly messages?: BetaMessageParam[];
}

const KINDS = new Set<Item['kind']>(['user', 'text', 'update', 'step', 'ask', 'notice', 'done']);

/** Takes back one piece of the assistant's work, while it is still the last change. */
export interface Undo {
  can(): boolean;
  run(): void;
}

export interface SessionOptions {
  system: string;
  /** The screen's own tools; the built-in ones (plans, questions, memory) are added. */
  tools: AgentTool[];
  /** Put before each message: the screen's state now. */
  context(askFirst: boolean): string;
  /** Before the work on a message. */
  begin?(): void;
  /** After it: how to take it back, or null when nothing changed. */
  end?(): Undo | null;
}

/** Whether the assistant can reach Claude, and how. */
export interface Connection {
  engine: Engine;
  ready: boolean;
  /** For Claude Code. */
  code?: ClaudeCodeStatus;
  /** For the Claude API. */
  console?: SignInStatus;
}

let counter = 0;
const nextId = (prefix: string) => `${prefix}${++counter}`;

export class AssistantSession {
  items = $state<Item[]>([]);
  running = $state(false);
  /** Claude is thinking or writing (nothing of its answer shown yet). */
  waiting = $state(false);
  connection = $state<Connection | null>(null);

  #o: SessionOptions;
  #agent: Agent | ClaudeCodeAgent;
  /** The engine `#agent` runs on. */
  #engine: Engine;
  /** The question waiting for an answer, if any. */
  #pending = $state.raw<{ id: string; resolve: (a: Answer) => void } | null>(null);
  /** Set by `end`, read when the work is finished. */
  #undo: Undo | null = null;

  constructor(options: SessionOptions) {
    this.#o = options;
    this.#engine = assistantSettings.engine;
    this.#agent = this.#makeAgent();
  }

  #makeAgent() {
    const tools = [...this.#o.tools, ...builtinTools];
    const common = {
      tools,
      context: () => this.#o.context(assistantSettings.askFirst),
      askFirst: () => assistantSettings.askFirst,
      ask: (q: Question, signal: AbortSignal) => this.#ask(q, signal),
      onEvent: (e: AgentEvent) => this.#on(e),
      begin: () => {
        this.#undo = null;
        this.#o.begin?.();
      },
      end: () => {
        this.#undo = this.#o.end?.() ?? null;
      },
    };
    this.#engine = assistantSettings.engine;
    if (this.#engine === 'claudeCode') {
      return new ClaudeCodeAgent({
        ...common,
        system: this.#o.system,
        model: () => assistantSettings.codeModel,
        effort: () => assistantSettings.effort,
      });
    }
    return new Agent({ ...common, model: claudeModel({ system: this.#o.system, tools, effort: () => assistantSettings.effort }) });
  }

  /** Checks whether the chosen engine can reach Claude. */
  async refreshSignIn() {
    const engine = assistantSettings.engine;
    try {
      if (engine === 'claudeCode') {
        const code = await claudeCodeStatus();
        this.connection = { engine, ready: code.installed && code.loggedIn, code };
      } else {
        const api = await signInStatus();
        this.connection = { engine, ready: api.source !== 'none', console: api };
      }
    } catch {
      this.connection = null;
    }
  }

  /** Whether a question is waiting for the person: what they write answers it. */
  get asking() {
    return this.#pending !== null;
  }

  /** Sends what the person wrote: an answer to the open question, or a new request. */
  async send(text: string) {
    const t = text.trim();
    if (!t) return;
    if (this.#pending) return this.answer({ choice: 'text', text: t });
    if (this.running) return;
    // A change of engine in Settings starts a new conversation: neither can carry on the other's.
    if (assistantSettings.engine !== this.#engine) {
      this.#agent = this.#makeAgent();
      if (this.items.length) {
        this.items.push({
          kind: 'notice',
          id: nextId('n'),
          tone: 'info',
          text: `Now using ${this.#engine === 'claudeCode' ? 'Claude Code' : 'the Claude API'}, so this starts a new conversation: it doesn't know what was said above.`,
        });
      }
    }
    this.items.push({ kind: 'user', id: nextId('u'), text: t });
    this.running = true;
    try {
      await this.#agent.send(t);
    } catch (e) {
      this.items.push({ kind: 'notice', id: nextId('n'), tone: 'error', text: e instanceof Error ? e.message : String(e) });
    } finally {
      this.running = false;
      this.waiting = false;
    }
  }

  answer(a: Answer) {
    const pending = this.#pending;
    if (!pending) return;
    this.#pending = null;
    const item = this.items.find((x) => x.id === pending.id);
    if (item?.kind === 'ask') {
      item.open = false;
      item.answer = answerLabel(item.question, a);
    }
    pending.resolve(a);
  }

  stop() {
    this.#agent.stop();
  }

  /** The chat as a project saves it. */
  saved(): SavedChat {
    const items = this.items.map(keepable);
    const a = this.#agent;
    if (a instanceof ClaudeCodeAgent) return { engine: this.#engine, items, session: a.session };
    return { engine: this.#engine, items, messages: a.messages };
  }

  /**
   * Shows a saved chat again. Claude carries on its conversation, unless the engine chosen in
   * Settings has changed since: then the next message starts a new one, and says so.
   */
  restore(chat: SavedChat) {
    if (this.running) return;
    // Their own ids, apart from any the engines hand out from now on.
    this.items = chat.items.filter((x) => x && KINDS.has(x.kind)).map((x, i) => ({ ...keepable(x), id: `saved${i}:${x.id}` }));
    if (chat.engine !== assistantSettings.engine) {
      this.#engine = chat.engine;
      return;
    }
    this.#agent = this.#makeAgent();
    if (this.#agent instanceof ClaudeCodeAgent) this.#agent.resume(chat.session ?? null);
    else this.#agent.messages.push(...(chat.messages ?? []));
  }

  /** Starts over: a new conversation, with nothing of this one sent again. */
  clear() {
    if (this.running) return;
    this.items = [];
    this.#agent = this.#makeAgent();
  }

  #ask(question: Question, signal: AbortSignal): Promise<Answer> {
    const id = nextId('q');
    this.items.push({ kind: 'ask', id, question, answer: null, open: true });
    this.waiting = false;
    return new Promise<Answer>((resolve, reject) => {
      this.#pending = { id, resolve };
      signal.addEventListener(
        'abort',
        () => {
          if (this.#pending?.id !== id) return;
          this.#pending = null;
          const item = this.items.find((x) => x.id === id);
          if (item?.kind === 'ask') {
            item.open = false;
            item.answer = 'Stopped';
          }
          reject(new DOMException('Stopped', 'AbortError'));
        },
        { once: true },
      );
    });
  }

  #on(e: AgentEvent) {
    switch (e.type) {
      case 'waiting':
        this.waiting = true;
        return;
      case 'text':
      case 'update': {
        this.waiting = false;
        const id = `${e.type}:${e.key}`;
        const item = this.items.find((x) => x.id === id);
        if (item && (item.kind === 'text' || item.kind === 'update')) item.text = e.text;
        else this.items.push({ kind: e.type, id, text: e.text });
        return;
      }
      case 'step': {
        this.waiting = false;
        const item = this.items.find((x) => x.id === e.id);
        const next = { kind: 'step' as const, id: e.id, tool: e.tool, label: e.label, status: e.status, note: e.note, progress: e.progress, images: e.images };
        if (item?.kind === 'step') Object.assign(item, next);
        else this.items.push(next);
        return;
      }
      case 'compacted':
        this.items.push({ kind: 'notice', id: nextId('n'), tone: 'info', text: 'The conversation got long, so its older part was summed up to make room.' });
        return;
      case 'notice':
        this.waiting = false;
        this.items.push({ kind: 'notice', id: nextId('n'), tone: e.tone, text: e.text });
        if (e.tone === 'error') void this.refreshSignIn();
        return;
      case 'finished':
        this.waiting = false;
        this.items.push({ kind: 'done', id: nextId('d'), changed: this.#undo !== null, stopped: e.stopped, usage: e.usage, plan: e.plan, undo: this.#undo });
        return;
    }
  }
}

/** Item `x` as it can be saved and shown again later: without frames, Undo, or work still going on. */
function keepable(x: Item): Item {
  switch (x.kind) {
    case 'step':
      return { ...x, images: undefined, progress: undefined, status: x.status === 'running' ? 'stopped' : x.status };
    case 'ask':
      return { ...x, open: false, answer: x.answer ?? 'Not answered' };
    case 'done':
      return { ...x, undo: null };
    default:
      return { ...x };
  }
}

function answerLabel(q: Question, a: Answer): string {
  switch (a.choice) {
    case 'yes':
      return q.yes ?? 'Yes';
    case 'no':
      return q.kind === 'plan' ? 'Not this' : 'No';
    case 'option':
      return a.option;
    case 'text':
      return a.text;
  }
}
