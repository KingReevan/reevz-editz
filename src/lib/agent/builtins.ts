// Tools every assistant has, whatever it edits: showing a plan for approval, asking a question,
// and remembering a preference.
import { assistantSettings } from './settings.svelte';
import type { AgentTool, Answer } from './types';

interface PlanInput {
  summary: string;
  steps: string[];
}

interface AskInput {
  question: string;
  options?: string[];
}

function answerText(a: Answer): string {
  switch (a.choice) {
    case 'yes':
      return 'yes';
    case 'no':
      return 'no';
    case 'option':
      return a.option;
    case 'text':
      return a.text;
  }
}

export const proposePlan: AgentTool<PlanInput> = {
  name: 'propose_plan',
  kind: 'ask',
  description:
    'Show the user what you are going to change and wait for their answer. Give a one-line summary and the concrete steps, ' +
    'with times and clip numbers (for example "Remove 12.4–15.0 s, the repeated sentence"). Returns whether they approved, ' +
    'or what they want instead. When the user approves plans first (the message says so), edit tools only work after an ' +
    'approved plan; once it is approved, carry it out without asking again, and propose a new plan if the work needs to differ from it.',
  input_schema: {
    type: 'object',
    properties: {
      summary: { type: 'string', maxLength: 300, description: 'What the change does, in one line.' },
      steps: { type: 'array', items: { type: 'string', maxLength: 300 }, minItems: 1, maxItems: 30, description: 'Each change, in order.' },
    },
    required: ['summary', 'steps'],
    additionalProperties: false,
  },
  label: () => 'Plan for your approval',
  async run(input, ctx) {
    const a = await ctx.ask({ kind: 'plan', title: input.summary, steps: input.steps, yes: 'Go ahead' });
    if (a.choice === 'yes') {
      ctx.planApproved = true;
      return { text: 'The user approved the plan. Carry it out now.', note: 'Approved' };
    }
    if (a.choice === 'no') return { text: 'The user turned the plan down. Change nothing; ask what they would like instead.', note: 'Turned down' };
    return { text: `The user wants a different plan: ${answerText(a)}`, note: 'Asked for changes' };
  },
};

export const askUser: AgentTool<AskInput> = {
  name: 'ask_user',
  kind: 'ask',
  description:
    'Ask the user a question and wait for the answer. Use it when the request is unclear in a way that looking at the edit ' +
    'or the footage cannot settle. Offer `options` when there are a few likely answers; they can also write their own.',
  input_schema: {
    type: 'object',
    properties: {
      question: { type: 'string', maxLength: 500 },
      options: { type: 'array', items: { type: 'string', maxLength: 120 }, maxItems: 6 },
    },
    required: ['question'],
    additionalProperties: false,
  },
  label: () => 'Question for you',
  async run(input, ctx) {
    const a = await ctx.ask({ kind: 'question', title: input.question, options: input.options });
    return { text: `The user answered: ${answerText(a)}` };
  },
};

export const remember: AgentTool<{ note: string }> = {
  name: 'remember',
  kind: 'other',
  description:
    'Keep a lasting preference the user tells you about how they like their videos edited (for example "keep pauses under ' +
    'half a second", "my intro is always the first 4 seconds"), so you know it in later conversations. Not for facts about ' +
    'one video. The user can see and delete these in Settings.',
  input_schema: {
    type: 'object',
    properties: { note: { type: 'string', minLength: 3, maxLength: 300 } },
    required: ['note'],
    additionalProperties: false,
  },
  label: (i) => `Remembered: ${i.note}`,
  async run(input) {
    if (!assistantSettings.remember(input.note)) {
      return { text: 'Memory is full. Tell the user to delete old notes in Settings › AI assistant.', error: true };
    }
    return { text: 'Saved.' };
  },
};

export const builtinTools: AgentTool[] = [proposePlan, askUser, remember];

/** What Claude is told about the person's preferences, for the start of each message. */
export function memoryText(): string {
  const notes = assistantSettings.memory;
  if (!notes.length) return '';
  return `<memory>\nThe user's lasting preferences (saved with remember):\n${notes.map((n) => `- ${n}`).join('\n')}\n</memory>`;
}
