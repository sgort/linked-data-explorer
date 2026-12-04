// What the SQL returns is checked against a real Postgres by
// scripts/dso-map-smoke.ts; these tests cover the code around it.
import { EventEmitter } from 'events';

jest.mock('../utils/logger', () => ({
  __esModule: true,
  default: { error: jest.fn(), warn: jest.fn(), info: jest.fn() },
}));

const mockPoolQuery = jest.fn();
const mockConnect = jest.fn();
jest.mock('../db/pool', () => ({
  __esModule: true,
  default: {
    query: (...args: unknown[]) => mockPoolQuery(...args),
    connect: () => mockConnect(),
  },
}));

import {
  acquireRunLock,
  createRun,
  findUnfinishedRun,
  finishRun,
  getRun,
  hasEndedScheduledRun,
  listPendingItems,
  LockLostError,
  readActivitySummaries,
  readAuthorityResults,
  readAuthorityRows,
  saveItem,
} from './dsoMap.store';

class FakeClient extends EventEmitter {
  query = jest.fn().mockResolvedValue({ rows: [], rowCount: 1 });
  release = jest.fn();
}

const ITEM = {
  level: 'gemeente',
  authorityCode: 'gm0995',
  activityKey: 'boom kappen',
  activityName: 'Boom kappen',
};

let client: FakeClient;
beforeEach(() => {
  client = new FakeClient();
  mockConnect.mockReset().mockResolvedValue(client);
  mockPoolQuery.mockReset().mockResolvedValue({ rows: [] });
});

describe('acquireRunLock', () => {
  test('is null, and returns the connection, when the lock is taken', async () => {
    client.query.mockResolvedValue({ rows: [{ locked: false }] });
    expect(await acquireRunLock()).toBeNull();
    expect(client.release).toHaveBeenCalledWith();
  });

  test('returns the connection when asking for the lock fails', async () => {
    client.query.mockRejectedValue(new Error('db down'));
    await expect(acquireRunLock()).rejects.toThrow('db down');
    expect(client.release).toHaveBeenCalledWith(true);
  });

  async function locked() {
    client.query.mockResolvedValueOnce({ rows: [{ locked: true }] });
    const lock = await acquireRunLock();
    client.query.mockClear();
    if (!lock) throw new Error('the lock was free');
    return lock;
  }

  test('keeps its connection until released, then unlocks and returns it', async () => {
    const lock = await locked();
    await lock.heartbeat();
    expect(client.release).not.toHaveBeenCalled();

    await lock.release();
    expect(client.query.mock.calls[1][0]).toContain('pg_advisory_unlock');
    expect(client.release).toHaveBeenCalledWith(undefined);
    expect(client.listenerCount('error')).toBe(0);
  });

  test('a heartbeat that fails means the lock is lost', async () => {
    const lock = await locked();
    client.query.mockRejectedValue(new Error('connection terminated'));
    await expect(lock.heartbeat()).rejects.toThrow(LockLostError);
  });

  test('a dropped connection does not crash the process, and loses the lock', async () => {
    const lock = await locked();
    expect(() => client.emit('error', new Error('reset by peer'))).not.toThrow();
    await expect(lock.heartbeat()).rejects.toThrow(/reset by peer/);

    // Destroyed rather than returned: a broken connection must not be reused.
    await lock.release();
    expect(client.query).not.toHaveBeenCalled();
    expect(client.release).toHaveBeenCalledWith(true);
  });

  test('a failed unlock destroys the connection, which frees the lock too', async () => {
    const lock = await locked();
    client.query.mockRejectedValue(new Error('gone'));
    await expect(lock.release()).resolves.toBeUndefined();
    expect(client.release).toHaveBeenCalledWith(true);
  });
});

