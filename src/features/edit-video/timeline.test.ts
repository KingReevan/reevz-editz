// Run with `npm run test:ui` (Node's own test runner; Node reads the TypeScript directly).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  clipIndexAt,
  edges,
  nearest,
  removeClips,
  removeRange,
  runIndexAt,
  runs,
  sourceFrameAt,
  splitAt,
  totalLength,
  trimEnd,
  trimStart,
  type Clip,
} from './timeline.ts';

/** Clips from [start, end] pairs, numbered 1, 2, 3… */
const clips = (...ranges: [number, number][]): Clip[] => ranges.map(([start, end], i) => ({ id: i + 1, start, end }));
const ids = (from: number) => () => from++;
const spans = (list: Clip[]) => list.map((c) => [c.start, c.end]);

test('measures the timeline and finds what is under a frame', () => {
  // Kept: source frames 0–99, then 200–249.
  const list = clips([0, 100], [200, 250]);
  assert.equal(totalLength(list), 150);
  assert.deepEqual(edges(list), [0, 100, 150]);
  assert.equal(clipIndexAt(list, 0), 0);
  assert.equal(clipIndexAt(list, 99), 0);
  assert.equal(clipIndexAt(list, 100), 1);
  assert.equal(clipIndexAt(list, 400), 1);
  assert.equal(sourceFrameAt(list, 100), 200);
  assert.equal(sourceFrameAt(list, 149), 249);
  // Past the end: the last frame stays on screen.
  assert.equal(sourceFrameAt(list, 150), 249);
  assert.equal(sourceFrameAt([], 3), null);
  assert.equal(clipIndexAt([], 3), -1);
});

test('splits a clip at a frame, keeping the first half its id', () => {
  const list = clips([0, 100], [200, 250]);
  const out = splitAt(list, 120, ids(10));
  assert.deepEqual(out, [
    { id: 1, start: 0, end: 100 },
    { id: 2, start: 200, end: 220 },
    { id: 10, start: 220, end: 250 },
  ]);
  assert.equal(totalLength(out!), 150, 'splitting removes nothing');
});

test('splitting on a cut or outside the clips does nothing', () => {
  const list = clips([0, 100], [200, 250]);
  assert.equal(splitAt(list, 0, ids(10)), null);
  assert.equal(splitAt(list, 100, ids(10)), null);
  assert.equal(splitAt(list, 150, ids(10)), null);
  assert.equal(splitAt(list, -5, ids(10)), null);
  assert.equal(splitAt([], 5, ids(10)), null);
});

test('removing a range inside one clip leaves two', () => {
  const out = removeRange(clips([0, 300]), 100, 160, ids(10));
  assert.deepEqual(out, [
    { id: 1, start: 0, end: 100 },
    { id: 10, start: 160, end: 300 },
  ]);
});

test('removing a range across clips trims both sides and drops what is inside', () => {
  // Timeline: [0,100) is source 0–99, [100,150) is 200–249, [150,250) is 400–499.
  const list = clips([0, 100], [200, 250], [400, 500]);
  const out = removeRange(list, 90, 160, ids(10));
  assert.deepEqual(spans(out), [
    [0, 90],
    [410, 500],
  ]);
  assert.deepEqual(
    out.map((c) => c.id),
    [1, 3],
  );
  assert.equal(totalLength(out), 250 - 70);
});

test('removing a range works either way round and on exact cuts', () => {
  const list = clips([0, 100], [200, 250]);
  assert.deepEqual(spans(removeRange(list, 150, 100, ids(10))), [[0, 100]]);
  assert.deepEqual(spans(removeRange(list, 0, 150, ids(10))), []);
  assert.deepEqual(removeRange(list, 40, 40, ids(10)), list);
});

test('removes clips by id', () => {
  const list = clips([0, 100], [200, 250], [400, 500]);
  assert.deepEqual(spans(removeClips(list, [1, 3])), [[200, 250]]);
});

test('trimming a start stops at the clip before and leaves one frame', () => {
  const list = clips([0, 100], [200, 250]);
  assert.deepEqual(spans(trimStart(list, 1, 150)), [
    [0, 100],
    [150, 250],
  ]);
  assert.deepEqual(spans(trimStart(list, 1, 20))[1], [100, 250], 'stops at the end of clip 1');
  assert.deepEqual(spans(trimStart(list, 1, 900))[1], [249, 250], 'at least one frame');
  assert.deepEqual(spans(trimStart(list, 0, -30))[0], [0, 100], 'not before the video starts');
  assert.deepEqual(spans(trimStart(list, 1, 230.6))[1], [231, 250], 'whole frames');
});

test('trimming an end stops at the next clip, the end of the video, and one frame', () => {
  const list = clips([0, 100], [200, 250]);
  assert.deepEqual(spans(trimEnd(list, 0, 150, 300))[0], [0, 150]);
  assert.deepEqual(spans(trimEnd(list, 0, 260, 300))[0], [0, 200], 'stops at clip 2');
  assert.deepEqual(spans(trimEnd(list, 1, 999, 300))[1], [200, 300], 'stops at the end of the video');
  assert.deepEqual(spans(trimEnd(list, 1, 0, 300))[1], [200, 201], 'at least one frame');
});

test('clips with nothing cut between them play as one run', () => {
  const list = clips([0, 50], [50, 100], [200, 250], [250, 260]);
  assert.deepEqual(runs(list), [
    { start: 0, end: 100, at: 0 },
    { start: 200, end: 260, at: 100 },
  ]);
  const r = runs(list);
  assert.equal(runIndexAt(r, 0), 0);
  assert.equal(runIndexAt(r, 99), 0);
  assert.equal(runIndexAt(r, 100), 1);
  assert.equal(runIndexAt(r, 500), 1);
  assert.equal(runIndexAt([], 0), -1);
});

test('snaps to the nearest target within reach', () => {
  assert.equal(nearest(103, [0, 100, 110], 5), 100);
  assert.equal(nearest(106, [0, 100, 110], 5), 110);
  assert.equal(nearest(50, [0, 100], 5), null);
});
