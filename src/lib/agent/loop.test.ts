// Run with `npm run test:ui`. The loop against a stand-in for Claude that answers from a script.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { BetaMessage, BetaMessageParam } from '@anthropic-ai/sdk/resources/beta/messages/messages';
import { echoable, toolCalls, unanswered } from './history.ts';
import { Agent, GarbledToolInput, type AgentEvent, type Model } from './loop.ts';
import { check } from './schema.ts';
import type { AgentTool } from './types.ts';

type Block = Record<string, unknown> & { type: string };

function answer(content: Block[], stop: string): BetaMessage {
  return {
    id: 'msg',
    type: 'message',
    role: 'assistant',
    model: 'claude-opus-5-5',
    content,
    stop_reason: stop,
    usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 3, cache_creation_input_tokens: 0 },
  } as unknown as BetaMessage;
}

const use = (id: string, name: string, input: unknown): Block => ({ type: 'tool_use', id, name, input });
const text = (t: string): Block => ({ type: 'text', text: t });

/** A model that gives `answers` in turn, and keeps a copy of what it was sent each time. */
function scripted(answers: (BetaMessage | Error)[]) {
  const sent: BetaMessageParam[][] = [];
  const model: Model = {
    async send(messages, signal, onStream) {
      sent.push(structuredClone(messages) as BetaMessageParam[]);
      const next = answers.shift();
      if (!next) throw new Error('no more answers');
      if (next instanceof Error) throw next;
      next.content.forEach((b, index) => {
        if (b.type === 'text') onStream({ type: 'text', index, text: b.text });
      });
      if (signal.aborted) throw new Error('aborted');
      return next;
    },
  };
  return { model, sent };
}

function tool(name: string, kind: AgentTool['kind'], run: AgentTool['run']): AgentTool {
  return {
    name,
    kind,
    description: name,
    input_schema: { type: 'object', properties: { at: { type: 'number', minimum: 0 } }, required: ['at'], additionalProperties: false },
    label: (i) => `${name} ${i.at}`,
    run,
  };
}

function agent(model: Model, tools: AgentTool[], over: Partial<ConstructorParameters<typeof Agent>[0]> = {}) {
  const events: AgentEvent[] = [];
  const a = new Agent({
    model,
    tools,
    context: () => '<editor>state</editor>',
    askFirst: () => false,
    ask: async () => ({ choice: 'yes' }),
    onEvent: (e) => events.push(e),
    ...over,
  });
  return { a, events };
}

test('runs the tools Claude asks for and sends their results back', async () => {
  const ran: number[] = [];
  const cut = tool('cut', 'edit', async (i) => (ran.push(i.at), { text: `cut at ${i.at}` }));
  const { model, sent } = scripted([
    answer([text('Cutting.'), use('t1', 'cut', { at: 2 }), use('t2', 'cut', { at: 5 })], 'tool_use'),
    answer([text('Done.')], 'end_turn'),
  ]);
  let begun = 0;
  let ended = 0;
  const { a, events } = agent(model, [cut], { begin: () => begun++, end: () => ended++ });
  await a.send('cut at 2 and 5');

  assert.deepEqual(ran, [2, 5]);
  assert.equal(begun, 1);
  assert.equal(ended, 1);
  // The context goes before the person's words.
  assert.deepEqual(sent[0][0].content, [
    { type: 'text', text: '<editor>state</editor>' },
    { type: 'text', text: 'cut at 2 and 5' },
  ]);
  // Both results, in order, in one message.
  const results = sent[1][2].content as { tool_use_id: string; content: { text: string }[] }[];
  assert.deepEqual(results.map((r) => [r.tool_use_id, r.content[0].text]), [['t1', 'cut at 2'], ['t2', 'cut at 5']]);
  assert.equal(a.messages.length, 4);
  const finished = events.at(-1);
  assert.equal(finished?.type, 'finished');
  assert.equal(finished?.type === 'finished' && finished.usage.requests, 2);
  assert.ok(events.some((e) => e.type === 'step' && e.status === 'done' && e.label === 'cut 5'));
});

test('a bad input is handed back without running the tool', async () => {
  let ran = false;
  const cut = tool('cut', 'edit', async () => ((ran = true), { text: 'ok' }));
  const { model, sent } = scripted([answer([use('t1', 'cut', { at: -1, extra: 1 })], 'tool_use'), answer([text('Sorry.')], 'end_turn')]);
  const { a } = agent(model, [cut]);
  await a.send('cut');
  assert.equal(ran, false);
  const result = (sent[1][2].content as { is_error: boolean; content: { text: string }[] }[])[0];
  assert.equal(result.is_error, true);
  assert.match(result.content[0].text, /INVALID_INPUT/);
});

test('edits wait for an approved plan when the person asks first', async () => {
  const ran: string[] = [];
  const cut = tool('cut', 'edit', async () => (ran.push('cut'), { text: 'ok' }));
  const plan = tool('plan', 'ask', async (_i, ctx) => {
    ctx.planApproved = true;
    return { text: 'approved' };
  });
  const { model, sent } = scripted([
    answer([use('t1', 'cut', { at: 1 })], 'tool_use'),
    answer([use('t2', 'plan', { at: 0 }), use('t3', 'cut', { at: 1 })], 'tool_use'),
    answer([text('Done.')], 'end_turn'),
  ]);
  const { a } = agent(model, [cut, plan], { askFirst: () => true });
  await a.send('cut');
  const first = (sent[1][2].content as { is_error?: boolean; content: { text: string }[] }[])[0];
  assert.equal(first.is_error, true);
  assert.match(first.content[0].text, /propose_plan/);
  assert.deepEqual(ran, ['cut']);
});

