// Run with `npm run test:ui`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { MediaInfo } from '$lib/core/media';
import type { Graphic } from './graphic.ts';
import { chatText, editText, readChat, readEdit, readView, statsOf, viewText, type Edit } from './project.ts';
import { PRESETS, TEXT_SOURCE } from './text.ts';

const info = (path: string, kind: MediaInfo['kind'] = 'video'): MediaInfo => ({
  path,
  name: path.split('/').pop()!,
  kind,
  duration: kind === 'image' ? 0 : 60,
  width: 1920,
  height: 1080,
  rotation: 0,
  fps: 30,
  videoCodec: 'h264',
  hasAudio: kind !== 'image',
  sizeBytes: 1000,
});

const timer: Graphic = { name: 'Timer', svg: '<svg viewBox="0 0 10 5"><text>{timer}</text></svg>', width: 10, height: 5, timer: { mode: 'down', from: 10, format: 'm:ss' } };

const edit: Edit = {
  format: { width: 1920, height: 1080, fps: 30 },
  media: [
    { id: 1, info: info('C:/clips/a b.mp4') },
    { id: 2, info: { ...info('', 'image'), name: 'Timer' }, graphic: timer, place: { x: 0.4, y: -0.4, scale: 0.2, opacity: 1 } },
  ],
  clips: [
    { id: 1, track: 'V1', source: 1, start: 0, end: 300, at: 0 },
    { id: 2, track: 'A1', source: 1, start: 0, end: 300, at: 0, volume: 0.5 },
    // A countdown cut in two: both halves draw the same graphic.
    { id: 5, track: 'V2', source: 2, start: 0, end: 150, at: 30, graphic: timer, fadeIn: 15 },
    { id: 6, track: 'V2', source: 2, start: 150, end: 300, at: 180, graphic: timer, look: { x: 0.4, y: -0.4, scale: 0.2, opacity: 0.8 } },
    // A text clip: no file, its words and style.
    { id: 7, track: 'V2', source: TEXT_SOURCE, start: 0, end: 150, at: 400, look: PRESETS[0].look, text: PRESETS[0].style },
  ],
  tracks: { video: [{ off: false, locked: false }, { off: true, locked: false }], audio: [{ off: false, locked: true }] },
  markIn: 30,
  markOut: null,
  nextClip: 8,
  nextMedia: 3,
};

test('an edit comes back as it was saved', () => {
  const text = editText(edit);
  const back = readEdit(text)!;
  assert.deepEqual(back, edit);
  // A graphic shared by clips is written once, and shared again when read.
  assert.equal(text.split('{timer}').length - 1, 1);
  assert.equal(back.clips[2].graphic, back.clips[3].graphic);
  assert.equal(back.media[1].graphic, back.clips[2].graphic);
  assert.equal(back.clips[0].graphic, undefined);
  assert.ok(!('graphic' in back.clips[0]), 'no empty keys');
  assert.deepEqual(back.clips[4].text, PRESETS[0].style);
});

test('a new project has no edit, and a damaged one says so', () => {
  assert.equal(readEdit(''), null);
  assert.throws(() => readEdit('{"oops"'));
  assert.throws(() => readEdit('[]'), /damaged/);
  assert.throws(() => readEdit('{"version":99}'), /newer Reevz Editz/);
  assert.throws(() => readEdit('{"version":1,"clips":[]}'), /damaged/);
});

test('reading an edit drops what makes no sense, and never reuses numbers', () => {
  const d = JSON.parse(editText(edit));
  d.clips.push({ id: 9, track: 'V1', source: 42, start: 0, end: 10, at: 0 }); // its file isn't there
  d.nextClip = 2;
  d.nextMedia = 'x';
  d.markOut = -4;
  d.tracks = {};
  const back = readEdit(JSON.stringify(d))!;
  assert.equal(back.clips.length, 5);
  assert.equal(back.nextClip, 8);
  assert.equal(back.nextMedia, 3);
  assert.equal(back.markOut, null);
  assert.deepEqual(back.tracks, { video: [{ off: false, locked: false }], audio: [{ off: false, locked: false }] });
});

test('the view comes back, and a bad one falls back to the default', () => {
  const v = { playhead: 12.5, zoom: 240, fitted: false, scroll: 3000, tool: 'blade', snapping: false, side: 'assistant' } as const;
  assert.deepEqual(readView(viewText(v)), v);
  assert.equal(readView(''), null);
  assert.deepEqual(readView('{"playhead":-3,"tool":"hammer","zoom":"big"}'), {
    playhead: 0,
    zoom: 0,
    fitted: true,
    scroll: 0,
    tool: 'select',
    snapping: true,
    side: 'edit',
  });
});

test('the grid shows a project’s length, size and clips', () => {
  assert.deepEqual(statsOf(edit, 10), { duration: 10, width: 1920, height: 1080, clips: 5 });
});

test('a chat comes back with Claude Code’s conversation, or the API’s', () => {
  const items = [
    { kind: 'user', id: 'u1', text: 'Cut the pauses' },
    { kind: 'text', id: 'text:m1:0', text: 'Done.' },
  ] as const;
  const code = readChat(chatText({ engine: 'claudeCode', items: [...items], session: 'abc' }))!;
  assert.deepEqual(code, { engine: 'claudeCode', items, session: 'abc', messages: undefined });
  const api = readChat(chatText({ engine: 'console', items: [], messages: [{ role: 'user', content: 'hi' }] }))!;
  assert.deepEqual(api.messages, [{ role: 'user', content: 'hi' }]);
  assert.equal(api.session, null);
  assert.equal(readChat(''), null);
  assert.equal(readChat('{"version":1,"engine":"other","items":[]}'), null);
  assert.equal(readChat('{"version":9,"engine":"console","items":[]}'), null);
});
