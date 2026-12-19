// Run with `npm run test:ui` (Node's own test runner; Node reads the TypeScript directly).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as tl from './timeline.ts';
import {
  carries,
  clipAt,
  closeGap,
  dropTrack,
  edges,
  freeTrack,
  gapAt,
  clipsIn,
  edgesWith,
  insertAt,
  lookOf,
  looseSound,
  moveOver,
  nearest,
  place,
  remove,
  removeRange,
  restyle,
  rippleRemove,
  runIndexAt,
  runs,
  sourceFrameAt,
  splitAt,
  swap,
  totalLength,
  trim,
  type Clip,
  type Ids,
} from './timeline.ts';
import { PRESETS, TEXT_SOURCE } from './text.ts';

/** A fresh id maker: clips from 100. */
const ids = (): Ids => {
  let clip = 100;
  return { clip: () => clip++ };
};

/** Pictures and their sound, one after another from timeline frame 0, from [start, end] source ranges. Picture ids 1, 2…; their sound 11, 12… */
function pairs(...ranges: [number, number][]): Clip[] {
  const out: Clip[] = [];
  let at = 0;
  ranges.forEach(([start, end], i) => {
    out.push({ id: i + 1, track: 'V1', source: 0, start, end, at });
    at += end - start;
  });
  at = 0;
  ranges.forEach(([start, end], i) => {
    out.push({ id: i + 11, track: 'A1', source: 0, start, end, at });
    at += end - start;
  });
  return out;
}

/** Bounds for a video `frames` long. */
const upTo = (frames: number) => () => [0, frames] as const;

/** "at:start-end" for each clip on a track, to compare layouts at a glance. */
const layout = (list: Clip[], track = 'V1') =>
  list.filter((c) => c.track === track).map((c) => `${c.at}:${c.start}-${c.end}`);

test('measures the timeline and finds what is under a frame', () => {
  const list = pairs([0, 100], [200, 250]);
  assert.equal(totalLength(list), 150);
  assert.deepEqual(edges(list), [0, 100, 150]);
  assert.equal(clipAt(list, 'V1', 99)?.id, 1);
  assert.equal(clipAt(list, 'A1', 100)?.id, 12);
  assert.equal(clipAt(list, 'V1', 150), null);
  assert.equal(sourceFrameAt(list, 120), 220);
  assert.equal(sourceFrameAt(list, 150), null);
  assert.equal(totalLength([]), 0);
});

test('splitting cuts every clip there, or only the chosen ones', () => {
  const list = splitAt(pairs([0, 100]), 40, null, ids())!;
  assert.deepEqual(layout(list), ['0:0-40', '40:40-100']);
  assert.deepEqual(layout(list, 'A1'), ['0:0-40', '40:40-100']);
  // Only the chosen clips: the sound alone, not its picture.
  const sound = splitAt(pairs([0, 100]), 40, [11], ids())!;
  assert.deepEqual(layout(sound, 'V1'), ['0:0-100']);
  assert.deepEqual(layout(sound, 'A1'), ['0:0-40', '40:40-100']);
  // Nothing at a cut or outside the clips.
  assert.equal(splitAt(list, 40, null, ids()), null);
  assert.equal(splitAt(list, 100, null, ids()), null);
});

test('delete leaves a gap; ripple delete closes it', () => {
  const list = pairs([0, 100], [200, 250], [300, 330]);
  const lifted = remove(list, [2, 12]);
  assert.deepEqual(layout(lifted), ['0:0-100', '150:300-330']);
  assert.deepEqual(layout(lifted, 'A1'), ['0:0-100', '150:300-330']);
  const rippled = rippleRemove(list, [2, 12]);
  assert.deepEqual(layout(rippled), ['0:0-100', '100:300-330']);
  assert.deepEqual(layout(rippled, 'A1'), ['0:0-100', '100:300-330']);
  // Removing only the sound moves only the sound track.
  assert.deepEqual(layout(rippleRemove(list, [12])), ['0:0-100', '100:200-250', '150:300-330']);
  assert.deepEqual(layout(rippleRemove(list, [12]), 'A1'), ['0:0-100', '100:300-330']);
});

