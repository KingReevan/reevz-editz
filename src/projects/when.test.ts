// Run with `npm run test:ui`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { editedWhen } from './when.ts';

test('says when a project was edited, closest first', () => {
  const now = new Date(2026, 11, 19, 15, 30).getTime(); // Saturday 19 December 2026, 15:30
  const at = (y: number, mo: number, d: number, h: number, mi: number) => editedWhen(new Date(y, mo, d, h, mi).getTime(), now, 'en-GB');
  assert.equal(editedWhen(now - 20_000, now, 'en-GB'), 'Edited just now');
  assert.equal(editedWhen(now - 5 * 60_000, now, 'en-GB'), 'Edited 5 min ago');
  assert.equal(at(2026, 11, 19, 9, 5), 'Edited today at 09:05');
  assert.equal(at(2026, 11, 18, 23, 59), 'Edited yesterday at 23:59');
  assert.equal(at(2026, 11, 14, 18, 0), 'Edited Monday at 18:00');
  assert.equal(at(2026, 11, 12, 18, 0), 'Edited 12 Dec');
  assert.equal(at(2025, 11, 12, 18, 0), 'Edited 12 Dec 2025');
  // A clock set back a little never says "in the future".
  assert.equal(editedWhen(now + 5000, now, 'en-GB'), 'Edited just now');
});
