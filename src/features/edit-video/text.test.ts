// Run with `npm run test:ui` (Node's own test runner; Node reads the TypeScript directly).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PRESETS, fadeAt, firstLine, hexColor, presetOf, sameText, samePicture, withStyle } from './text.ts';

const style = PRESETS[0].style;

test('there is a ready style for each kind of text', () => {
  assert.deepEqual(
    PRESETS.map((p) => p.label),
    ['Title', 'Lower third', 'Caption', 'Callout'],
  );
  assert.equal(presetOf('caption').style.fadeIn, 0);
  assert.equal(presetOf('title').style.fadeIn, 0.3);
});

test('changes stay inside the controls', () => {
  const t = withStyle(style, { size: 9999, boxOpacity: 2, boxRadius: -5, fadeIn: 7, fadeOut: 0.333 });
  assert.equal(t.size, 240);
  assert.equal(t.boxOpacity, 1);
  assert.equal(t.boxRadius, 0);
  assert.equal(t.fadeIn, 2);
  assert.equal(t.fadeOut, 0.33);
  // A colour that isn't one is ignored; short ones are written out.
  assert.equal(withStyle(style, { color: 'banana' }).color, style.color);
  assert.equal(withStyle(style, { color: 'F80' }).color, '#ff8800');
  assert.equal(hexColor('#1C1A2E'), '#1c1a2e');
  assert.equal(hexColor('#12345'), null);
});

test('text fades in and out at its ends', () => {
  const fades = { fadeIn: 1, fadeOut: 0.5 };
  assert.equal(fadeAt(fades, 0, 5), 0);
  assert.equal(fadeAt(fades, 0.5, 5), 0.5);
  assert.equal(fadeAt(fades, 2.5, 5), 1);
  assert.equal(fadeAt(fades, 4.75, 5), 0.5);
  assert.equal(fadeAt(fades, 5, 5), 0);
  // No fades: always fully showing.
  assert.equal(fadeAt({ fadeIn: 0, fadeOut: 0 }, 0, 5), 1);
  // Fades longer than the clip share it, and it still reaches full strength.
  assert.equal(fadeAt({ fadeIn: 3, fadeOut: 1 }, 2.25, 3), 1);
  assert.equal(fadeAt({ fadeIn: 3, fadeOut: 1 }, 1.125, 3), 0.5);
});

test('comparing texts, and their label on the timeline', () => {
  assert.ok(sameText(style, { ...style }));
  assert.ok(!sameText(style, { ...style, fadeIn: 1 }));
  // Fades don't change the picture.
  assert.ok(samePicture(style, { ...style, fadeIn: 1 }));
  assert.ok(!samePicture(style, { ...style, bold: false }));
  assert.ok(sameText(undefined, undefined));
  assert.ok(!sameText(style, undefined));
  assert.equal(firstLine(presetOf('lower').style), 'Your name · What this is about');
  assert.equal(firstLine({ ...style, content: '  \n ' }), 'Empty text');
});