test('a range is removed from both tracks, with or without closing up', () => {
  const list = pairs([0, 100], [200, 250]);
  // Timeline frames 90–120: the end of the first clip and the start of the second.
  const rippled = removeRange(list, 90, 120, true, ids());
  assert.deepEqual(layout(rippled), ['0:0-90', '90:220-250']);
  assert.deepEqual(layout(rippled, 'A1'), ['0:0-90', '90:220-250']);
  assert.deepEqual(layout(removeRange(list, 90, 120, false, ids())), ['0:0-90', '120:220-250']);
  assert.deepEqual(layout(removeRange(list, 30, 30, true, ids())), layout(list));
});

test('a gap closes on both tracks when both are empty there', () => {
  const list = remove(pairs([0, 10], [20, 30], [40, 50]), [2, 12]);
  const gap = gapAt(list, 'V1', 15)!;
  assert.deepEqual(gap, { track: 'V1', from: 10, to: 20 });
  const closed = closeGap(list, gap);
  assert.deepEqual(layout(closed), ['0:0-10', '10:40-50']);
  assert.deepEqual(layout(closed, 'A1'), ['0:0-10', '10:40-50']);
  // Sound still under the gap: only the picture closes up.
  const onlyVideo = remove(pairs([0, 10], [20, 30], [40, 50]), [2]);
  const shut = closeGap(onlyVideo, gapAt(onlyVideo, 'V1', 15)!);
  assert.deepEqual(layout(shut), ['0:0-10', '10:40-50']);
  assert.deepEqual(layout(shut, 'A1'), ['0:0-10', '10:20-30', '20:40-50']);
  // No gap over a clip or after the last one.
  assert.equal(gapAt(list, 'V1', 5), null);
  assert.equal(gapAt(list, 'V1', 30), null);
});

test('a normal trim stops at the neighbour; a ripple trim moves what follows', () => {
  const list = remove(pairs([100, 200], [300, 400]), []);
  const end = [{ id: 1, side: 'end' as const }, { id: 11, side: 'end' as const }];
  // The next clip starts right after: a normal trim can only shorten.
  assert.equal(trim(list, end, 30, false, upTo(1000)).delta, 0);
  const shorter = trim(list, end, -30, false, upTo(1000));
  assert.deepEqual(layout(shorter.clips), ['0:100-170', '100:300-400']);
  assert.deepEqual(layout(shorter.clips, 'A1'), ['0:100-170', '100:300-400']);
  // Ripple: the next clip moves along.
  assert.deepEqual(layout(trim(list, end, 30, true, upTo(1000)).clips), ['0:100-230', '130:300-400']);
  assert.deepEqual(layout(trim(list, end, -30, true, upTo(1000)).clips, 'A1'), ['0:100-170', '70:300-400']);
  // Not past the end of the video, and at least one frame.
  assert.deepEqual(layout(trim(list, end, 5000, true, upTo(260)).clips), ['0:100-260', '160:300-400']);
  assert.equal(trim(list, end, -5000, false, upTo(1000)).delta, -99);

  const start = [{ id: 2, side: 'start' as const }];
  // Normal: the start moves into the gap and the clip with it.
  const gapped = remove(list, [1, 11]);
  assert.deepEqual(layout(trim(gapped, start, -40, false, upTo(1000)).clips), ['60:260-400']);
  assert.equal(trim(gapped, start, -500, false, upTo(1000)).delta, -100);
  // Ripple: the clip stays put and starts on another frame; nothing comes after it to move.
  assert.deepEqual(layout(trim(gapped, start, 20, true, upTo(1000)).clips), ['100:320-400']);
  // Not before the start of the video.
  assert.equal(trim(gapped, start, -500, true, upTo(1000)).delta, -300);
});

test('moving a clip covers what it lands on and leaves a gap behind', () => {
  const list = pairs([0, 100], [200, 250], [300, 330]);
  // The last clip (30 frames) dropped at timeline frame 20, over the first.
  const { clips, delta } = moveOver(list, [3, 13], -130, ids());
  assert.equal(delta, -130);
  assert.deepEqual(layout(clips), ['0:0-20', '20:300-330', '50:50-100', '100:200-250']);
  assert.deepEqual(layout(clips, 'A1'), ['0:0-20', '20:300-330', '50:50-100', '100:200-250']);
  // Not before the start.
  assert.equal(moveOver(list, [3, 13], -500, ids()).delta, -150);
});

