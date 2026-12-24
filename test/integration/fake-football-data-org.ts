/**
 * Preloaded by the CLI tests: replaces the network with synthetic football-data.org replies.
 * FAKE_FDORG_FAILING lists the competition codes answering HTTP 500; waits are skipped.
 * FAKE_CLOCK_SHIFT_H moves the system clock ahead of the database clock.
 */
const failing = (process.env.FAKE_FDORG_FAILING ?? '').split(',');
const shiftMs = Number(process.env.FAKE_CLOCK_SHIFT_H ?? 0) * 3_600_000;
const realNow = Date.now.bind(Date);
Date.now = () => realNow() + shiftMs;
const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = ((fn: () => void) =>
  realSetTimeout(fn, 0)) as unknown as typeof setTimeout;

globalThis.fetch = (input) => {
  const url = new URL(String(input));
  const code = url.pathname.split('/')[3];
  const year = Number(url.searchParams.get('season'));
  if (failing.includes(code)) {
    return Promise.resolve(new Response('{}', { status: 500 }));
  }
  return Promise.resolve(
    Response.json({
      matches: [
        {
          id: `${code}-1`,
          utcDate: `${year + 1}-02-06T20:00:00Z`,
          status: 'TIMED',
          stage: code === 'CL' ? 'LEAGUE_STAGE' : 'REGULAR_SEASON',
          season: { startDate: `${year}-08-14`, endDate: `${year + 1}-05-23` },
          homeTeam: { id: `${code}-H`, name: `Synthetic ${code} Home` },
          awayTeam: { id: `${code}-A`, name: `Synthetic ${code} Away` },
          score: { duration: 'REGULAR', fullTime: { home: null, away: null } },
        },
      ],
    }),
  );
};