test('Stop answers the tool calls that never ran, so the next message can go on', async () => {
  let a!: Agent;
  const slow = tool('slow', 'look', async () => {
    a.stop();
    return { text: 'partial' };
  });
  const { model, sent } = scripted([
    answer([use('t1', 'slow', { at: 1 }), use('t2', 'slow', { at: 2 })], 'tool_use'),
    answer([text('Hi again.')], 'end_turn'),
  ]);
  const made = agent(model, [slow]);
  a = made.a;
  await a.send('look');
  const finished = made.events.at(-1);
  assert.equal(finished?.type === 'finished' && finished.stopped, true);
  // Both calls have answers: the one that ran, and the one stopped before it ran.
  const results = a.messages[2].content as { tool_use_id: string; is_error?: boolean }[];
  assert.deepEqual(results.map((r) => [r.tool_use_id, !!r.is_error]), [['t1', false], ['t2', true]]);
  await a.send('again');
  assert.equal(sent.length, 2);
  assert.equal(a.messages.at(-1)?.role, 'assistant');
});

test('a refusal or a cut-off answer stops without running tools', async () => {
  let ran = false;
  const cut = tool('cut', 'edit', async () => ((ran = true), { text: 'ok' }));
  const { model } = scripted([answer([use('t1', 'cut', { at: 1 })], 'refusal')]);
  const { a, events } = agent(model, [cut]);
  await a.send('cut');
  assert.equal(ran, false);
  assert.ok(events.some((e) => e.type === 'notice' && e.tone === 'error'));
  // The call still gets an answer, so the conversation stays valid.
  assert.equal(a.messages.at(-1)?.role, 'user');

  const cutOff = scripted([answer([use('t1', 'cut', { at: 1 })], 'max_tokens'), answer([text('ok')], 'end_turn')]);
  const b = agent(cutOff.model, [cut]);
  await b.a.send('cut');
  assert.equal(ran, false);
  const result = (cutOff.sent[1][2].content as { is_error: boolean }[])[0];
  assert.equal(result.is_error, true);
});

test('a garbled tool input is asked for again, an API error is reported', async () => {
  const { model, sent } = scripted([new GarbledToolInput('bad json'), answer([text('Fine.')], 'end_turn')]);
  const { a, events } = agent(model, []);
  await a.send('hi');
  assert.equal(sent.length, 2);
  assert.ok(!events.some((e) => e.type === 'notice'));

  const apiError = Object.assign(new Error('x'), { status: 429 });
  const failing = scripted([apiError]);
  const b = agent(failing.model, []);
  await b.a.send('hi');
  assert.ok(b.events.some((e) => e.type === 'notice' && /rate limit/.test(e.text)));
});

test('the step limit ends a run that never finishes', async () => {
  const look = tool('look', 'look', async () => ({ text: 'more' }));
  const answers = Array.from({ length: 5 }, (_, i) => answer([use(`t${i}`, 'look', { at: i })], 'tool_use'));
  const { model } = scripted(answers);
  const { a, events } = agent(model, [look], { maxSteps: 3 });
  await a.send('look forever');
  assert.ok(events.some((e) => e.type === 'notice' && /Stopped after 3 steps/.test(e.text)));
});

test('after a hand-over to another model, only text before it goes back', () => {
  const content = [
    { type: 'thinking', thinking: '', signature: 's' },
    text('Let me'),
    use('old', 'cut', { at: 1 }),
    { type: 'fallback', from: { model: 'a' }, to: { model: 'b' } },
    { type: 'thinking', thinking: '', signature: 't' },
    use('new', 'cut', { at: 2 }),
  ] as never[];
  assert.deepEqual(
    echoable(content).map((b: { type: string }) => b.type),
    ['text', 'fallback', 'thinking', 'tool_use'],
  );
  assert.deepEqual(toolCalls(content).map((c) => c.id), ['new']);
  assert.deepEqual(unanswered([{ role: 'assistant', content: [use('x', 'cut', {})] as never }]).map((r) => r.tool_use_id), ['x']);
});

test('inputs are checked against their schema', () => {
  const schema = {
    type: 'object' as const,
    properties: {
      at: { type: 'number' as const, minimum: 0 },
      ids: { type: 'array' as const, items: { type: 'integer' as const }, maxItems: 2 },
      edge: { type: 'string' as const, enum: ['start', 'end'] },
    },
    required: ['at'],
    additionalProperties: false as const,
  };
  assert.equal(check(schema, { at: 1, ids: [1, 2], edge: 'end' }), null);
  assert.equal(check(schema, { at: 1, ids: null }), null);
  assert.match(check(schema, {})!, /input.at is missing/);
  assert.match(check(schema, { at: '1' })!, /should be a number/);
  assert.match(check(schema, { at: 1, ids: [1.5] })!, /whole number/);
  assert.match(check(schema, { at: 1, ids: [1, 2, 3] })!, /at most 2/);
  assert.match(check(schema, { at: 1, edge: 'middle' })!, /one of/);
  assert.match(check(schema, { at: 1, x: 1 })!, /isn't one of/);
  assert.match(check(schema, 'text')!, /object/);
});
