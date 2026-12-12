// The conversation with Claude as the API keeps it, and the rules for adding to it.
//
// The conversation only ever grows: earlier messages are never edited, shortened or reordered.
// Claude's thinking is tied to the exact conversation it was written in, so an edited history
// would throw that thinking away. Old pictures and long conversations are dealt with by the API
// itself (see model.ts), which is allowed to.
import type {
  BetaContentBlock,
  BetaContentBlockParam,
  BetaMessageParam,
  BetaToolResultBlockParam,
  BetaToolUseBlock,
} from '@anthropic-ai/sdk/resources/beta/messages/messages';
import type { ToolOutput } from './types.ts';

/**
 * The blocks of Claude's answer to send back with the next request. Usually all of them, as they
 * came. When another model took over partway (a `fallback` block marks where), what was written
 * before the hand-over goes back without its thinking and tool calls, and the `fallback` block
 * stays where it was, as the API asks.
 */
export function echoable(content: readonly BetaContentBlock[]): BetaContentBlockParam[] {
  const handover = content.findLastIndex((b) => b.type === 'fallback');
  const kept = handover < 0 ? content : content.filter((b, i) => i >= handover || b.type === 'text' || b.type === 'compaction');
  return kept as unknown as BetaContentBlockParam[];
}

/** The tools Claude asked to run in an answer: those after any hand-over to another model. */
export function toolCalls(content: readonly BetaContentBlock[]): BetaToolUseBlock[] {
  const handover = content.findLastIndex((b) => b.type === 'fallback');
  return content.filter((b, i): b is BetaToolUseBlock => i > handover && b.type === 'tool_use');
}

/** A tool's answer, as Claude reads it. */
export function toolResult(id: string, out: ToolOutput): BetaToolResultBlockParam {
  const content: BetaToolResultBlockParam['content'] = [{ type: 'text', text: out.text || '(done)' }];
  for (const image of out.images ?? []) {
    content.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: image.data } });
  }
  return { type: 'tool_result', tool_use_id: id, content, ...(out.error ? { is_error: true } : {}) };
}

/**
 * Answers for tool calls that never ran because the person pressed Stop. Every tool call needs an
 * answer before the conversation can go on.
 */
export function unanswered(messages: readonly BetaMessageParam[]): BetaToolResultBlockParam[] {
  const last = messages.at(-1);
  if (!last || last.role !== 'assistant' || typeof last.content === 'string') return [];
  return (last.content as unknown as BetaContentBlock[])
    .filter((b): b is BetaToolUseBlock => b.type === 'tool_use')
    .map((b) => toolResult(b.id, { text: 'Stopped by the user before this ran.', error: true }));
}

export interface Usage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  requests: number;
}

export const NO_USAGE: Usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, requests: 0 };

/** `total` with one more answer's token counts added. */
export function addUsage(
  total: Usage,
  u: { input_tokens: number; output_tokens: number; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null },
): Usage {
  return {
    input: total.input + u.input_tokens,
    output: total.output + u.output_tokens,
    cacheRead: total.cacheRead + (u.cache_read_input_tokens ?? 0),
    cacheWrite: total.cacheWrite + (u.cache_creation_input_tokens ?? 0),
    requests: total.requests + 1,
  };
}
