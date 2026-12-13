// Run with `npm run test:ui`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Clip } from '../timeline.ts';
import { describe, frameAt, layersAt, num, onTimeline, phrases, placementText, type EditView } from './read.ts';

const fps = 30;
const open = { off: false, locked: false };

function view(clips: Clip[], over: Partial<EditView> = {}): EditView {
  return {
    format: { width: 1920, height: 1080, fps },
    clips,
    tracks: { video: [open, { off: false, locked: true }], audio: [open] },
    files: [
      { id: 1, name: 'beach.mp4', kind: 'video', duration: 60, width: 1920, height: 1080, fps: 30, hasAudio: true },
      { id: 2, name: 'logo.png', kind: 'image', duration: 0, width: 500, height: 500, fps: null, hasAudio: false },
    ],
    playhead: 2,
    selected: [3],
    markIn: null,
    markOut: null,
    ...over,
  };
}

// beach.mp4 from 10 s to 20 s at the start of V1 and A1, then 30–40 s after a 1 s gap; the logo over it on V2.
const clips: Clip[] = [
  { id: 1, track: 'V1', source: 1, start: 300, end: 600, at: 0 },
  { id: 2, track: 'V1', source: 1, start: 900, end: 1200, at: 330 },
  { id: 3, track: 'V2', source: 2, start: 0, end: 90, at: 30, look: { x: 0.4, y: -0.4, scale: 0.2, opacity: 0.9 } },
  { id: 4, track: 'A1', source: 1, start: 300, end: 600, at: 0, volume: 0.5 },
];

test('seconds are short and exact enough to name a frame', () => {
  assert.equal(num(12), '12');
  assert.equal(num(1 / 30), '0.033');
  assert.equal(num(-0.0001), '0');
  assert.equal(frameAt(12.033, 30), 361);
  assert.equal(frameAt(Number(num(361 / 30)), 30), 361);
});

test('the timeline is written out track by track', () => {
  const text = describe(view(clips));
  assert.match(text, /Format: 1920×1080 at 30 fps/);
  assert.match(text, /Length: 21 s\./);
  assert.match(text, /Selected clips: 3\./);
  assert.match(text, /V1:\n  clip 1: 0–10 ← "beach\.mp4" \(media 1\) from 10–20\n  gap 10–11\n  clip 2: 11–21 ← "beach\.mp4" \(media 1\) from 30–40/);
  assert.match(text, /V2 \(locked, so you cannot change it\):\n  gap 0–1\n  clip 3: 1–4 ← "logo\.png" \(media 2\) still picture; placed x 0\.4, y -0\.4, scale 0\.2, opacity 0\.9/);
  assert.match(text, /A1:\n  clip 4: 0–10 .* from 10–20; volume 0\.5/);
  assert.match(text, /media 1: "beach\.mp4", video 1920×1080 30 fps, 60 s, with sound/);
  assert.match(text, /media 2: "logo\.png", picture 500×500/);
  assert.match(describe(view([], { tracks: { video: [open], audio: [{ off: true, locked: false }] } })), /A1 \(muted\): empty/);
});

test('the pictures at a moment, bottom first, skipping hidden tracks', () => {
  const at45 = layersAt(view(clips), 45);
  assert.deepEqual(at45.map((l) => [l.clip.id, l.seconds]), [[1, 11.5], [3, 0]]);
  const hidden = view(clips, { tracks: { video: [open, { off: true, locked: false }], audio: [open] } });
  assert.deepEqual(layersAt(hidden, 45).map((l) => l.clip.id), [1]);
  assert.deepEqual(layersAt(view(clips), 315), []);
});

test('a moment of a file is found on the timeline', () => {
  const v = view(clips);
  // 15–16 s of beach.mp4 is 5–6 s into the edit, in its picture and its sound.
  assert.deepEqual(onTimeline(v, 1, 15, 16).map((p) => [p.clip, p.from, p.to]), [[1, 5, 6], [4, 5, 6]]);
  assert.deepEqual(onTimeline(v, 1, 15, 16, 'audio').map((p) => p.clip), [4]);
  // 18–32 s reaches into both pieces.
  assert.deepEqual(onTimeline(v, 1, 18, 32, 'video').map((p) => [p.clip, p.from, p.to]), [[1, 8, 10], [2, 11, 13]]);
  // 25 s was cut out.
  assert.equal(placementText(onTimeline(v, 1, 25, 25)), 'not on the timeline');
  assert.equal(placementText(onTimeline(v, 1, 35, 35, 'video')), 'timeline 16 s (clip 2, V1)');
});

test('words are grouped into phrases', () => {
  const words = [
    { start: 0.15, end: 0.32, text: 'Hello' },
    { start: 0.32, end: 1.67, text: 'channel.' },
    { start: 2.43, end: 2.62, text: 'Today' },
    { start: 2.62, end: 3.46, text: 'we' },
    { start: 5, end: 5.2, text: 'Um,' },
    { start: 5.2, end: 5.5, text: 'wait' },
  ];
  assert.deepEqual(
    phrases(words).map((p) => [p.start, p.end, p.text]),
    [
      [0.15, 1.67, 'Hello channel.'],
      [2.43, 3.46, 'Today we'],
      [5, 5.5, 'Um, wait'],
    ],
  );
  assert.equal(phrases(words, 0.7, 2)[0].text, 'Hello channel.');
  // Each phrase keeps its own words, and only those.
  assert.deepEqual(phrases(words).map((p) => p.words.length), [2, 2, 2]);
  assert.equal(phrases(words.slice(2), 9, 2).length, 2);
});

test('graphics, timers and fades are written out, and fade where they show', () => {
  const timer = {
    name: 'Countdown',
    svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 160"><text>{timer}</text></svg>',
    width: 400,
    height: 160,
    timer: { mode: 'down' as const, from: 10, format: 'm:ss' as const },
  };
  // Seconds 2–7 of the countdown (it shows 0:08 down to 0:04), fading in over half a second.
  const clip: Clip = { id: 7, track: 'V2', source: 3, start: 60, end: 210, at: 30, graphic: timer, fadeIn: 15, fadeOut: 30 };
  const files = [...view([]).files, { id: 3, name: 'Countdown', kind: 'image' as const, duration: 0, width: 400, height: 160, fps: null, hasAudio: false, graphic: timer }];
  const v = view([clips[0], clip], { files, tracks: { video: [open, open], audio: [open] } });
  const text = describe(v);
  assert.match(text, /clip 7: 1–6 ← graphic "Countdown" \(media 3\) \(400×160, a timer counting down from 10 s as m:ss; this clip shows 0:08 to 0:04\); fades in over 0\.5 s, out over 1 s/);
  assert.match(text, /media 3: graphic "Countdown" \(drawn by you, 400×160\), a timer counting down from 10 s/);
  const layer = (f: number) => layersAt(v, f).find((l) => l.clip.id === 7)!;
  assert.deepEqual([layer(30).fade, layer(45).fade, layer(100).fade, layer(165).fade], [0, 1, 1, 0.5]);
  // A timer's layer knows how far into its graphic it is.
  assert.equal(layer(45).seconds, 2.5);
});
