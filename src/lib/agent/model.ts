// Claude, as the loop talks to it: one streamed request to the Messages API per step.
//
// What every request carries, and why:
// - the same system prompt and tools from the first request to the last, with prompt caching
//   on, so each step pays full price only for what is new since the last one;
// - context management: once the conversation is long, the API clears the oldest tool results
//   (mostly pictures of frames) and, much later, sums the conversation up. Both happen on the
//   API's side, which keeps Claude's thinking valid; the history here is never edited;
// - adaptive thinking, with the short notes Claude writes between tool calls sent back as text
//   for the panel ("updates");
// - server-side fallback: if Claude declines a request, the API retries it on another model.
import Anthropic from '@anthropic-ai/sdk';
import type {
  BetaContextManagementConfig,
  BetaMessage,
  BetaMessageParam,
  BetaTool,
} from '@anthropic-ai/sdk/resources/beta/messages/messages';
import { GarbledToolInput, type Model, type StreamEvent } from './loop.ts';
import { claude } from './transport.ts';
import type { AgentTool } from './types.ts';

export const MODEL = 'claude-opus-5-5';
export type Effort = 'low' | 'medium' | 'high' | 'xhigh';

const BETAS = [
  'context-management-2025-06-27',
  'compact-2026-01-12',
  'server-side-fallback-2026-07-01',
  'thinking-display-updates-2026-08-18',
];

/** Room for thinking plus the answer, per request. */
const MAX_TOKENS = 32_000;

const CONTEXT: BetaContextManagementConfig = {
  edits: [
    {
      // Old pictures and long tool results are the bulk of a conversation about video. Past
      // 80K tokens, the oldest are cleared (in steps of at least 20K, so the cache isn't broken
      // for a few tokens), keeping the last 6 and never the person's answers.
      type: 'clear_tool_uses_20250919',
      trigger: { type: 'input_tokens', value: 80_000 },
      keep: { type: 'tool_uses', value: 6 },
      clear_at_least: { type: 'input_tokens', value: 20_000 },
      exclude_tools: ['propose_plan', 'ask_user', 'remember'],
    },
    {
      // A very long conversation is summed up and goes on from the summary.
      type: 'compact_20260112',
      trigger: { type: 'input_tokens', value: 160_000 },
      instructions:
        'Summarize this editing session inside <summary></summary> tags so the work can continue: what the user asked for, ' +
        'what has been changed in the edit (with times and clip numbers), what was found by looking at the footage, what the ' +
        'user approved or turned down, and what is left to do. Do not call any tools while writing this summary; respond with text only.',
    },
  ],
};

export interface ModelOptions {
  system: string;
  tools: readonly AgentTool[];
  effort(): Effort;
}

/** Claude Opus 5.5 through the Messages API. */
export function claudeModel(o: ModelOptions): Model {
  // Fixed for the whole conversation: changing the tools partway would throw away Claude's thinking.
  const tools: BetaTool[] = o.tools.map((t) => ({
    name: t.name,
    description: t.description,
    input_schema: t.input_schema as BetaTool['input_schema'],
    // Inputs stream as they are written; the loop checks each one before running it.
    eager_input_streaming: true,
  }));

  return {
    async send(messages: readonly BetaMessageParam[], signal: AbortSignal, onStream: (e: StreamEvent) => void): Promise<BetaMessage> {
      const stream = claude().beta.messages.stream(
        {
          model: MODEL,
          max_tokens: MAX_TOKENS,
          system: o.system,
          tools,
          messages: messages as BetaMessageParam[],
          thinking: { type: 'adaptive', display: 'updates' },
          output_config: { effort: o.effort() },
          cache_control: { type: 'ephemeral' },
          context_management: CONTEXT,
          fallbacks: 'default',
          betas: BETAS,
        },
        { signal },
      );
      stream.on('streamEvent', (event, snapshot) => {
        if (event.type === 'content_block_start' && event.content_block.type === 'tool_use') {
          onStream({ type: 'tool', index: event.index, name: event.content_block.name });
        } else if (event.type === 'content_block_delta') {
          const block = snapshot.content[event.index];
          if (block?.type === 'text') onStream({ type: 'text', index: event.index, text: block.text });
          else if (block?.type === 'thinking') onStream({ type: 'thinking', index: event.index, text: block.thinking });
        }
      });
      try {
        return await stream.finalMessage();
      } catch (e) {
        // Only this error means a tool input couldn't be read; API errors go on as they are.
        if (e instanceof Anthropic.AnthropicError && !(e instanceof Anthropic.APIError) && /Unable to parse tool parameter JSON/.test(e.message)) {
          throw new GarbledToolInput(e.message);
        }
        throw e;
      }
    },
  };
}
