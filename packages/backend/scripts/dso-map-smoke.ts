/**
 * Runs the DSO map batch and its public endpoints against a real Postgres, with
 * DSO itself replaced by canned answers. The unit tests mock the database, so
 * this is what checks the SQL: the dso_map_latest view, the run lock, resuming,
 * and dates.
 *
 * It empties the dso_map_* tables, so it refuses any database whose name does
 * not end in _smoke:
 *
 *   docker exec ronl-postgres psql -U postgres -c "CREATE DATABASE dso_map_smoke OWNER lde_user"
 *   DATABASE_URL=postgresql://lde_user:lde_password@localhost:5432/dso_map_smoke \
 *     npm run test:dso-map-smoke --workspace=@linked-data-explorer/backend
 *   docker exec ronl-postgres psql -U postgres -c "DROP DATABASE dso_map_smoke"
 */
import assert from 'node:assert/strict';

import express from 'express';
import request from 'supertest';

const database = new URL(process.env.DATABASE_URL ?? 'postgresql://none').pathname.slice(1);
if (!database.endsWith('_smoke')) {
  console.error(`Refusing database "${database}": its name must end in _smoke.`);
  process.exit(1);
}

const NAME = 'Boom kappen of houtopstand vellen';
const KEY = 'boom kappen of houtopstand vellen';
const BASE = `/v1/dso/map/public/activities`;

/** What the canned DSO answers per gemeente: its matching activities, or an error. */
const published: Record<string, string[] | 'down'> = {};

const DMN = `<definitions>
  <decision id="a" name="vergunningplicht"/>
  <decision id="b" name="uitv_0a1b2c3d_1111_2222_3333_0a1b2c3d4e5f"/>
</definitions>`;

function cannedDso(oinToCode: Map<string, string>) {
  return async (input: unknown, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
    if (url.includes('/activiteiten/_zoek')) {
      const { bestuursorgaan } = JSON.parse(String(init?.body)) as {
        bestuursorgaan: { oin: string };
      };
      const own = published[oinToCode.get(bestuursorgaan.oin) ?? ''] ?? [];
      if (own === 'down') return new Response('unavailable', { status: 503 });
      const activiteiten = own.map((urn) => ({ urn, omschrijving: NAME }));
      return json({
        _embedded: { activiteiten },
        page: { number: 1, size: 200, totalElements: own.length, totalPages: 1 },
      });
    }
    if (url.includes('/activiteiten/')) {
      const ref = 'http://x/id/concept/Conclusie';
      return json({
        omschrijving: NAME,
        bestuursorgaan: { organisatieType: 'GM', organisatieCode: '0995' },
        regelBeheerObjecten: [{ typering: 'Conclusie', functioneleStructuurRef: ref }],
      });
    }
    if (url.includes('/regelingen/_zoek')) return json({ _embedded: { regelingen: [] } });
    if (url.includes('sttr')) return new Response(DMN, { status: 200 });
    if (url.includes('toepasbareRegels') || url.includes('toepasbareregels')) {
      return json({
        _embedded: {
          toepasbareRegels: [{ identifier: 114233, sttrVersie: 2, begindatum: '30-07-2026' }],
        },
      });
    }
    throw new Error(`No canned answer for ${url}`);
  };
}

