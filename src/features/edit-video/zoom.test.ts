// Run with `npm run test:ui`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { closeupSpot, closeupStep, loudnessIn, rulerSteps, scrollbarScale, SCROLL_LIMIT, soundOf } from './zoom.ts';

test('the ruler ticks every frame when frames are wide, and never between frames', () => {
  // A frame 160 px wide: labelled every frame, nothing smaller.
  assert.deepEqual(rulerSteps(30 * 160, 30), { major: 1 / 30, minor: null });
  // 50 px: labels every 2 frames, a tick on each.
  assert.deepEqual(rulerSteps(30 * 50, 30), { major: 2 / 30, minor: 1 / 30 });
  // 32 px: labels every 5 frames, a tick on each.
  assert.deepEqual(rulerSteps(30 * 32, 30), { major: 5 / 30, minor: 1 / 30 });
  // 10 px: labels every 10 frames, ticks every 2 (a tick a frame would be too close).
  assert.deepEqual(rulerSteps(30 * 10, 30), { major: 10 / 30, minor: 2 / 30 });
  // Half a second at 24 fps is 12 frames: ticks on whole frames.
  const half = rulerSteps(24 * 8, 24);
  assert.equal(half.major, 0.5);
  assert.ok(Math.abs(half.minor! * 24 - Math.round(half.minor! * 24)) < 1e-9);
  // Whole seconds and up keep fifths or halves.
  assert.deepEqual(rulerSteps(100, 30), { major: 1, minor: 0.2 });
  assert.deepEqual(rulerSteps(0.75, 30), { major: 120, minor: 24 });
});

test('loudness keeps every level of detail, each the louder of each pair', () => {
  const values = new Uint8Array(200).map((_, i) => (i === 101 ? 255 : 10));
  const sound = soundOf({ duration: 0.4, perSecond: 500, values });
  assert.deepEqual(
    sound.levels.map((l) => l.length),
    [200, 100, 50],
  );
  assert.equal(sound.levels[1][50], 255);
  assert.equal(sound.levels[2][25], 255);
  assert.equal(sound.levels[2][0], 10);
  // An odd count keeps its last value.
  assert.deepEqual([...soundOf({ duration: 1, perSecond: 65, values: new Uint8Array(65).fill(7) }).levels[1]].slice(-1), [7]);
});

test('loudness over a stretch is the loudest there, at any zoom', () => {
  const values = new Uint8Array(5000).fill(51);
  values[2500] = 255; // a click at 5.000 s, 2 ms long
  const sound = soundOf({ duration: 10, perSecond: 500, values });
  // Zoomed out: a pixel of a second or more still shows the click.
  assert.equal(loudnessIn(sound, 4.5, 5.5), 1);
  assert.equal(loudnessIn(sound, 0, 4.7), 0.2);
  // A few values a pixel.
  assert.equal(loudnessIn(sound, 4.996, 5.004), 1);
  assert.equal(loudnessIn(sound, 5.004, 5.012), 0.2);
  // Zoomed in closer than a value: between the two nearest, smoothly.
  const mid = loudnessIn(sound, 5.0015, 5.0025);
  assert.ok(mid > 0.2 && mid < 1, `${mid}`);
  assert.ok(loudnessIn(sound, 5.0009, 5.0011) > 0.999, 'right on the click');
  // Past the end there is no sound.
  assert.equal(loudnessIn(sound, 12, 12.001), 0);
  assert.equal(loudnessIn(sound, 12, 13), 0);
});

test('close-ups give each picture its own frame, and only when worth reading', () => {
  // 20 minutes of 1080p: a filmstrip picture every 5 s (150 frames at 30 fps).
  assert.equal(closeupStep(0.4, 150, 1920, 1080), 1, 'pictures closer than a frame: every frame');
  assert.equal(closeupStep(1, 150, 1920, 1080), 1);
  assert.equal(closeupStep(3.9, 150, 1920, 1080), 2);
  assert.equal(closeupStep(4, 150, 1920, 1080), 4);
  assert.equal(closeupStep(16.5, 150, 1920, 1080), 16);
  assert.equal(closeupStep(40, 150, 1920, 1080), null, '32 frames apart is too much to decode at 1080p');
  assert.equal(closeupStep(40, 150, 1280, 720), 32, 'smaller videos are quicker to read');
  assert.equal(closeupStep(100, 150, 640, 360), 64);
  assert.equal(closeupStep(130, 150, 640, 360), null, 'nearly as close as the filmstrip');
  assert.equal(closeupStep(2, 150, 3840, 2160), 2);
  assert.equal(closeupStep(8, 150, 3840, 2160), null, '4K is read only very close up');
  // A short video's filmstrip has a picture every 2 s (60 frames).
  assert.equal(closeupStep(32, 60, 640, 360), null);
  assert.equal(closeupStep(30, 60, 640, 360), 16);
});

test('a frame is found in its strip of close-ups', () => {
  assert.deepEqual(closeupSpot(0, 1), { strip: 0, first: 0, cell: 0 });
  assert.deepEqual(closeupSpot(17, 1), { strip: 1, first: 16, cell: 1 });
  assert.deepEqual(closeupSpot(18005, 4), { strip: 281, first: 17984, cell: 5 });
  // A frame between two close-ups takes the one before it.
  assert.deepEqual(closeupSpot(7, 4), { strip: 0, first: 0, cell: 1 });
});

test('the scrollbar ends where the timeline does, scaled down when very long', () => {
  // A scrollbar 990 px wide for a view that scrolls a million pixels.
  assert.deepEqual(scrollbarScale(1_000_000, 990), { width: 1_000_990, ratio: 1 });
  const { width, ratio } = scrollbarScale(40_000_000, 990);
  assert.equal(width, SCROLL_LIMIT);
  // Scrolled to the end of the scrollbar is the end of the timeline.
  assert.ok(Math.abs((width - 990) * ratio - 40_000_000) < 1e-6);
});