test('clips can be re-ordered: insert and swap', () => {
  const list = pairs([0, 10], [20, 30], [40, 50]);
  const moving = list.filter((c) => [3, 13].includes(c.id));
  const rest = rippleRemove(list, [3, 13]);
  const first = insertAt(rest, moving, 0, ids());
  assert.deepEqual(layout(first), ['0:40-50', '10:0-10', '20:20-30']);
  assert.deepEqual(layout(first, 'A1'), ['0:40-50', '10:0-10', '20:20-30']);

  assert.deepEqual(layout(swap(list, [1, 11], 1, ids())!), ['0:20-30', '10:0-10', '20:40-50']);
  assert.deepEqual(layout(swap(list, [3, 13], -1, ids())!, 'A1'), ['0:0-10', '10:40-50', '20:20-30']);
  assert.equal(swap(list, [1, 11], -1, ids()), null);
  assert.equal(swap(list, [3, 13], 1, ids()), null);
});

test("a video's sound is its own clip: moved, trimmed and deleted apart from the picture", () => {
  const list = pairs([0, 100], [200, 250]);
  // Moving or deleting the sound leaves the picture where it is.
  const moved = moveOver(list, [11], 12, ids()).clips;
  assert.deepEqual(layout(moved), ['0:0-100', '100:200-250']);
  // It covers what it lands on: the start of the next sound clip.
  assert.deepEqual(layout(moved, 'A1'), ['12:0-100', '112:212-250']);
  assert.deepEqual(layout(remove(list, [12])), ['0:0-100', '100:200-250']);
  assert.deepEqual(layout(remove(list, [12]), 'A1'), ['0:0-100']);
  // A trim takes just the edge grabbed, unless the clip is selected with others lined up there.
  assert.deepEqual(edgesWith(list, { id: 1, side: 'end' }, []), [{ id: 1, side: 'end' }]);
  assert.deepEqual(edgesWith(list, { id: 1, side: 'end' }, [1, 11, 12]), [
    { id: 1, side: 'end' },
    { id: 11, side: 'end' },
  ]);
  // Selected but not lined up: just the one.
  assert.deepEqual(edgesWith(moved, { id: 1, side: 'end' }, [1, 11]), [{ id: 1, side: 'end' }]);
  // Not selected itself: just the one, whatever else is.
  assert.deepEqual(edgesWith(list, { id: 2, side: 'start' }, [1, 11]), [{ id: 2, side: 'start' }]);
  // A selection box over frames 90–110 of V1 and A1 touches all four; over A1 alone, its two.
  assert.deepEqual(clipsIn(list, ['V1', 'A1'], 90, 110).map((c) => c.id), [1, 2, 11, 12]);
  assert.deepEqual(clipsIn(list, ['A1'], 100, 101).map((c) => c.id), [12]);
});

test('playback: runs, sound the picture plays, and sound that plays on its own', () => {
  const list = splitAt(pairs([0, 100], [200, 300]), 50, null, ids())!;
  // A split alone doesn't break a run.
  assert.deepEqual(runs(list, 'V1'), [
    { source: 0, start: 0, end: 100, at: 0 },
    { source: 0, start: 200, end: 300, at: 100 },
  ]);
  assert.equal(runIndexAt(runs(list, 'V1'), 150), 1);
  assert.equal(runIndexAt(runs(remove(list, [2]), 'V1'), 150), -1);
  assert.deepEqual(carries(list, ['V1'], ['A1']), [{ video: 'V1', audio: 'A1', from: 0, to: 200 }]);
  assert.deepEqual(looseSound(list, 'A1', carries(list, ['V1'], ['A1'])), []);
  // With the picture hidden, its sound plays on its own.
  assert.deepEqual(looseSound(list, 'A1', carries(list, [], ['A1'])), [
    { source: 0, start: 0, end: 100, at: 0 },
    { source: 0, start: 200, end: 300, at: 100 },
  ]);

  // The second sound clip slid 10 frames later: it plays on its own, past the picture's end.
  const slid = moveOver(list, [12], 10, ids()).clips;
  const carried = carries(slid, ['V1'], ['A1']);
  assert.deepEqual(carried, [{ video: 'V1', audio: 'A1', from: 0, to: 100 }]);
  assert.deepEqual(looseSound(slid, 'A1', carried), [{ source: 0, start: 200, end: 300, at: 110 }]);
  assert.equal(totalLength(slid), 210);

  // A run ends where the file changes, even if the frames would follow on.
  const other: Clip = { id: 9, track: 'V1', source: 1, start: 100, end: 150, at: 100 };
  assert.equal(runs([...pairs([0, 100]), other], 'V1').length, 2);
  assert.equal(runs([...pairs([0, 100]), other], 'V1', (c) => c.source === 0).length, 1);
});

