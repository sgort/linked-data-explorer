import type { Dossier } from './dossier.service';
import type { ItemOutcome, MapItem, MapLock } from './dsoMap.store';

jest.mock('../utils/logger', () => ({
  __esModule: true,
  default: { error: jest.fn(), warn: jest.fn(), info: jest.fn() },
  logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn() },
}));
jest.mock('./dso.service', () => ({ getActiviteitenByOin: jest.fn() }));
jest.mock('./dossier.service', () => ({ buildDossier: jest.fn() }));
jest.mock('./dsoMap.store', () => ({
  ...jest.createMockFromModule<object>('./dsoMap.store'),
  // The real class: the service tells a lost lock apart by it.
  LockLostError: class LockLostError extends Error {},
}));
jest.mock('../utils/amsterdamDate', () => ({ todayInAmsterdam: () => '2026-12-03' }));

import { config } from '../utils/config';
import { DSO_MAP_AUTHORITIES } from '../utils/dsoMapConfig';
import { DsoHttpError, paced } from '../utils/dsoPace';
import { buildDossier } from './dossier.service';
import { getActiviteitenByOin } from './dso.service';
import { startRun } from './dsoMap.service';
import * as store from './dsoMap.store';

const NAME = 'Boom kappen of houtopstand vellen';
const KEY = 'boom kappen of houtopstand vellen';
const mockList = getActiviteitenByOin as jest.Mock;
const mockDossier = buildDossier as jest.Mock;
const db = store as jest.Mocked<typeof store>;

function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error('missing in the test setup');
  return value;
}

const urn = (code: string, local = 'HoutopstandVellen') => `nl.imow-${code}.activiteit.${local}`;
const oin = (code: string) => must(DSO_MAP_AUTHORITIES.find((a) => a.code === code)).oin;

function listing(activiteiten: { urn: string; omschrijving?: string }[], totalElements?: number) {
  return {
    _embedded: { activiteiten },
    page: { number: 1, size: 200, totalElements: totalElements ?? activiteiten.length },
  };
}

function dossier(u: string): Dossier {
  return {
    urn: u,
    omschrijving: NAME,
    decisionCriteria: {
      identifier: 114233,
      sttrVersie: 2,
      begindatum: '30-07-2026',
      dmn: '<definitions><decision name="vergunningplicht"/></definitions>',
    },
    submissionRequirements: null,
    legalSource: { juridischeRegels: [] },
    annotation: { naam: null },
    rtrLocaties: [],
    provenance: {
      fetchedAt: '2026-12-03T01:20:00.000Z',
      failures: [{ step: 'regeling', detail: 'timeout' }],
    },
  } as unknown as Dossier;
}

/** An in-memory dsoMap.store: just what a run needs to be followed to its end. */
let items: MapItem[];
let outcomes: Record<string, ItemOutcome>;
let finished: unknown[][];
let lock: jest.Mocked<MapLock>;

beforeEach(() => {
  jest.resetAllMocks();
  config.dsoMap.retryDelayMs = 0;
  config.dsoMap.concurrency = 2;
  config.dsoMap.maxPerSecond = 1000;
  config.dsoMap.throttlePauseMs = 0;
  items = [];
  outcomes = {};
  finished = [];
  lock = { heartbeat: jest.fn().mockResolvedValue(undefined), release: jest.fn() };

  db.acquireRunLock.mockResolvedValue(lock);
  db.findUnfinishedRun.mockResolvedValue(null);
  db.createRun.mockImplementation(async (run) => {
    items = run.items;
    return 'run-1';
  });
  db.listPendingItems.mockImplementation(async () =>
    items.filter((i) => !outcomes[i.authorityCode])
  );
  db.saveItem.mockImplementation(async (_runId, item, outcome) => {
    outcomes[item.authorityCode] = outcome;
  });
  db.finishRun.mockImplementation(async (...args) => {
    finished.push(args);
  });
  mockList.mockImplementation(async (o: string) => {
    const { code } = must(DSO_MAP_AUTHORITIES.find((a) => a.oin === o));
    return listing([{ urn: urn(code), omschrijving: NAME }]);
  });
  mockDossier.mockImplementation(async (req: { urn: string }) => dossier(req.urn));
});

