// The assistant's loop. The person writes a request; Claude answers, often by asking for tools
// (look at frames, cut here); the tools run here and their results go back; and so on until
// Claude answers without asking for a tool, the person presses Stop, or the step limit is hit.
//
// No Svelte in here, so it can be tested with a stand-in for Claude (loop.test.ts). The panel
// follows along through `AgentEvent`s.
import type { BetaMessage, BetaMessageParam } from '@anthropic-ai/sdk/resources/beta/messages/messages';
import { NO_USAGE, addUsage, echoable, toolCalls, toolResult, unanswered, type Usage } from './history.ts';
import { runTool } from './runTool.ts';
import type { AgentTool, Answer, Question } from './types.ts';

/** Requests to Claude for one message from the person, at most. */
export const MAX_STEPS = 40;
/** Times a request is sent again when Claude's tool input came back garbled. */
const GARBLED_RETRIES = 2;

/** What streams in while Claude writes. `index` is the block's place in its answer. */
export type StreamEvent =
  | { type: 'text'; index: number; text: string }
  | { type: 'thinking'; index: number; text: string }
  | { type: 'tool'; index: number; name: string };

/** Claude, or a stand-in for it in tests. */
export interface Model {
  /** Sends the conversation and resolves with Claude's whole answer, streaming it to `onStream`. */
  send(messages: readonly BetaMessageParam[], signal: AbortSignal, onStream: (e: StreamEvent) => void): Promise<BetaMessage>;
}

/** Thrown by `Model.send` when Claude's tool input couldn't be read at all: the request is sent again. */
export class GarbledToolInput extends Error {}

export type StepStatus = 'running' | 'done' | 'error' | 'stopped';

export type AgentEvent =
  /** A request to Claude went out. */
  | { type: 'waiting' }
  /** Claude's words so far in one block of its answer (`key` tells blocks apart). */
  | { type: 'text'; key: string; text: string }
  /** A short progress note Claude writes between tool calls. */
  | { type: 'update'; key: string; text: string }
  | { type: 'step'; id: string; tool: string; label: string; status: StepStatus; note?: string; progress?: string; images?: string[] }
  | { type: 'compacted' }
  | { type: 'notice'; tone: 'info' | 'error'; text: string }
  /** `plan`: how much of the person's Claude plan is used, when it runs on one. */
  | { type: 'finished'; usage: Usage; stopped: boolean; plan?: string };

export interface AgentOptions {
  model: Model;
  tools: AgentTool[];
  /** Put before each message from the person: the state of the editor right now, and anything else Claude should know. */
  context(): string;
  /** Whether edits wait for an approved plan. */
  askFirst(): boolean;
  /** Shows a question and waits for the answer. */
  ask(question: Question, signal: AbortSignal): Promise<Answer>;
  onEvent(e: AgentEvent): void;
  /** Called before and after the work on each message (Edit video makes it one undo step). */
  begin?(): void;
  end?(): void;
  maxSteps?: number;
}

export class Agent {
  /** The conversation, as sent to Claude. Only ever added to. */
  readonly messages: BetaMessageParam[] = [];
  #o: AgentOptions;
  #controller: AbortController | null = null;
  /** Whether the person approved a plan for the message being worked on. */
  #plan = { approved: false };
  #requests = 0;

  constructor(options: AgentOptions) {
    this.#o = options;
  }

  get running() {
    return this.#controller !== null;
  }

  /** Stops the work in progress: the request to Claude, or the tool running. */
  stop() {
    this.#controller?.abort();
  }