test('a picture plays its sound once, from the lowest track', () => {
  // The same clip on V1 and V2, its sound on A1 and A2.
  const list = pairs([0, 100]).flatMap((c) => [c, { ...c, id: c.id + 100, track: c.track === 'V1' ? 'V2' : 'A2' }]);
  const carried = carries(list, ['V1', 'V2'], ['A1', 'A2']);
  assert.deepEqual(carried, [
    { video: 'V1', audio: 'A1', from: 0, to: 100 },
    { video: 'V2', audio: 'A2', from: 0, to: 100 },
  ]);
  // Only V2 showing: it can play just one of them.
  const one = carries(list, ['V2'], ['A1', 'A2']);
  assert.deepEqual(one, [{ video: 'V2', audio: 'A1', from: 0, to: 100 }]);
  assert.deepEqual(looseSound(list, 'A2', one), [{ source: 0, start: 0, end: 100, at: 0 }]);
});

test('clips move between tracks and cover what they land on', () => {
  const list = pairs([0, 100]);
  // A logo on V2 over the middle, with no sound.
  const logo: Clip = { id: 5, track: 'V2', source: 1, start: 0, end: 30, at: 40 };
  const withLogo = place(list, [logo], ids());
  assert.deepEqual(layout(withLogo), ['0:0-100']);
  assert.deepEqual(layout(withLogo, 'V2'), ['40:0-30']);
  // Dragged down onto V1 and later: it covers the video there.
  const down = moveOver(withLogo, [5], 20, ids(), (c) => (c.id === 5 ? 'V1' : c.track)).clips;
  assert.deepEqual(layout(down), ['0:0-60', '60:0-30', '90:90-100']);
  assert.deepEqual(layout(down, 'V2'), []);
  // Only the picture was covered: its sound is whole.
  assert.deepEqual(layout(down, 'A1'), ['0:0-100']);
  // Moving only between tracks, without moving along.
  const up = moveOver(list, [1], 0, ids(), () => 'V3');
  assert.deepEqual(layout(up.clips, 'V3'), ['0:0-100']);
  assert.equal(up.delta, 0);
  assert.notEqual(up.clips, list);

  // The lowest free track for something new at frames 40–70.
  assert.equal(freeTrack(withLogo, 'video', 40, 70, 2), 3);
  assert.equal(freeTrack(withLogo, 'video', 75, 90, 2), 2);
  assert.equal(freeTrack(withLogo, 'audio', 0, 10, 1), 2);
  assert.equal(freeTrack(withLogo, 'audio', 100, 110, 1), 1);
});

test('a track can be taken away, and the ones above move down', () => {
  const list = [
    ...pairs([0, 100]),
    { id: 5, track: 'V2', source: 1, start: 0, end: 30, at: 0 },
    { id: 6, track: 'V3', source: 2, start: 0, end: 30, at: 0 },
  ];
  const out = dropTrack(list, 'V2');
  assert.deepEqual(out.map((c) => `${c.id}:${c.track}`), ['1:V1', '6:V2', '11:A1']);
  assert.deepEqual(dropTrack(list, 'A1').map((c) => c.track), ['V1', 'V2', 'V3']);
});

