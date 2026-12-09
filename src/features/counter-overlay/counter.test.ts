// Run with `npm run test:ui` (Node's own test runner; Node reads the TypeScript directly).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_LOOK,
  addMark,
  badgeSize,
  cleanLook,
  cleanMarks,
  countAt,
  frameStart,
  lastMarkBy,
  markBeside,
  place,
  positionFor,
  spot,
  unionBox,
} from './counter.ts';

const F = 1 / 30;

test('a count shows from its own frame, as the export does', () => {
  const marks = [1, 61 / 30, 4];
  assert.equal(countAt(marks, 0, F), 0);
  assert.equal(countAt(marks, 29 / 30, F), 0);
  assert.equal(countAt(marks, 30 / 30, F), 1);
  assert.equal(countAt(marks, 60 / 30, F), 1);
  assert.equal(countAt(marks, 61 / 30, F), 2);
  // A frame time read a hair early or late still counts on the same frame.
  assert.equal(countAt(marks, 61 / 30 - 1e-6, F), 2);
  assert.equal(countAt(marks, 4.0001, F), 3);
  assert.equal(countAt([], 10, F), 0);
});

test('marks stay in order, one a frame', () => {
  let marks = addMark([], 2, F)!;
  marks = addMark(marks, 1, F)!;
  marks = addMark(marks, 3, F)!;
  assert.deepEqual(marks, [1, 2, 3]);
  assert.equal(addMark(marks, 2 + F / 3, F), null);
  assert.deepEqual(addMark(marks, 2 + F, F), [1, 2, 2 + F, 3]);
  assert.equal(addMark(marks, -1, F), null);
  assert.equal(addMark(marks, NaN, F), null);
});

test('finding marks near the playhead', () => {
  const marks = [1, 2, 3];
  assert.equal(lastMarkBy(marks, 2, F), 1);
  assert.equal(lastMarkBy(marks, 2.5, F), 1);
  assert.equal(lastMarkBy(marks, 0.5, F), -1);
  assert.equal(markBeside(marks, 2, F, 1), 3);
  assert.equal(markBeside(marks, 2, F, -1), 1);
  assert.equal(markBeside(marks, 3, F, 1), null);
  assert.equal(markBeside(marks, 1, F, -1), null);
});

test('times snap to the frame showing', () => {
  assert.equal(frameStart(4.05, 30), 121 / 30);
  assert.equal(frameStart(121 / 30, 30), 121 / 30);
  assert.equal(frameStart(0.01, 30), 0);
});

test('kept marks are cleaned', () => {
  assert.deepEqual(cleanMarks([3, 1, 'x', -1, 99, 1.001, 2], 10, F), [1, 2, 3]);
  assert.deepEqual(cleanMarks(null, 10, F), []);
});

test('looks from storage are fixed up', () => {
  assert.deepEqual(cleanLook(null), DEFAULT_LOOK);
  const l = cleanLook({ label: 'juggles', startAt: -3, size: 500, style: 'neon' as never, x: 2, y: NaN });
  assert.deepEqual(l, { label: 'juggles', startAt: 0, size: 30, style: 'dark', x: 1, y: DEFAULT_LOOK.y });
  assert.equal(cleanLook({ startAt: 12.6 }).startAt, 13);
});

test('the counter stays in the picture and grows away from its edge', () => {
  // Against the right edge: a wider number moves its left side, not its right.
  const narrow = place({ x: 1, y: 0 }, 100, 50, 1920, 1080);
  const wide = place({ x: 1, y: 0 }, 160, 50, 1920, 1080);
  assert.equal(narrow.left + narrow.width, 1920);
  assert.equal(wide.left + wide.width, 1920);
  // In the middle it grows both ways.
  const mid = place({ x: 0.5, y: 0.5 }, 100, 50, 1920, 1080);
  assert.equal(mid.left + mid.width / 2, 960);
  assert.equal(mid.top + mid.height / 2, 540);
  // positionFor undoes place, and keeps it inside.
  assert.deepEqual(positionFor(mid.left, mid.top, 100, 50, 1920, 1080), { x: 0.5, y: 0.5 });
  assert.deepEqual(positionFor(-50, 5000, 100, 50, 1920, 1080), { x: 0, y: 1 });
  assert.deepEqual(positionFor(0, 0, 2000, 50, 1920, 1080).x, 0.5);
});

test('corners keep a margin from the edges', () => {
  assert.equal(spot('start', 100, 1100, 50), 0.05);
  assert.equal(spot('end', 100, 1100, 50), 0.95);
  assert.equal(spot('middle', 100, 1100, 50), 0.5);
  assert.equal(spot('end', 2000, 1100, 50), 0.5);
});

test('every number shares one picture size', () => {
  const u = unionBox(
    [
      { left: 10.5, top: 20.2, width: 50, height: 30 },
      { left: 5.2, top: 20.2, width: 70, height: 30 },
    ],
    2,
  );
  assert.deepEqual(u, { left: 3, top: 18, width: 75, height: 35 });
});

test('a counter is as wide as its padding, number and label', () => {
  const pill = badgeSize('dark', { font: 100, numberWidth: 120, labelWidth: 200 });
  assert.equal(pill.width, 42 * 2 + 120 + 26 + 200);
  assert.equal(badgeSize('dark', { font: 100, numberWidth: 120, labelWidth: 0 }).gap, 0);
  assert.equal(badgeSize('plain', { font: 100, numberWidth: 120, labelWidth: 0 }).width, 120);
});
