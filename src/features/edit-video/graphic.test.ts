// Run with `npm run test:ui`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clockText, fadeFactor, filled, parseClock, placeAt, showings, timerText, type Graphic, type Timer } from './graphic.ts';

const timer = (mode: Timer['mode'], from: number, format: Timer['format'] = 'm:ss'): Timer => ({ mode, from, format });

test('a countdown shows its start for the first second and reaches 0 at its end', () => {
  const t = timer('down', 10);
  assert.equal(timerText(t, 0), '0:10');
  assert.equal(timerText(t, 0.5), '0:10');
  assert.equal(timerText(t, 1), '0:09');
  assert.equal(timerText(t, 9.99), '0:01');
  assert.equal(timerText(t, 10), '0:00');
  assert.equal(timerText(t, 25), '0:00', 'it stays at 0');
  // Frames at 30 fps land exactly on each second, despite rounding.
  assert.equal(timerText(t, 30 / 30), '0:09');
  assert.equal(timerText(t, 90 / 30), '0:07');
});

test('a timer counting up shows the seconds reached, in every format', () => {
  assert.equal(timerText(timer('up', 0), 0), '0:00');
  assert.equal(timerText(timer('up', 0), 59.99), '0:59');
  assert.equal(timerText(timer('up', 0), 60), '1:00');
  assert.equal(timerText(timer('up', 0, 'mm:ss'), 65), '01:05');
  assert.equal(timerText(timer('up', 3599, 'h:mm:ss'), 2), '1:00:01');
  assert.equal(timerText(timer('up', 5, 's'), 3.7), '8');
  assert.equal(timerText(timer('up', 0, 'm:ss.d'), 61.25), '1:01.2');
  assert.equal(timerText(timer('up', 0, 'm:ss.cc'), 7 / 30), '0:00.23');
  // Counting down, it shows the next step to come, as with whole seconds.
  assert.equal(timerText(timer('down', 1, 'm:ss.cc'), 0.006), '0:01.00');
  assert.equal(timerText(timer('down', 1, 'm:ss.cc'), 0.011), '0:00.99');
});

test('a graphic shows one stretch for each change of its timer', () => {
  const svg = '<svg viewBox="0 0 10 10"><text>{timer}</text></svg>';
  const g: Graphic = { name: 'Timer', svg, width: 10, height: 10, timer: timer('down', 3) };
  assert.deepEqual(
    showings(g, 0, 120, 30).map((x) => [x.text, x.from, x.to]),
    [
      ['0:03', 0, 30],
      ['0:02', 30, 60],
      ['0:01', 60, 90],
      ['0:00', 90, 120],
    ],
  );
  // Part way in: as from frame 45 of the timer.
  assert.deepEqual(showings(g, 45, 70, 30).map((x) => [x.text, x.from, x.to]), [['0:02', 45, 60], ['0:01', 60, 70]]);
  const still: Graphic = { name: 'Logo', svg, width: 10, height: 10 };
  assert.deepEqual(showings(still, 0, 500, 30), [{ text: null, from: 0, to: 500 }]);
  assert.equal(filled(svg, '0:03'), '<svg viewBox="0 0 10 10"><text>0:03</text></svg>');
  assert.equal(filled('<text>{timer} & {timer}</text>', '<1>'), '<text>&lt;1&gt; & &lt;1&gt;</text>');
});

test('fades follow FFmpeg: in from nothing on the first frame, out towards nothing at the end', () => {
  // A 30-frame clip fading in over 10 frames and out over 5.
  assert.equal(fadeFactor(30, 10, 5, 0), 0);
  assert.equal(fadeFactor(30, 10, 5, 5), 0.5);
  assert.equal(fadeFactor(30, 10, 5, 10), 1);
  assert.equal(fadeFactor(30, 10, 5, 25), 1);
  assert.equal(fadeFactor(30, 10, 5, 29), 0.2);
  assert.equal(fadeFactor(30, 0, 0, 0), 1);
});

test('a picture goes into a corner of the frame at the size asked for', () => {
  // A square 100×100 icon, a tenth of a 1920×1080 frame's height, top right, 4% margin.
  const p = placeAt(1920, 1080, 100, 100, { spot: 'top-right', height: 0.1 });
  assert.equal(p.scale, 0.1);
  // Its centre: half the frame, less half its width (108 px), less the margin (43.2 px).
  assert.equal(Math.round((0.5 + p.x) * 1920), 1920 - 54 - 43);
  assert.equal(Math.round((0.5 + p.y) * 1080), 54 + 43);
  const middle = placeAt(1920, 1080, 400, 100, { spot: 'center', width: 0.5 });
  assert.deepEqual(middle, { x: 0, y: 0, scale: 0.5 });
  // Both sizes given: it fits inside both.
  assert.equal(placeAt(1000, 1000, 100, 50, { spot: 'bottom', width: 0.5, height: 0.1 }).scale, 0.2);
});

test('timer starts are written and read as clock times', () => {
  assert.equal(clockText(90), '1:30');
  assert.equal(clockText(3725), '1:02:05');
  assert.equal(parseClock('1:30'), 90);
  assert.equal(parseClock(' 45 '), 45);
  assert.equal(parseClock('1:02:05'), 3725);
  assert.equal(parseClock('1:x'), null);
  assert.equal(parseClock(''), null);
});