test('the look of a picture survives cuts and moves', () => {
  const list = restyle(pairs([0, 100]), [1, 11], { look: { scale: 0.5, x: 0.25 }, volume: 0.3 });
  assert.deepEqual(lookOf(list[0]), { x: 0.25, y: 0, scale: 0.5, opacity: 1 });
  // Sound has no look; pictures have no loudness.
  assert.equal(list[1].look, undefined);
  assert.equal(list[1].volume, 0.3);
  assert.equal(list[0].volume, undefined);
  const cut = splitAt(list, 40, null, ids())!;
  assert.ok(cut.filter((c) => c.track === 'V1').every((c) => lookOf(c).scale === 0.5));
  assert.ok(cut.filter((c) => c.track === 'A1').every((c) => c.volume === 0.3));
  const covered = moveOver(cut, [cut[1].id], -10, ids()).clips;
  assert.ok(covered.filter((c) => c.track === 'V1').every((c) => lookOf(c).scale === 0.5));
  // Back to plain: the look goes away.
  assert.equal(restyle(list, [1], { look: { scale: 1, x: 0 } })[0].look, undefined);
});

test('a picture can be made as long as wanted', () => {
  const still: Clip = { id: 1, track: 'V2', source: 3, start: 0, end: 150, at: 30 };
  const forever = () => [-Infinity, Infinity] as const;
  assert.deepEqual(layout(trim([still], [{ id: 1, side: 'end' }], 1000, false, forever).clips, 'V2'), ['30:0-1150']);
  // Its start can reach back before its first frame, to the start of the timeline.
  assert.deepEqual(layout(trim([still], [{ id: 1, side: 'start' }], -50, false, forever).clips, 'V2'), ['0:-30-150']);
  // A video can't.
  assert.equal(trim([still], [{ id: 1, side: 'start' }], -50, false, upTo(1000)).delta, 0);
});

test('text clips are placed, split, trimmed, moved and restyled like pictures', () => {
  const style = PRESETS[1].style;
  const text: Clip = { id: 5, track: 'V2', source: TEXT_SOURCE, start: 0, end: 150, at: 30, look: PRESETS[1].look, text: style };
  const forever = () => [-Infinity, Infinity] as const;
  // Put over a video, it covers only its own track.
  const list = place(pairs([0, 300]), [text], ids());
  assert.deepEqual(layout(list, 'V2'), ['30:0-150']);
  assert.deepEqual(layout(list), ['0:0-300']);
  // Both halves of a cut keep the words and the look.
  const cut = splitAt(list, 100, [5], ids())!;
  const halves = cut.filter((c) => c.track === 'V2');
  assert.deepEqual(layout(cut, 'V2'), ['30:0-70', '100:70-150']);
  assert.ok(halves.every((c) => c.text === style && lookOf(c).y === PRESETS[1].look.y));
  // Any length, as a picture.
  assert.deepEqual(layout(trim(list, [{ id: 5, side: 'end' }], 600, false, forever).clips, 'V2'), ['30:0-750']);
  // Moved up a track, it stays text.
  const moved = moveOver(list, [5], 0, ids(), () => 'V3').clips;
  assert.equal(moved.find((c) => c.id === 5)?.text, style);
  // Restyling changes text clips' words and style, and leaves other clips alone.
  const restyled = restyle(list, [1, 5], { text: { content: 'Hello', bold: false }, look: { x: 0.1 } });
  const changed = restyled.find((c) => c.id === 5)!;
  assert.equal(changed.text?.content, 'Hello');
  assert.equal(changed.text?.bold, false);
  assert.equal(changed.text?.font, style.font);
  assert.equal(lookOf(changed).x, 0.1);
  assert.equal(restyled.find((c) => c.id === 1)?.text, undefined);
  assert.equal(style.content, 'Your name\nWhat this is about');
});

test('finds what to snap to', () => {
  assert.equal(nearest(14, [0, 10, 20], 5), 10);
  assert.equal(nearest(16, [0, 10, 20], 5), 20);
  assert.equal(nearest(15, [0, 30], 5), null);
});