describe('writing a run', () => {
  test('createRun inserts the run and its items together', async () => {
    client.query.mockImplementation(async (sql: string) =>
      sql.includes('INSERT INTO dso_map_run') ? { rows: [{ id: 'run-1' }] } : { rows: [] }
    );
    const id = await createRun({
      env: 'prod',
      datum: '2026-12-03',
      trigger: 'manual',
      activities: [{ key: 'boom kappen', name: 'Boom kappen', level: 'gemeente' }],
      items: [ITEM],
    });

    expect(id).toBe('run-1');
    const statements = client.query.mock.calls.map(([sql]) => String(sql).trim().split(/\s+/)[0]);
    expect(statements).toEqual(['BEGIN', 'INSERT', 'INSERT', 'COMMIT']);
    expect(client.query.mock.calls[2][1]).toEqual([
      'run-1',
      ['gemeente'],
      ['gm0995'],
      ['boom kappen'],
      ['Boom kappen'],
    ]);
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  const result = {
    urn: 'a',
    omschrijving: 'Boom kappen',
    ruleSets: { conclusie: null, indieningsvereisten: null },
    profile: { urn: 'a' } as never,
    failures: [],
    fetchedAt: '2026-12-03T01:20:00.000Z',
  };

  test('saveItem stores every result with the status, in one transaction', async () => {
    await saveItem('run-1', ITEM, {
      status: 'ambiguous',
      matchCount: 2,
      results: [result, { ...result, urn: 'b' }],
    });
    const statements = client.query.mock.calls.map(([sql]) => String(sql).trim().split(/\s+/)[0]);
    expect(statements).toEqual(['BEGIN', 'UPDATE', 'INSERT', 'INSERT', 'COMMIT']);
  });

  test('saveItem stores nothing twice: an item that is no longer pending is refused', async () => {
    client.query.mockResolvedValue({ rows: [], rowCount: 0 });
    await expect(
      saveItem('run-1', ITEM, { status: 'done', matchCount: 1, results: [result] })
    ).rejects.toThrow(/gm0995/);
    const statements = client.query.mock.calls.map(([sql]) => String(sql).trim().split(/\s+/)[0]);
    expect(statements).toEqual(['BEGIN', 'UPDATE', 'ROLLBACK']);
  });

  test('reports the error that broke the transaction, not the failed rollback', async () => {
    client.query.mockRejectedValue(new Error('db down'));
    client.query.mockResolvedValueOnce({ rows: [] });
    client.query.mockRejectedValueOnce(new Error('disk full'));
    await expect(
      saveItem('run-1', ITEM, { status: 'not_published', matchCount: 0 })
    ).rejects.toThrow('disk full');
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  test('finishRun records the error, when there is one', async () => {
    await finishRun('run-1', 'failed', 'disk full');
    expect(mockPoolQuery.mock.calls[0][1]).toEqual(['run-1', 'failed', 'disk full']);
    await finishRun('run-1', 'completed');
    expect(mockPoolQuery.mock.calls[1][1]).toEqual(['run-1', 'completed', null]);
  });
});

describe('reading runs', () => {
  test('findUnfinishedRun is null when every run has ended', async () => {
    expect(await findUnfinishedRun()).toBeNull();
  });

  test('findUnfinishedRun gives the run with its items', async () => {
    const run = { id: 'run-1', env: 'prod', datum: '2026-12-03' };
    mockPoolQuery.mockResolvedValueOnce({ rows: [run] }).mockResolvedValueOnce({ rows: [ITEM] });
    expect(await findUnfinishedRun()).toEqual({ ...run, items: [ITEM] });
  });

  test.each([
    [[{ '?column?': 1 }], true],
    [[], false],
  ])('hasEndedScheduledRun looks from the time given: %j is %s', async (rows, ended) => {
    const since = new Date('2026-12-05T01:17:00Z');
    mockPoolQuery.mockResolvedValue({ rows });
    expect(await hasEndedScheduledRun(since)).toBe(ended);
    expect(mockPoolQuery.mock.calls[0][1]).toEqual([since]);
  });

  test('listPendingItems asks for that run', async () => {
    mockPoolQuery.mockResolvedValue({ rows: [ITEM] });
    expect(await listPendingItems('run-1')).toEqual([ITEM]);
    expect(mockPoolQuery.mock.calls[0][1]).toEqual(['run-1']);
  });

  test('getRun is null for an unknown run', async () => {
    expect(await getRun('run-1')).toBeNull();
  });

  test('getRun returns the row', async () => {
    mockPoolQuery.mockResolvedValue({ rows: [{ runId: 'run-1' }] });
    expect(await getRun('run-1')).toEqual({ runId: 'run-1' });
  });
});

test('the public reads pass their keys as parameters', async () => {
  await readActivitySummaries('gemeente', ['k']);
  await readAuthorityRows('gemeente', 'k');
  await readAuthorityResults('gemeente', 'k', 'gm0995');
  expect(mockPoolQuery.mock.calls.map(([, params]) => params)).toEqual([
    ['gemeente', ['k']],
    ['gemeente', 'k'],
    ['gemeente', 'k', 'gm0995'],
  ]);
});