  /** Sends a message from the person and works on it until done. */
  async send(text: string): Promise<void> {
    if (this.#controller) throw new Error('The assistant is still working.');
    const controller = new AbortController();
    this.#controller = controller;
    const signal = controller.signal;
    const emit = this.#o.onEvent;
    let usage = NO_USAGE;

    // Tool calls left unanswered by an earlier Stop get their answer first.
    const owed = unanswered(this.messages);
    this.messages.push({
      role: 'user',
      content: [...owed, { type: 'text', text: this.#o.context() }, { type: 'text', text }],
    });
    this.#plan = { approved: false };
    this.#o.begin?.();
    try {
      const limit = this.#o.maxSteps ?? MAX_STEPS;
      for (let step = 0; ; step++) {
        if (step >= limit) {
          emit({ type: 'notice', tone: 'info', text: `Stopped after ${limit} steps. Say "go on" to let it carry on.` });
          break;
        }
        const answer = await this.#request(signal);
        if (!answer) break;
        usage = addUsage(usage, answer.usage);
        this.messages.push({ role: 'assistant', content: echoable(answer.content) });
        if (answer.content.some((b) => b.type === 'compaction')) emit({ type: 'compacted' });

        const calls = toolCalls(answer.content);
        const reason = answer.stop_reason;
        if (reason === 'pause_turn' || reason === 'compaction') continue;
        if (reason === 'refusal') {
          emit({ type: 'notice', tone: 'error', text: "Claude declined this request, so nothing more was done. Try putting it another way." });
          if (calls.length) this.messages.push({ role: 'user', content: calls.map((c) => toolResult(c.id, { text: 'Not run.', error: true })) });
          break;
        }
        if (reason === 'model_context_window_exceeded') {
          emit({ type: 'notice', tone: 'error', text: 'The conversation is too long to go on. Start a new chat.' });
          break;
        }
        if (reason === 'max_tokens' && !calls.length) {
          emit({ type: 'notice', tone: 'info', text: 'The answer was cut off at its length limit. Say "go on" to continue.' });
          break;
        }
        if (!calls.length) break;

        const results = [];
        for (const call of calls) {
          if (signal.aborted) {
            results.push(toolResult(call.id, { text: 'Stopped by the user before this ran.', error: true }));
          } else if (reason === 'max_tokens') {
            // Cut off while writing the tool's input: it may be incomplete, so it isn't run.
            results.push(toolResult(call.id, { text: 'Your answer hit its length limit while writing this input, so it was not run. Send it again, shorter if you can.', error: true }));
          } else {
            results.push(await this.#runTool(call.id, call.name, call.input, signal));
          }
        }
        this.messages.push({ role: 'user', content: results });
        if (signal.aborted) break;
      }
    } finally {
      this.#controller = null;
      this.#o.end?.();
      emit({ type: 'finished', usage, stopped: signal.aborted });
    }
  }

  /** One request to Claude, streamed to the panel. Null when stopped or failed (already reported). */
  async #request(signal: AbortSignal): Promise<BetaMessage | null> {
    const emit = this.#o.onEvent;
    for (let attempt = 0; ; attempt++) {
      const n = ++this.#requests;
      emit({ type: 'waiting' });
      try {
        return await this.#o.model.send(this.messages, signal, (e) => {
          const key = `${n}:${e.index}`;
          if (e.type === 'text') emit({ type: 'text', key, text: e.text });
          else if (e.type === 'thinking' && e.text.trim()) emit({ type: 'update', key, text: e.text });
        });
      } catch (e) {
        if (signal.aborted) return null;
        if (e instanceof GarbledToolInput && attempt < GARBLED_RETRIES) continue;
        emit({ type: 'notice', tone: 'error', text: describeError(e) });
        return null;
      }
    }
  }

  async #runTool(id: string, name: string, input: unknown, signal: AbortSignal) {
    const o = this.#o;
    const out = await runTool(o.tools, id, name, input, { signal, onEvent: o.onEvent, ask: o.ask, askFirst: o.askFirst, plan: this.#plan });
    return toolResult(id, out);
  }
}

/** Words for the person about something that went wrong. */
export function describeError(e: unknown): string {
  if (e && typeof e === 'object') {
    const err = e as { status?: number; message?: string; error?: { error?: { message?: string } } };
    const apiMessage = err.error?.error?.message;
    if (err.status === 401) return `Claude didn't accept the sign-in. ${apiMessage ?? ''} Check Settings › AI assistant.`.trim();
    if (err.status === 429) return 'Claude is busy or the rate limit was reached. Wait a minute, then try again.';
    if (err.status === 529 || err.status === 503) return 'Claude is overloaded right now. Try again in a moment.';
    if (err.status && apiMessage) return `Claude answered with an error (${err.status}): ${apiMessage}`;
    if (err.message) return err.message;
  }
  return typeof e === 'string' ? e : 'Something went wrong.';
}