test('locked tracks are passed by: their clips stay exactly as they are', () => {
  // A song on A2, locked, under a video and its sound.
  const song: Clip = { id: 30, track: 'A2', source: 2, start: 0, end: 200, at: 0 };
  const list = [...pairs([0, 100], [200, 250]), song];

  // Deleting In to Out cuts and closes up every other track; the song is untouched.
  const rippled = removeRange(list, 90, 120, true, ids(), ['A2']);
  assert.deepEqual(layout(rippled), ['0:0-90', '90:220-250']);
  assert.deepEqual(layout(rippled, 'A1'), ['0:0-90', '90:220-250']);
  assert.deepEqual(layout(rippled, 'A2'), ['0:0-200']);
  assert.deepEqual(rippled.find((c) => c.track === 'A2'), song);
  // Without ripple too; and a locked picture track keeps its picture while the sound goes.
  assert.deepEqual(layout(removeRange(list, 90, 120, false, ids(), ['A2']), 'A2'), ['0:0-200']);
  const keepPicture = removeRange(list, 90, 120, true, ids(), ['V1']);
  assert.deepEqual(layout(keepPicture), ['0:0-100', '100:200-250']);
  assert.deepEqual(layout(keepPicture, 'A1'), ['0:0-90', '90:220-250']);

  // Closing a gap moves the other empty tracks there, but not a locked one.
  const gapped = remove(pairs([0, 10], [20, 30], [40, 50]), [2, 12]);
  const gap = gapAt(gapped, 'V1', 15)!;
  assert.deepEqual(layout(closeGap(gapped, gap, ['A1']), 'A1'), ['0:0-10', '20:40-50']);
  assert.deepEqual(layout(closeGap(gapped, gap, ['A1'])), ['0:0-10', '10:40-50']);
  // A gap on a locked track doesn't close at all.
  assert.deepEqual(closeGap(gapped, gap, ['V1']), gapped);

  // Something new goes on the lowest free track that isn't locked, or a new one.
  assert.equal(freeTrack(list, 'audio', 300, 310, 2), 1);
  assert.equal(freeTrack(list, 'audio', 300, 310, 2, ['A1']), 2);
  assert.equal(freeTrack(list, 'audio', 300, 310, 2, ['A1', 'A2']), 3);
  assert.equal(freeTrack(list, 'video', 0, 10, 1, ['V1']), 2);
});

test('fades stay on the outer edges when a clip is cut, and restyle sets and clears them', () => {
  const faded: Clip = { id: 1, track: 'V2', source: 1, start: 0, end: 100, at: 0, fadeIn: 10, fadeOut: 20 };
  const halves = splitAt([faded], 40, null, ids())!;
  assert.deepEqual(
    halves.map((c) => [c.start, c.end, c.fadeIn, c.fadeOut]),
    [
      [0, 40, 10, undefined],
      [40, 100, undefined, 20],
    ],
  );
  // Covering its middle cuts it the same way.
  const covered = place([faded], [{ id: 2, track: 'V2', source: 2, start: 0, end: 20, at: 30 }], ids());
  assert.deepEqual(
    covered.map((c) => [c.id, c.fadeIn, c.fadeOut]),
    [
      [1, 10, undefined],
      [2, undefined, undefined],
      [100, undefined, 20],
    ],
  );
  const plain = restyle([faded], [1], { fadeIn: 0, fadeOut: 15.4 })[0];
  assert.equal('fadeIn' in plain, false);
  assert.equal(plain.fadeOut, 15);
  // Sound has no fades.
  const sound: Clip = { id: 3, track: 'A1', source: 1, start: 0, end: 10, at: 0 };
  assert.equal(restyle([sound], [3], { fadeIn: 5 })[0].fadeIn, undefined);
});

test('fades follow FFmpeg, a text by its style, and fades longer than the clip share it', () => {
  // A 30-frame clip from frame 100, fading in over 10 frames and out over 5.
  const c: tl.Clip = { id: 1, track: 'V1', source: 1, start: 0, end: 30, at: 100, fadeIn: 10, fadeOut: 5 };
  assert.deepEqual([0, 5, 10, 25, 29].map((k) => tl.fadeOf(c, 100 + k, 30)), [0, 0.5, 1, 1, 0.2]);
  assert.equal(tl.fadeOf({ ...c, fadeIn: undefined, fadeOut: undefined }, 100, 30), 1);
  // 30 frames of fades on a 15-frame clip: each gets half, so the middle shows fully.
  assert.deepEqual(tl.fadesOf({ ...c, end: 15, fadeIn: 20, fadeOut: 10 }, 30), [10, 5]);
  // A text's fades are its style's, in seconds; its own frame fades don't count.
  const text = { ...c, source: 0, fadeIn: 3, text: { fadeIn: 0.5, fadeOut: 0.25 } as tl.Clip['text'] };
  assert.deepEqual(tl.fadesOf(text, 30), [15, 7.5]);
  assert.equal(tl.fadeOf(text, 100 + 7.5, 30), 0.5);
});
