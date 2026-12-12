// Reads what Claude Code prints with `--output-format stream-json`, one JSON message per line,
// and turns it into the panel's events (loop.ts's AgentEvent). No Svelte or Tauri here, so it
// is tested with lines Claude Code really printed (claudeStream.test.ts).
//
// Claude's words stream in as `stream_event`s (`--include-partial-messages`); the editor's tool
// calls don't need reading here, because they arrive at the editor itself (see claudeCode.ts).
import type { Usage } from './history.ts';
import type { AgentEvent } from './loop.ts';

export interface PlanLimits {
  /** Share of the plan's 5-hour and weekly allowance used, 0–1, as Claude Code last reported. */
  fiveHour: number | null;
  week: number | null;
}

export interface RunResult {
  ok: boolean;
  usage: Usage;
  /** Claude Code's words when it stopped with a problem. */
  problem: string | null;
}

export interface StreamState {
  /** The conversation, to carry on with the next message. */
  session: string | null;
  /** The message being streamed. */
  message: string | null;
  /** Each block's words so far, by message and block. */
  blocks: Map<string, string>;
  /** Messages whose words came in as they were written. */
  streamed: Set<string>;
  limits: PlanLimits | null;
  result: RunResult | null;
}

export const newStreamState = (): StreamState => ({ session: null, message: null, blocks: new Map(), streamed: new Set(), limits: null, result: null });

type Json = Record<string, any>;

/** The panel's events for one line Claude Code printed (none for lines it doesn't need). */
export function readLine(state: StreamState, line: string): AgentEvent[] {
  let m: Json;
  try {
    m = JSON.parse(line);
  } catch {
    return [];
  }
  if (!m || typeof m !== 'object') return [];
  if (typeof m.session_id === 'string') state.session = m.session_id;

  switch (m.type) {
    case 'system':
      if (m.subtype === 'status' && m.status === 'requesting') return [{ type: 'waiting' }];
      if (m.subtype === 'compact_boundary') return [{ type: 'compacted' }];
      return [];

    case 'stream_event': {
      const e: Json = m.event ?? {};
      if (e.type === 'message_start') {
        state.message = e.message?.id ?? null;
        return [];
      }
      if (e.type !== 'content_block_delta' || !state.message) return [];
      const key = `${state.message}:${e.index}`;
      const d: Json = e.delta ?? {};
      if (d.type === 'text_delta' && typeof d.text === 'string') {
        state.streamed.add(state.message);
        const text = (state.blocks.get(key) ?? '') + d.text;
        state.blocks.set(key, text);
        return [{ type: 'text', key, text }];
      }
      if (d.type === 'thinking_delta' && typeof d.thinking === 'string' && d.thinking) {
        const text = (state.blocks.get(key) ?? '') + d.thinking;
        state.blocks.set(key, text);
        return text.trim() ? [{ type: 'update', key, text }] : [];
      }
      return [];
    }

    case 'assistant': {
      // The whole message. Its words were already shown if they streamed in; if not, show them now.
      const msg: Json = m.message ?? {};
      if (!msg.id || state.streamed.has(msg.id)) return [];
      const out: AgentEvent[] = [];
      (msg.content ?? []).forEach((b: Json, i: number) => {
        if (b.type === 'text' && b.text) {
          const key = `${msg.id}:whole:${i}:${state.blocks.size}`;
          state.blocks.set(key, b.text);
          out.push({ type: 'text', key, text: b.text });
        }
      });
      return out;
    }

    case 'rate_limit_event': {
      const w: Json = m.rate_limit_info?.unifiedWindows ?? {};
      const share = (x: Json | undefined) => (typeof x?.utilization === 'number' ? x.utilization : null);
      state.limits = { fiveHour: share(w.five_hour), week: share(w.seven_day) };
      return [];
    }

    case 'result': {
      const u: Json = m.usage ?? {};
      const usage: Usage = {
        input: u.input_tokens ?? 0,
        output: u.output_tokens ?? 0,
        cacheRead: u.cache_read_input_tokens ?? 0,
        cacheWrite: u.cache_creation_input_tokens ?? 0,
        requests: m.num_turns ?? 0,
      };
      const ok = m.subtype === 'success' && !m.is_error;
      state.result = { ok, usage, problem: ok ? null : problemText(m) };
      return ok ? [] : [{ type: 'notice', tone: 'error', text: state.result.problem! }];
    }

    default:
      return [];
  }
}

/** Words for the person about a run that ended with a problem. */
export function problemText(m: Json): string {
  const said = [typeof m.result === 'string' ? m.result : '', ...(Array.isArray(m.errors) ? m.errors.map(String) : [])].join(' ').trim();
  if (/\/login|not logged in|log in|invalid api key|oauth/i.test(said)) {
    return "Claude Code isn't signed in. Open a terminal, run claude, and type /login to sign in with your Claude account. Then send your request again.";
  }
  if (/usage limit|hit your limit|rate.?limit/i.test(said)) {
    return `Your Claude plan's usage limit was reached, so Claude Code stopped. ${said.replace(/\|\d+$/, '').trim()}`.trim();
  }
  if (m.subtype === 'error_max_turns') return 'It took too many steps and stopped. Say "go on" to let it carry on.';
  if (m.subtype === 'error_max_budget_usd') return 'It reached its spending limit and stopped.';
  return said ? `Claude Code stopped with a problem: ${said}` : 'Claude Code stopped with a problem.';
}

/** The plan's use as one line for the panel, such as "Plan use: 28% of 5 hours, 5% of the week". */
export function limitsText(l: PlanLimits | null): string {
  if (!l) return '';
  const parts = [
    l.fiveHour !== null ? `${Math.round(l.fiveHour * 100)}% of 5 hours` : '',
    l.week !== null ? `${Math.round(l.week * 100)}% of the week` : '',
  ].filter(Boolean);
  return parts.length ? `Plan use: ${parts.join(', ')}` : '';
}
