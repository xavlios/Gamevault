// "What should I play next": a pure function, so the tests can run it in Node.

const open = (g) => g.status === 'Backlog' || g.status === 'Playing';

// A random Backlog or Playing game, never the same one twice in a row when there's a choice.
export function randomPick(games, previous = null, rand = Math.random) {
  const pool = games.filter(open);
  const choices = pool.length > 1 ? pool.filter((g) => g.appid !== previous) : pool;
  return choices.length ? choices[Math.floor(rand() * choices.length)] : null;
}
