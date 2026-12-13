import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomPick } from '../public/next.js';

const g = (appid, extra) => ({ appid, name: `G${appid}`, status: 'Backlog', playtime_forever: 0, playtime_2weeks: 0, last_played: null, ach_total: 0, ach_done: 0, ttb: null, ...extra });

test('random pick: only Backlog or Playing, never the same game twice in a row', () => {
  const games = [g(1), g(2, { status: 'Playing' }), g(3, { status: 'Finished' })];
  for (let i = 0; i < 20; i++) assert.notEqual(randomPick(games, 1)?.appid, 1);
  assert.equal(randomPick(games, 1, () => 0.99).appid, 2);
  assert.equal(randomPick([g(1)], 1).appid, 1); // only one choice: repeats are fine
  assert.equal(randomPick([g(3, { status: 'Dropped' })]), null);
});