async function main() {
  // Imported after the check above: db/pool connects on import.
  const { migrate } = await import('../src/db/migrate');
  const { default: pool } = await import('../src/db/pool');
  const { config } = await import('../src/utils/config');
  const { DSO_MAP_AUTHORITIES } = await import('../src/utils/dsoMapConfig');
  const { todayInAmsterdam } = await import('../src/utils/amsterdamDate');
  const store = await import('../src/services/dsoMap.store');
  const { startRun } = await import('../src/services/dsoMap.service');
  const { default: publicRoutes } = await import('../src/routes/dsoMap.public.routes');
  assert(pool);

  config.dsoMap.retryDelayMs = 0;
  globalThis.fetch = cannedDso(
    new Map(DSO_MAP_AUTHORITIES.map((a) => [a.oin, a.code]))
  ) as typeof fetch;
  const app = express();
  app.use('/v1/dso/map/public', publicRoutes);

  await migrate();
  await migrate(); // every start runs it again, the view included
  await pool.query('TRUNCATE dso_map_result, dso_map_item, dso_map_run');

  const today = todayInAmsterdam();
  const run = async (authorities: string[]) => {
    const started = await startRun({ authorities, trigger: 'manual' });
    assert(started, 'a run should have started');
    await started.finished;
    return started;
  };
  const map = async () => {
    const res = await request(app).get(`${BASE}/${encodeURIComponent(KEY)}`);
    assert.equal(res.status, 200, res.text);
    return Object.fromEntries(
      res.body.data.authorities.map((a: { code: string }) => [a.code, a])
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ) as Record<string, any>;
  };
  const detail = async (code: string) =>
    (await request(app).get(`${BASE}/${encodeURIComponent(KEY)}/authorities/${code}`)).body.data;
  const check = (label: string) => console.log(`ok  ${label}`);

  // ── A first run, one gemeente per outcome ──
  published.gm0995 = ['nl.imow-gm0995.activiteit.A'];
  published.gm0361 = [];
  published.gm1708 = ['nl.imow-gm1708.activiteit.A', 'nl.imow-gm1708.activiteit.B'];
  published.gm0014 = 'down';
  const first = await run(['gm0995', 'gm0361', 'gm1708', 'gm0014']);
  const report = await store.getRun(first.runId);
  assert.deepEqual(
    { status: report?.status, active: report?.active, datum: report?.datum, c: report?.counts },
    {
      status: 'completed',
      active: false,
      datum: today,
      c: { done: 1, not_published: 1, ambiguous: 1, failed: 1 },
    }
  );
  check('a run completes with one item per outcome, dated today in Amsterdam');

  let cells = await map();
  const naming = (code: string) => cells[code].ruleSets.conclusie.decisionNaming;
  assert.deepEqual(naming('gm0995'), { state: 'scored', num: 1, den: 2, value: 0.5 });
  assert.equal(cells.gm0995.ruleSets.indieningsvereisten.decisionNaming.state, 'absent');
  assert.equal(cells.gm0995.legalTraceability.state, 'incomplete');
  assert.deepEqual(naming('gm0361'), { state: 'not_published' });
  assert.deepEqual(naming('gm1708'), { state: 'ambiguous' });
  assert.deepEqual(naming('gm0014'), { state: 'failed' });
  check('the view gives every gemeente its state');

  const ambiguous = await detail('gm1708');
  assert.equal(ambiguous.matchCount, 2);
  assert.equal(ambiguous.matches.length, 2);
  assert.equal(
    ambiguous.matches[0].qualityProfile.ruleSets.conclusie.decisionNaming.items.length,
    2
  );
  check('the detail lists every match, evidence included');

  // ── The next run fails for a gemeente that succeeded before ──
  published.gm0995 = 'down';
  published.gm1708 = 'down';
  await pool.query(`UPDATE dso_map_run SET datum = datum - 1 WHERE id = $1`, [first.runId]);
  const yesterday = (await store.getRun(first.runId))?.datum;
  await run(['gm0995', 'gm1708', 'gm0014']);
  cells = await map();
  assert.deepEqual(naming('gm0995'), {
    state: 'scored',
    num: 1,
    den: 2,
    value: 0.5,
    staleSince: yesterday,
  });
  assert.deepEqual(naming('gm1708'), { state: 'ambiguous', staleSince: yesterday });
  assert.deepEqual(naming('gm0014'), { state: 'failed' });
  assert.equal(cells.gm0995.datum, today);
  assert.equal(cells.gm0361.datum, yesterday, 'a partial run leaves the others alone');
  assert.equal((await detail('gm1708')).matches.length, 2);
  assert.equal((await detail('gm1708')).matchCount, 2);
  check('a failed gemeente shows its last success, marked stale');

  const [summary] = (await request(app).get(BASE)).body.data;
  assert.deepEqual(
    { datum: summary.datum, counts: summary.counts, stale: summary.stale },
    { datum: today, counts: { done: 0, ambiguous: 0, not_published: 1, failed: 3 }, stale: 2 }
  );
  check('the activity list counts outcomes and stale gemeenten');

  published.gm0995 = ['nl.imow-gm0995.activiteit.A'];
  await run(['gm0995']);
  cells = await map();
  assert.equal(naming('gm0995').staleSince, undefined);
  check('a later success clears the marker');

  // ── The lock, and a run a restart cut short ──
  const lock = await store.acquireRunLock();
  assert(lock);
  assert.equal(await startRun({ trigger: 'manual' }), null);
  const item = (authorityCode: string) => ({
    level: 'gemeente',
    authorityCode,
    activityKey: KEY,
    activityName: NAME,
  });
  const cutShort = await store.createRun({
    env: 'prod',
    datum: today,
    trigger: 'schedule',
    activities: [],
    items: [item('gm0995'), item('gm0361')],
  });
  await store.saveItem(cutShort, item('gm0361'), { status: 'not_published', matchCount: 0 });
  assert.equal((await store.getRun(cutShort))?.active, true);
  await lock.release();
  assert.equal((await store.getRun(cutShort))?.active, false);
  check('one run at a time, and a run without a process is not active');

  const resumed = await run(['gm0361', 'gm0995']);
  assert.deepEqual([resumed.runId, resumed.resumed], [cutShort, true]);
  assert.deepEqual((await store.getRun(cutShort))?.counts, { done: 1, not_published: 1 });
  await assert.rejects(
    store.saveItem(cutShort, item('gm0361'), { status: 'not_published', matchCount: 0 }),
    /already handled/
  );
  check('the same request resumes it, and stores nothing twice');

  const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000);
  assert.equal(await store.hasEndedScheduledRun(minutesAgo(10)), true);
  assert.equal(await store.hasEndedScheduledRun(minutesAgo(-10)), false);
  await pool.query(`UPDATE dso_map_run SET status = 'running' WHERE id = $1`, [cutShort]);
  assert.equal(await store.hasEndedScheduledRun(minutesAgo(10)), false);
  check('the timer tells a scheduled run that ended from one that did not');

  await pool.query('TRUNCATE dso_map_result, dso_map_item, dso_map_run');
  await pool.end();
}

main().then(
  () => console.log('\nDSO map smoke passed'),
  (error: unknown) => {
    console.error(error);
    process.exit(1);
  }
);
