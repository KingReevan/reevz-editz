// The assistant on the person's own Claude plan, through Claude Code (see
// src-tauri/src/assistant/claude_code.rs). Claude Code runs the conversation; the editor's tools
// are offered to it by a small server in the app (mcp.rs) and run here, where the edit is, through
// the same runner as the API engine (runTool.ts). It sends the panel the same events as loop.ts.
import { Channel, invoke } from '@tauri-apps/api/core';
import { NO_USAGE } from './history';
import type { AgentEvent } from './loop';
import { limitsText, newStreamState, readLine } from './claudeStream';
import { runTool, type ToolRun } from './runTool';
import type { AgentTool, Answer, Question, ToolOutput } from './types';
import type { Effort } from './model';

export interface ClaudeCodeStatus {
  installed: boolean;
  version: string | null;
  loggedIn: boolean;
  /** "claude.ai" when signed in with a Claude plan; otherwise a Console account or key, which bills the API. */
  authMethod: string | null;
  /** The plan, such as "team". */
  plan: string | null;
  problem: string | null;
}

export const claudeCodeStatus = () => invoke<ClaudeCodeStatus>('claude_code_status');

/** Added to the system prompt: Claude Code names the editor's tools after the server they come from. */
const TOOL_NAMES = '\n\nYour tools come from the editor and are named mcp__reevz__<name> (mcp__reevz__delete_ranges and so on); this prompt uses the short names.';

export interface ClaudeCodeOptions {
  system: string;
  tools: AgentTool[];
  context(): string;
  askFirst(): boolean;
  ask(question: Question, signal: AbortSignal): Promise<Answer>;
  onEvent(e: AgentEvent): void;
  begin?(): void;
  end?(): void;
  /** A model alias or name; empty for Claude Code's own choice. */
  model(): string;
  effort(): Effort;
}

interface ToolCall {
  call: number;
  name: string;
  arguments: unknown;
}

interface RunEnd {
  exitCode: number | null;
  problem: string | null;
}

function mcpResult(out: ToolOutput) {
  return {
    content: [{ type: 'text', text: out.text }, ...(out.images ?? []).map((img) => ({ type: 'image', data: img.data, mimeType: 'image/jpeg' }))],
    isError: !!out.error,
  };
}

export class ClaudeCodeAgent {
  #o: ClaudeCodeOptions;
  /** Claude Code's conversation, carried on from message to message. */
  #session: string | null = null;
  #controller: AbortController | null = null;
  #job: string | null = null;
  /** The message being worked on, for the tool calls that come in meanwhile. */
  #run: ToolRun | null = null;

  constructor(options: ClaudeCodeOptions) {
    this.#o = options;
  }

  get running() {
    return this.#controller !== null;
  }

  stop() {
    this.#controller?.abort();
    if (this.#job) void invoke('cancel_job', { id: this.#job }).catch(() => {});
  }

  /** Offers the tools, with calls going to this conversation. */
  async #serveTools() {
    const onCall = new Channel<ToolCall>();
    onCall.onmessage = async (c) => {
      const run = this.#run;
      const out: ToolOutput = run
        ? await runTool(this.#o.tools, `cc${c.call}`, c.name, c.arguments ?? {}, run)
        : { text: 'No request is being worked on.', error: true };
      await invoke('assistant_tool_done', { call: c.call, result: mcpResult(out) }).catch(() => {});
    };
    const tools = this.#o.tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.input_schema }));
    await invoke('assistant_tools_serve', { tools, onCall });
  }

  async send(text: string): Promise<void> {
    if (this.#controller) throw new Error('The assistant is still working.');
    const o = this.#o;
    const emit = o.onEvent;
    const controller = new AbortController();
    this.#controller = controller;
    const signal = controller.signal;
    const state = newStreamState();
    state.session = this.#session;
    this.#run = { signal, onEvent: emit, ask: o.ask, askFirst: o.askFirst, plan: { approved: false } };

    o.begin?.();
    emit({ type: 'waiting' });
    try {
      await this.#serveTools();
      const job = crypto.randomUUID();
      this.#job = job;
      const onLine = new Channel<string>();
      onLine.onmessage = (line) => {
        for (const e of readLine(state, line)) emit(e);
      };
      const end = await invoke<RunEnd>('claude_code_run', {
        jobId: job,
        request: {
          prompt: `${o.context()}\n\n${text}`,
          systemPrompt: o.system + TOOL_NAMES,
          sessionId: this.#session,
          model: o.model() || null,
          effort: o.effort(),
        },
        onLine,
      });
      if (!state.result && !signal.aborted) {
        emit({ type: 'notice', tone: 'error', text: `Claude Code stopped without finishing${end.problem ? `: ${end.problem}` : '.'}` });
      }
    } catch (e) {
      if (!signal.aborted) emit({ type: 'notice', tone: 'error', text: errorText(e) });
    } finally {
      // Carried on next time, even after Stop: Claude Code keeps what was said so far.
      if (state.session) this.#session = state.session;
      this.#run = null;
      this.#job = null;
      this.#controller = null;
      o.end?.();
      emit({ type: 'finished', usage: state.result?.usage ?? NO_USAGE, stopped: signal.aborted, plan: limitsText(state.limits) || undefined });
    }
  }
}

function errorText(e: unknown): string {
  if (e && typeof e === 'object' && 'message' in e) return String((e as { message: unknown }).message);
  return typeof e === 'string' ? e : 'Something went wrong.';
}