async function run(authorities?: string[]) {
  const started = await startRun({ authorities, trigger: 'manual' });
  if (!started) throw new Error('not started');
  await started.finished;
  return started;
}

describe('starting a run', () => {
  test('covers every gemeente, on production, for today in Amsterdam', async () => {
    const started = await run();

    expect(started).toMatchObject({ runId: 'run-1', resumed: false });
    expect(db.createRun).toHaveBeenCalledWith(
      expect.objectContaining({ env: 'prod', datum: '2026-12-03', trigger: 'manual' })
    );
    expect(items).toHaveLength(342);
    expect(new Set(items.map((i) => i.activityKey))).toEqual(new Set([KEY]));
    expect(Object.keys(outcomes)).toHaveLength(342);
    expect(finished).toEqual([['run-1', 'completed']]);
    expect(lock.release).toHaveBeenCalledTimes(1);
  });

  test('can be limited to some gemeenten', async () => {
    await run(['gm0995']);
    expect(items.map((i) => i.authorityCode)).toEqual(['gm0995']);
  });

  test('can be limited to some activities', async () => {
    const started = await startRun({ activities: [], trigger: 'schedule' });
    await must(started).finished;
    expect(items).toEqual([]);
  });

  test('is refused while another run holds the lock', async () => {
    db.acquireRunLock.mockResolvedValue(null);

    expect(await startRun({ trigger: 'manual' })).toBeNull();
    expect(db.createRun).not.toHaveBeenCalled();
  });

  test('gives the lock back when the run cannot be created', async () => {
    db.createRun.mockRejectedValue(new Error('db down'));

    await expect(startRun({ trigger: 'manual' })).rejects.toThrow('db down');
    expect(lock.release).toHaveBeenCalledTimes(1);
  });
});

describe('a run an App Service restart cut short', () => {
  const unfinished = (datum = '2026-12-03') => ({
    id: 'run-0',
    env: 'prod',
    datum,
    items: ['gm0361', 'gm0995'].map((authorityCode) => ({
      level: 'gemeente',
      authorityCode,
      activityKey: KEY,
      activityName: NAME,
    })),
  });

  test('is resumed from its pending items by the same request', async () => {
    db.findUnfinishedRun.mockResolvedValue(unfinished());
    items = unfinished().items;
    outcomes = { gm0361: { status: 'not_published', matchCount: 0 } };

    expect(await run(['gm0995', 'gm0361'])).toMatchObject({ runId: 'run-0', resumed: true });
    expect(db.createRun).not.toHaveBeenCalled();
    expect(mockList).toHaveBeenCalledTimes(1);
    expect(mockList).toHaveBeenCalledWith(oin('gm0995'), 'prod', '03-12-2026');
    expect(finished).toEqual([['run-0', 'completed']]);
  });

  test.each([
    ['from another day', unfinished('2026-12-02'), ['gm0361', 'gm0995']],
    ['covering other gemeenten', unfinished(), ['gm0995']],
    ['of the same size but other gemeenten', unfinished(), ['gm0995', 'gm1708']],
  ])('is closed as failed when it is %s', async (_label, old, authorities) => {
    db.findUnfinishedRun.mockResolvedValue(old);

    expect(await run(authorities)).toMatchObject({ runId: 'run-1', resumed: false });
    expect(finished).toEqual([
      ['run-0', 'failed', expect.stringContaining('Interrupted')],
      ['run-1', 'completed'],
    ]);
  });
});

