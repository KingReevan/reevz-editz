// Run with `npm run test:ui`. The lines are shaped as Claude Code 2.1 printed them in a real run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { limitsText, newStreamState, problemText, readLine } from './claudeStream.ts';

const line = (x: object) => JSON.stringify(x);
const session = '0a76ffb2-c188-4bea-882c-8836d5670108';

test('streams Claude’s words and remembers the conversation', () => {
  const s = newStreamState();
  assert.deepEqual(readLine(s, line({ type: 'system', subtype: 'init', session_id: session, tools: ['mcp__reevz__get_timeline'] })), []);
  assert.equal(s.session, session);
  assert.deepEqual(readLine(s, line({ type: 'system', subtype: 'status', status: 'requesting', session_id: session })), [{ type: 'waiting' }]);
  readLine(s, line({ type: 'stream_event', event: { type: 'message_start', message: { id: 'msg_1' } }, session_id: session }));
  readLine(s, line({ type: 'stream_event', event: { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } } }));
  readLine(s, line({ type: 'stream_event', event: { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Cutting the ' } } }));
  const out = readLine(s, line({ type: 'stream_event', event: { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'pauses.' } } }));
  assert.deepEqual(out, [{ type: 'text', key: 'msg_1:1', text: 'Cutting the pauses.' }]);
  // The whole message comes after; its words were already shown.
  assert.deepEqual(readLine(s, line({ type: 'assistant', message: { id: 'msg_1', content: [{ type: 'text', text: 'Cutting the pauses.' }] } })), []);
  // Empty thinking (Claude Code shows none) adds nothing.
  assert.deepEqual(readLine(s, line({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: '' } } })), []);
});

test('shows a whole message whose words did not stream', () => {
  const s = newStreamState();
  const out = readLine(s, line({ type: 'assistant', message: { id: 'msg_9', content: [{ type: 'tool_use', name: 'x' }, { type: 'text', text: 'Done.' }] } }));
  assert.equal(out.length, 1);
  assert.equal(out[0].type === 'text' && out[0].text, 'Done.');
});

test('reads the result, the use of the plan, and problems', () => {
  const s = newStreamState();
  readLine(
    s,
    line({
      type: 'rate_limit_event',
      rate_limit_info: { status: 'allowed', unifiedWindows: { five_hour: { utilization: 0.28 }, seven_day: { utilization: 0.05 } } },
    }),
  );
  assert.equal(limitsText(s.limits), 'Plan use: 28% of 5 hours, 5% of the week');
  const done = readLine(
    s,
    line({
      type: 'result',
      subtype: 'success',
      is_error: false,
      num_turns: 4,
      session_id: session,
      usage: { input_tokens: 8, output_tokens: 551, cache_read_input_tokens: 5211, cache_creation_input_tokens: 2435 },
    }),
  );
  assert.deepEqual(done, []);
  assert.deepEqual(s.result?.usage, { input: 8, output: 551, cacheRead: 5211, cacheWrite: 2435, requests: 4 });

  const failed = newStreamState();
  const notice = readLine(failed, line({ type: 'result', subtype: 'success', is_error: true, result: 'Not logged in · Please run /login' }));
  assert.equal(notice[0].type, 'notice');
  assert.match(failed.result!.problem!, /isn't signed in/);
  assert.match(problemText({ result: 'Claude AI usage limit reached|1797114600', is_error: true }), /usage limit was reached/);
  assert.doesNotMatch(problemText({ result: 'Claude AI usage limit reached|1797114600' }), /1797114600/);
  assert.match(problemText({ subtype: 'error_max_turns' }), /go on/);
  assert.deepEqual(readLine(newStreamState(), 'not json'), []);
});