describe('matching', () => {
  test('one match is profiled and stored with the rule sets it was measured on', async () => {
    await run(['gm0995']);

    expect(mockList).toHaveBeenCalledWith(oin('gm0995'), 'prod', '03-12-2026');
    expect(mockDossier).toHaveBeenCalledWith({
      urn: urn('gm0995'),
      env: 'prod',
      datum: '03-12-2026',
    });
    const outcome = outcomes.gm0995;
    expect(outcome).toMatchObject({
      status: 'done',
      matchCount: 1,
      results: [
        {
          urn: urn('gm0995'),
          omschrijving: NAME,
          ruleSets: {
            conclusie: { identifier: 114233, sttrVersie: 2, begindatum: '30-07-2026' },
            indieningsvereisten: null,
          },
          failures: [{ step: 'regeling', detail: 'timeout' }],
          fetchedAt: '2026-12-03T01:20:00.000Z',
        },
      ],
    });
    // profileDossier's own output, items included.
    expect(must(must(outcome.results)[0].profile.ruleSets.conclusie).decisionNaming).toEqual({
      total: 1,
      semantic: 1,
      opaque: 0,
      items: [{ name: 'vergunningplicht', class: 'semantic' }],
    });
  });

  test('matches on the normalised name', async () => {
    mockList.mockResolvedValue(
      listing([
        { urn: 'a', omschrijving: ' BOOM kappen  of houtopstand véllen' },
        { urn: 'b', omschrijving: 'Boom kappen' },
        { urn: 'c' },
      ])
    );
    await run(['gm0995']);
    expect(outcomes.gm0995).toMatchObject({ status: 'done', matchCount: 1 });
    expect(mockDossier.mock.calls.map(([r]) => r.urn)).toEqual(['a']);
  });

  test('no match is not published', async () => {
    mockList.mockResolvedValue(listing([{ urn: 'b', omschrijving: 'Boom kappen' }]));
    await run(['gm0995']);
    expect(outcomes.gm0995).toEqual({ status: 'not_published', matchCount: 0 });
    expect(mockDossier).not.toHaveBeenCalled();
  });

  test('a gemeente with no activities at all is not published', async () => {
    mockList.mockResolvedValue({ page: { totalElements: 0 } });
    await run(['gm0995']);
    expect(outcomes.gm0995.status).toBe('not_published');
  });

  test('two matches are ambiguous, and both are profiled', async () => {
    mockList.mockResolvedValue(
      listing([
        { urn: 'a', omschrijving: NAME },
        { urn: 'b', omschrijving: NAME },
      ])
    );
    await run(['gm0995']);
    expect(outcomes.gm0995).toMatchObject({ status: 'ambiguous', matchCount: 2 });
    expect(must(outcomes.gm0995.results).map((r) => r.urn)).toEqual(['a', 'b']);
  });

  test('one activity listed twice is one match', async () => {
    mockList.mockResolvedValue(
      listing([
        { urn: 'a', omschrijving: NAME },
        { urn: 'a', omschrijving: NAME },
      ])
    );
    await run(['gm0995']);
    expect(outcomes.gm0995).toMatchObject({ status: 'done', matchCount: 1 });
  });
});

describe('failures', () => {
  test('a list cut off at the page cap proves nothing: failed', async () => {
    mockList.mockResolvedValue(listing([{ urn: 'b', omschrijving: 'x' }], 2400));
    await run(['gm0995']);
    expect(outcomes.gm0995).toEqual({
      status: 'failed',
      matchCount: null,
      error: expect.stringContaining('2400'),
    });
    expect(mockList).toHaveBeenCalledTimes(1);
  });

  test('a listing in an unknown shape is failed, not an empty one', async () => {
    mockList.mockResolvedValue({});
    await run(['gm0995']);
    expect(outcomes.gm0995.status).toBe('failed');
  });

  test('a step that fails once leaves no gap in the dossier', async () => {
    const step = jest.fn().mockRejectedValueOnce(new DsoHttpError(503, 'niet beschikbaar'));
    mockDossier.mockImplementation(async (req: { urn: string }) => {
      // buildDossier notes a failed step and carries on.
      const failures: { step: string; detail: string }[] = [];
      await paced(step).catch((e: Error) => failures.push({ step: 'regeling', detail: e.message }));
      const built = dossier(req.urn);
      return { ...built, provenance: { ...built.provenance, failures } };
    });
    await run(['gm0995']);
    expect(must(outcomes.gm0995.results)[0].failures).toEqual([]);
    expect(step).toHaveBeenCalledTimes(2);
    expect(mockDossier).toHaveBeenCalledTimes(1);
  });

  test('a dossier that fails, fails that gemeente and no other', async () => {
    mockDossier.mockImplementation(async (req: { urn: string }) => {
      if (req.urn === urn('gm0995')) throw new Error(`DSO responded 500: ${'x'.repeat(5000)}`);
      return dossier(req.urn);
    });
    await run(['gm0361', 'gm0995']);

    expect(outcomes.gm0361.status).toBe('done');
    expect(outcomes.gm0995).toMatchObject({ status: 'failed', matchCount: 1 });
    expect(outcomes.gm0995.error).toMatch(/^DSO responded 500/);
    expect(must(outcomes.gm0995.error).length).toBeLessThanOrEqual(500);
    expect(finished).toEqual([['run-1', 'completed']]);
  });

  test('a rejection that is not an Error is still recorded', async () => {
    mockList.mockRejectedValue('nope');
    await run(['gm0995']);
    expect(outcomes.gm0995).toMatchObject({ status: 'failed', error: 'nope' });
  });

  test('a result that cannot be stored fails the run', async () => {
    db.saveItem.mockRejectedValue(new Error('disk full'));
    await run(['gm0361', 'gm0995', 'gm1708']);
    expect(finished).toEqual([['run-1', 'failed', 'disk full']]);
    expect(lock.release).toHaveBeenCalledTimes(1);
  });

  test('a run that lost its lock stops and stays resumable', async () => {
    lock.heartbeat.mockRejectedValue(new store.LockLostError('connection terminated'));
    await run(['gm0361', 'gm0995']);
    expect(mockList).not.toHaveBeenCalled();
    expect(finished).toEqual([]);
    expect(lock.release).toHaveBeenCalledTimes(1);
  });

  test('a run that cannot even be closed does not reject: nobody is waiting for it', async () => {
    db.finishRun.mockRejectedValue(new Error('db down'));
    await expect(run(['gm0995'])).resolves.toBeDefined();
    expect(lock.release).toHaveBeenCalledTimes(1);
  });
});

describe('when DSO says there are too many requests', () => {
  const refuse = () => paced(() => Promise.reject(new DsoHttpError(429, 'slow down')));

  test('the call is made again after a pause, which also keeps the lock alive', async () => {
    let refused = false;
    mockDossier.mockImplementation(async (req: { urn: string }) => {
      await paced(async () => {
        if (refused) return;
        refused = true;
        throw new DsoHttpError(429, 'slow down');
      });
      return dossier(req.urn);
    });
    await run(['gm0995']);
    expect(outcomes.gm0995.status).toBe('done');
    expect(mockDossier).toHaveBeenCalledTimes(1);
    expect(lock.heartbeat).toHaveBeenCalledTimes(2);
    expect(finished).toEqual([['run-1', 'completed']]);
  });

  test('a lock lost during a pause stops the run at the next gemeente', async () => {
    config.dsoMap.concurrency = 1;
    lock.heartbeat
      .mockResolvedValueOnce(undefined)
      .mockRejectedValue(new store.LockLostError('connection terminated'));
    let refused = false;
    mockList.mockImplementation(() =>
      paced(async () => {
        if (refused) return listing([]);
        refused = true;
        throw new DsoHttpError(429, 'slow down');
      })
    );
    await run(['gm0361', 'gm0995']);
    expect(Object.keys(outcomes)).toHaveLength(1);
    expect(finished).toEqual([]);
  });

  test('a run that keeps being refused ends without a result', async () => {
    mockList.mockImplementation(refuse);
    await run(['gm0361', 'gm0995', 'gm1708', 'gm0014']);
    expect(mockList).toHaveBeenCalledTimes(2); // one per worker
    expect(outcomes).toEqual({});
    expect(finished).toEqual([['run-1', 'failed', expect.stringContaining('HTTP 429')]]);
    expect(lock.release).toHaveBeenCalledTimes(1);
  });

  test('a dossier built while DSO refused is not stored as an incomplete one', async () => {
    // buildDossier notes a failed step and carries on.
    mockDossier.mockImplementation(async (req: { urn: string }) => {
      await refuse().catch(() => {});
      return dossier(req.urn);
    });
    await run(['gm0995']);
    expect(outcomes).toEqual({});
    expect(finished).toEqual([['run-1', 'failed', expect.stringContaining('HTTP 429')]]);
  });
});

test('works on at most `concurrency` gemeenten at a time', async () => {
  let active = 0;
  let peak = 0;
  mockDossier.mockImplementation(async (req: { urn: string }) => {
    peak = Math.max(peak, ++active);
    await new Promise((resolve) => setImmediate(resolve));
    active--;
    return dossier(req.urn);
  });
  await run(['gm0361', 'gm0995', 'gm1708', 'gm0014', 'gm0034']);
  expect(peak).toBe(2);
  expect(Object.keys(outcomes)).toHaveLength(5);
});
